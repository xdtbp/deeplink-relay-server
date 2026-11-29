# 架构、安全与性能设计

## 1. 现状评估（serve.zip v1）

v1 是一个可用的 Node 22 单进程中继，已经具备：登录发令牌、代理白名单、SSE 透传、会话级增量同步（rev + cursor + 409）、SQLite WAL、单文件 WebUI。问题集中在四类：

| 类别 | 具体问题 | 影响 |
| --- | --- | --- |
| 安全 | CORS 固定 `*`；`scryptSync` 阻塞事件循环；无 CSRF 校验；无 SSRF 防护；上游地址可指向任意内网；Cookie 与 Bearer 混用缺少来源校验 | 公网暴露时风险偏高 |
| 能力 | 只有一套上游、无服务端 DSH 账号托管；`配置 api` / `配置 dsh 账号` 只能在客户端做 | 多设备仍需各自持 Key / 登录 |
| 性能 | 批量同步逐条 `BEGIN/COMMIT`；payload 明文 JSON；大请求全量进内存；changes 无分页上限 | 写放大、IO 抖动、内存峰值 |
| 可运维 | 无审计、无限速分层、无健康检查、无备份/维护入口、无数据库版本迁移 | 出问题难定位、升级会丢库 |

v2 的目标是把这四类补齐，同时**保持 v1 的接口与数据库可直接升级**。

## 2. 目标与非目标

**目标**

- 公网可部署：默认拒绝、TLS、限速、审计、SSRF/CSRF 防护；
- 转发全部已知上游接口（含 SSE、multipart、二进制）；
- 多端会话同步：增量、冲突可裁决、删除不复活；
- 服务端集中配置：多套上游 API + 多个 DSH 账号；
- 自带 WebUI，零外部静态资源；
- Linux / Windows / macOS 同一份代码；
- 小项目可维护：无第三方依赖、单进程、单文件数据库。

**非目标**

- 不做聊天业务解析、不做消息级合并（当前会话级 LWW）；
- 不做多租户配额/计费/审批流；
- 不做分布式多写（SQLite 单写者；需要横向扩展时换 Postgres，接口不变）。

## 3. 语言与运行时

用户要求「安全的语言」。需要区分两个层面：

| 层面 | Node 22（当前） | Go | Rust |
| --- | --- | --- | --- |
| 内存安全 | ✅ 托管运行时，无缓冲区溢出/UAF | ✅ GC | ✅ 无 GC，编译期所有权 |
| 供应链安全 | ✅ **零第三方依赖**，只用标准库 | ⚠️ 需引 SQLite 驱动等模块 | ⚠️ 依赖 crates 较多 |
| 并发模型 | 单线程事件循环 + 线程池 | goroutine | async/await |
| 跨平台分发 | 需装 Node 运行时 | 单二进制 | 单二进制 |
| 当前环境可验证 | ✅ Node 22.22.2 已实测 | ❌ 无工具链 | ❌ 无工具链 |

结论：**本机没有 Go/Rust 工具链，写出来无法编译验证**。对一个「小项目、要求安全第一」的场景，Node 22 + 零依赖 + 严格输入校验是更稳的工程选择；真正的内存安全风险（越界、UAF）在 JS 层不存在，主要风险来自逻辑漏洞和依赖，而这两项已经用「零依赖 + 默认拒绝」压到最低。

**迁移路径**：接口层（`/api/v1`、错误码、同步语义）与存储 schema 已固定，后续若要单文件分发，可平移到 Go（`net/http` + `modernc.org/sqlite` + `go:embed` WebUI），客户端零改动、数据库可直接复用（SQLite 文件格式一致）。这也是 `dsh-ee` 的工程结构。

## 4. 架构

```
┌──────────────┐   HTTPS/HTTP   ┌──────────────────────────────┐
│ Web 客户端    │───────────────▶│  Nginx / Caddy（可选，TLS）   │
│ Android 客户端│                └──────────────┬───────────────┘
└──────────────┘                               │
        │  /api/v1/*                           ▼
        │                        ┌──────────────────────────────┐
        └───────────────────────▶│  中继服务器 (Node 22)         │
                                 │  ├─ 鉴权 / 限速 / CORS / CSRF │
                                 │  ├─ /api/v1/proxy  → 上游     │
                                 │  ├─ /api/v1/sync   → SQLite   │
                                 │  ├─ /api/v1/dsh    → 平台 OAuth│
                                 │  └─ WebUI (单文件)            │
                                 └──────────────┬───────────────┘
                                                │
                    ┌───────────────────────────┼───────────────────────────┐
                    ▼                           ▼                           ▼
          api.deepseek.com            platform.deepseek.com          data/relay.db
          （对话/文件/语音）            （DSH 授权/资料/余额）          （WAL + 快照）
```

模块划分：

| 文件 | 职责 |
| --- | --- |
| `src/config.mjs` | 环境变量、默认值、上限 |
| `src/crypto.mjs` | scrypt 口令、令牌哈希、AES-256-GCM、IP 指纹 |
| `src/store.mjs` | SQLite schema/迁移、事务、同步、审计、备份 |
| `src/http.mjs` | 响应、CORS、安全头、限速、TTL Map、并发闸门 |
| `src/auth.mjs` | 三入口鉴权、登录限速、CSRF |
| `src/proxy.mjs` | 上游选择、SSRF、流式透传、Key 注入 |
| `src/dsh.mjs` | PKCE 授权、账号落库、资料刷新 |
| `src/routes.mjs` | `/api/v1` 与 `/web` 路由 |
| `src/webui.mjs` | 单文件 WebUI（nonce CSP） |
| `src/server.mjs` | 启动、维护定时器、优雅退出 |

## 5. 威胁模型与对策

| 威胁 | 对策 | 代码位置 |
| --- | --- | --- |
| 口令库泄露 | scrypt N=2^15/r=8/p=1 加盐慢哈希；异步 + 并发闸门，防登录打满线程池 | `crypto.mjs` |
| 令牌库泄露 | 只存 SHA-256；支持吊销、设备列表、过期；改密全量吊销 | `store.mjs` / `auth.mjs` |
| 暴力破解 | 同一 IP 连续失败 10 次 / 同一用户名连续失败 5 次后暂停 10 分钟；失败审计 | `auth.mjs` |
| 用户名枚举 | 用户不存在时也跑一次等价 scrypt，响应时间拉平 | `auth.mjs` |
| CSRF | WebUI Cookie `SameSite=Strict` + 写操作 Origin 同源校验 | `auth.mjs` |
| CORS 滥用 | 默认只放行回环/局域网 + Android WebView 固定来源；公网域名必须显式配置；`*` 不带凭据 | `http.mjs` |
| SSRF | 上游只允许 http(s)、禁止账号密码、禁止内网/元数据 IP；DNS 解析后再查一次并缓存 60s | `proxy.mjs` |
| 任意转发 | 路径前缀白名单，默认拒绝 | `proxy.mjs` |
| 大包打爆内存 | 认证/同步/代理分别限额；代理流式计数，超限立即断开 | `http.mjs` / `proxy.mjs` |
| 慢上游拖垮进程 | 连接并发闸门 64；上游响应头 120s 超时；总时长 1h；客户端断开同步取消 | `proxy.mjs` |
| 密钥/令牌落库明文 | AES-256-GCM，AAD 绑定记录 id；密钥来自 `RELAY_SECRET` 或 `data/secret.key`(0600) | `crypto.mjs` |
| 点击劫持 / XSS | `frame-ancestors none`、`nosniff`、nonce CSP、无第三方脚本、所有动态文本转义 | `http.mjs` / `webui.mjs` |
| 审计缺失 | 登录、令牌、上游、DSH、用户、运维操作全部落审计表（IP 只存 HMAC 指纹） | `store.mjs` |
| 配置文件泄露 | 不落配置文件；环境变量为主；WebUI 只回传「是否已配置 Key」 | `config.mjs` |
| 时序攻击 | 口令 `timingSafeEqual`；令牌哈希查表（等长 hex） | `crypto.mjs` |

**部署侧仍需做的**：TLS 终止、防火墙只开 443、修改初始管理员密码、设置 `RELAY_ALLOWED_ORIGINS`、限制 `RELAY_PUBLIC_ORIGIN`、定期备份。服务端无法替代这些。

## 6. 存储设计

```sql
users(id, username, pass_hash, is_admin, disabled, created_at)
tokens(id, user_id, token_hash, prefix, device, created_at, expires_at, last_seen, revoked_at)
settings(key, value)
upstreams(id, name, kind, base_url, api_key_enc, enabled, is_default, ...)
dsh_accounts(id, user_id, name, token_enc, device_id, profile, status, is_default, ...)
sessions(user_id, id, rev, updated_at, deleted, payload BLOB, size, encoding, PK(user_id,id))
changes(seq AUTOINCREMENT, user_id, session_id, rev, updated_at, deleted, at)
cursors(user_id, device_id, cursor, updated_at, PK(user_id,device_id))
calls(id, user_id, at, method, path, profile, status, ms, stream, dsh_id, bytes)
audit(id, at, user_id, action, target, detail, ip)
```

关键决策：

1. **WAL + `synchronous=NORMAL`**：读写不互斥，单条写入约 1-2ms（本地 SSD 实测）。
2. **批量一个事务**：`/sync/batch` 200 条约 37-50ms；v1 逐条事务在同等数据下会慢一个数量级。
3. **payload BLOB + 可选 gzip**：超过 4KB 压缩，`size` 记录未压缩体积，`stats.bytes` 对用户仍是真实数据量；读时按 `encoding` 解压。
4. **每会话 rev + baseRev**：乐观锁，冲突返回当前内容，服务端不做业务裁决。
5. **changes 只追加 + 自增 seq**：天然游标；`/changes` 自动记录设备进度，`/ack` 可显式确认；过期且已确认的流水由维护任务清理。
6. **tombstone**：删除也写一条变更，避免旧设备把会话「复活」。
7. **v1 自动迁移**：`PRAGMA user_version` 检测，缺列补列（含旧 `changes.at`），旧 `scrypt$salt$hash` 口令仍可验证。
8. **备份**：`VACUUM INTO` 生成一致性快照，独立「备份与运维」页负责创建/下载/校验/删除；默认每 24 小时自动一份、保留 14 份；恢复必须离线执行 `scripts/restore.mjs`，先校验再覆盖，并保留 `pre-restore-*.db`。

**容量估算**：一条 10KB 的会话压缩后约 2-3KB；10 万条约 200-300MB，SQLite 完全够用。真正的瓶颈是 changes 增长，所以必须保留 `ack`/自动游标。

## 7. 性能实测（本机，Node 22.22.2 / Windows）

| 场景 | 结果 |
| --- | --- |
| 批量 200 条 × 8KB payload | 37-50ms |
| 单条写入（8KB） | 1-2ms/次 |
| 单条读取（gzip 解压） | 3ms |
| SSE 首块到达 | 127ms（假上游每 120ms 发一帧） |
| 200 条 changes 拉取 | < 10ms |

代理本身是流式透传，不做 JSON 解析，CPU 开销可忽略；主要延迟来自上游。

## 8. 多端与部署

- 同一份 `src/` 在 Linux / Windows / macOS 运行；路径全部用 `node:path`；
- 数据目录默认 `./data`，可用 `RELAY_DATA_DIR` 改；
- 启动脚本三平台各一份；systemd / Caddy / Nginx / Docker 示例在 `deploy/`；
- 单文件分发可后续用 Go 平移，接口与数据库不变。

## 9. 已知限制与后续路线

| 限制 | 说明 | 后续 |
| --- | --- | --- |
| SQLite 同步 API 阻塞 | `node:sqlite` 是同步调用，超大 payload 会短暂占住事件循环 | 迁移到 worker 线程或 Go |
| 会话级 LWW | 极端并发可能丢一次编辑 | 消息级合并（message id + 版本） |
| DSH 公网回调 | 平台通常只接受回环地址 | 平台白名单 / 设备码流程 / 手动粘贴兜底 |
| changes 清理依赖游标 | 从未 ack 的设备会阻止清理 | 设备管理页 + 强制过期策略 |
| 自签证书需手动信任 | 内置 TLS 与自签脚本已提供；公网证书交给 Caddy/ACME | `scripts/gen-cert.mjs` + `deploy/` |
| 单机单写 | 不能多实例同时写同一库 | Postgres 适配层 |

## 10. 与客户端的契约

服务端只做「转发 + 存取」，payload 对服务端不透明。客户端升级字段、加消息类型都不需要改服务端；服务端新增能力（上游、DSH）通过可选请求头扩展，旧客户端不传就保持原行为。
