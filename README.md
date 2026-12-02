# 中继服务器 v2.12

客户端与 DeepSeek 官方 API 之间的一层自建服务：**全接口转发 + 多端会话同步 + DSH 账号托管 + 自带 WebUI**。

- Node 22 单进程，核心**零第三方依赖**（只用标准库 + `node:sqlite`）；Argon2id 口令哈希为唯一的原生可选依赖
- Linux / Windows / macOS 同一份代码
- HTTP 与 HTTPS 都支持；推荐 Nginx / Caddy 终止 TLS
- 一个账号可在多台设备登录，聊天记录按增量游标同步
- 服务端集中配置多套上游 API 与多个 DSH 账号，客户端不再各自保存 Key / 令牌

> 这是 `D:/DL/serve.zip`（v1）的升级版。接口与数据库都向后兼容，可直接替换。

---

## 1. 快速开始

需要 **Node.js 22.13+**（`node:sqlite` 已内置）。

```bash
cd relay-server
npm install          # 仅安装 argon2（口令哈希）；不装也能跑，自动回退 scrypt
RELAY_PORT=8443 node src/server.mjs
```

或直接用启动脚本：

| 平台 | 命令 |
| --- | --- |
| Windows | `start-windows.bat` |
| Windows 无窗口 | 双击 `启动-无窗口.vbs`；停止用 `关闭中继.vbs`（日志在 `data/logs/`，PID 在 `data/relay.pid`） |
| Linux | `chmod +x start-linux.sh && ./start-linux.sh` |
| macOS | `chmod +x start-mac.sh && ./start-mac.sh` |
| Windows HTTPS | `npm run cert` 后 `start-https.bat` |
| Linux / macOS HTTPS | `npm run cert` 后 `./start-https.sh` |

首次启动会自动建库并打印管理员账号，**密码只打印这一次**：

```
中继服务器已启用 2.7.1
监听：0.0.0.0:8443
访问：
  http://127.0.0.1:8443
数据：/path/to/relay-server/data/relay.db
上游：https://api.deepseek.com（默认透传客户端 Key）
检查更新：已是最新版本 v2.7.1

首次启动，已创建管理员：
  用户名：admin
  密码：xxxxxxxxxxx
```

浏览器打开 `http://<服务器地址>:8443/`，登录后立刻改密码。

---

## 2. 功能

| 能力 | 说明 |
| --- | --- |
| 全接口转发 | `/api/v1/proxy/*` 透传 `/anthropic/`、`/chat/`、`/user/`、`/models`、`/v1/`、`/beta/`；支持 SSE、multipart、二进制；**也接受直接请求 `/v1/*`、`/anthropic/*`**（自动补前缀，客户端把中继当地址根也能用） |
| 多端同步 | 会话级 LWW；每会话 `rev`；`baseRev` 冲突返回 409 + 最新内容；**走中继的对话由服务端自动抄写**，无需客户端手动上传；增量游标 |
| 会话解析 | 抄写时保留**思考过程、附件（图片/文件元数据+归档）、联网搜索块、AI 正文**；WebUI 按块渲染，思考默认折叠 |
| 批量导出 | `GET /api/v1/sync/export`：一页 50 条完整 payload + 附件下载票据，游标按会话 id 续传；可选 NDJSON 流式。1474 会话约 30 次请求（原先约 1475 次），服务端解码约 0.4 秒 |
| 官方聊天记录 | 「数据同步 → 官方聊天记录」左功能/右列表：先翻完整远端列表并按标题+时间标记「本地没有 / 有更新」；支持拉取可同步/选中/全量，**附件原件一起下载归档**；每个 DS 账号独立定时；可选「异步拉取（全局）」按自定义秒数排队首次拉取 |
| DS 多账号 / 特殊上游 | 每个 DS 网页账号自动成为一个 `kind=dsweb` 上游，参与优先级排序、可改名/启停；聊天按顺序调用，限额/令牌失效自动切下一个；只承载聊天，文件解析与网页搜索随聊天一起，不能单独调用 |
| DS 网页账号转发 | 登录 DS 网页账号后，聊天默认走 Web 协议（文字 + 图片/文档附件，实验性），优先于 API 上游；语音/文件解析/工具仍走 API |
| 语音（实验） | `GET /api/v1/dsweb/voice/voices` 列官方音色；`POST /api/v1/dsweb/voice/asr` 接受 16k PCM/WAV 走 App 的 `/api/v0/asr/ws`；未用真实人声验证 |
| 导出官方格式 | `GET /api/v1/export/deepseek.zip` 流式导出 `deepseek_data-*.zip`（format v3，含附件原件），可直接导入官方客户端 |
| 记录导入 | 直接导入客户端导出的 `deepseek_data-*.zip`（上限 512MB）：流式上传 + 只索引 ZIP 中央目录按需解压；按 `current_message_id` 线性化分支、还原思考/附件/搜索、图片落归档；已有更新副本自动跳过；WebUI 两段式进度条。实测 225MB / 1471 会话 / 643 张图约 7 秒、峰值内存 89MB |
| 运行设置 | WebUI「设置 → 更多设置」改中继名、回收站/调用记录/同步流水保留期、合并导入是否覆盖同名会话；保留策略即时生效无需重启；运行信息只读展示启动参数 |
| 回收站 | 删除改为软删除，保留期 1/7/14/30 天；WebUI 可恢复或彻底删除；跨设备删除即时生效；设置页可一键清空全部历史（二次确认 + 清理孤儿附件） |
| CORS | 预检白名单覆盖全部自定义头（含 `x-relay-session-id` / `x-relay-stream-id` / `last-event-id` / `x-file-name` / `x-file-mime`）；WebView 可用 query `?session_id=` 免预检 |
| 配置 API | 多套上游（名称 / Base URL / Key / 默认），WebUI 增删改测；Key 加密落库；支持主动查询余额并缓存，配合余额阈值自动跳过 |
| 配置 DSH 账号 | 浏览器 PKCE 授权 / 导入令牌；服务端加密保存；资料/余额可刷新；客户端可用 `x-relay-dsh` 指定，没配 Key 时自动用默认账号 |
| WebUI | 顶栏 + 可折叠侧边栏（`<`/`>`，纯符号不溢出）；七页：仪表盘 / 会话管理（三栏，含导入）/ 设备管理 / 数据同步 / 上游接口（统一优先级、余额/阈值状态图标）/ 设置 / 个人资料 |
| 自带诊断 | `GET /api/v1/relay/diagnose`：一次性给出凭据、能力开关、失败率与推荐端点，用于排查「客户端用不了接口」 |
| 检查更新 | 启动时与每 6 小时检查 GitHub Releases，控制台提示新版本；WebUI「设置 → 版本更新」可手动检查、查看发布说明与发布页。只读元数据，不下载、不替换文件 |
| 用量分析 | `calls` 表记录 service/model/tokens/计费单位；按 1h/24h/3d/7d/14d/30d 分桶聚合，无调用的服务自动不显示 |
| 备份与运维 | 立即备份、下载、完整性校验、删除；自动备份与保留份数；离线恢复脚本 |
| HTTPS | 自带 TLS、HTTP 301 跳转、自签证书生成脚本；也支持 Caddy/Nginx 终止 |
| 安全 | Argon2id（可选，自动兼容旧 scrypt）、令牌哈希、AES-GCM、CORS 白名单、CSRF、SSRF、限速、审计、CSP |
| 上游韧性 | 熔断器（closed/open/half-open）+ 指数退避重试；4xx 不熔断，首帧后不重试 |
| SSE 断点续推 | 帧缓冲 + 生产者/消费者分离；断线重连按 `Last-Event-ID` 接回，不重发、不重复计费 |
| 文件原件归档 | 内容寻址 + 原子落盘 + 去重；HMAC 短期票据供 `<img>`/下载跨域访问 |
| 存储 | WAL、批量事务、payload gzip、流水清理、`VACUUM INTO` 备份 |
| 多端 | Linux / Windows / macOS；Docker / systemd 示例 |

接口规范见 **[docs/API.md](docs/API.md)**；架构、威胁模型与性能见 **[docs/DESIGN.md](docs/DESIGN.md)**；客户端对接改动清单见 **[docs/CLIENT-CHANGES.md](docs/CLIENT-CHANGES.md)**。

### 从 auth-demo 移植的增强

这四项来自同类项目 `auth-demo`，均已适配零依赖 ESM 实现，旧客户端不传新请求头时行为完全不变：

| 能力 | 启用方式 | 客户端改动 |
| --- | --- | --- |
| 熔断 + 重试 | 默认开启；`RELAY_BREAKER_THRESHOLD` 等可调 | 无需改动 |
| SSE 断点续推 | 请求带 `x-relay-stream-id` + 重连带 `Last-Event-ID` | 可选增强，见下文 |
| 文件原件归档 | 默认开启；`RELAY_FILES_ENABLED=0` 关闭 | 新增 `/api/v1/files/*`，不动现有上传链路 |
| Argon2id | `npm install` 后自动启用；旧口令登录时静默升级 | 无需改动 |

**SSE 断点续推怎么用**：对话请求带一个 8–64 位随机的 `x-relay-stream-id`（如 `crypto.randomUUID()` 去横线），响应用 `id:` 帧给出递增游标。断线后用同一 stream id 加 `Last-Event-ID: <最后一个 id>` 重新 POST，服务端不再打上游，直接从缓冲接回剩余帧，最后收到 `relay_end`。缓冲为进程内内存，默认保留 30 分钟；服务重启会丢失进行中的流。

---

## 3. 配置

全部走环境变量，不写配置文件。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `RELAY_PORT` | `8443` | 监听端口 |
| `RELAY_HOST` | `0.0.0.0` | 监听地址；只给本机反代时用 `127.0.0.1` |
| `RELAY_DATA_DIR` | `./data` | 数据目录 |
| `RELAY_DATA` | `<data>/relay.db` | SQLite 文件路径 |
| `RELAY_NAME` | `中继服务器` | 默认显示名（WebUI 可改） |
| `RELAY_TLS_CERT` / `RELAY_TLS_KEY` | 空 | 同时给才启用 HTTPS |
| `RELAY_HTTPS_REDIRECT_PORT` | `0` | 启用 TLS 后，另开 HTTP 端口 301 到 HTTPS（如 `80`） |
| `RELAY_PUBLIC_ORIGIN` | 空 | 对外地址，用于 OAuth 回跳；如 `https://relay.example.com` |
| `RELAY_DSH_REDIRECT_URI` | 空 | 单独指定 DSH 回调；优先于 `RELAY_PUBLIC_ORIGIN` |
| `RELAY_UPSTREAM` | `https://api.deepseek.com` | 默认上游（数据库没有配置时兜底） |
| `RELAY_UPSTREAM_KEY` | 空 | 全局 API Key；设置后客户端不必再填 |
| `RELAY_AUTO_DSH_DEFAULT` | `1` | 没有任何 Key 时，自动使用默认 DSH 账号（仅 DeepSeek 上游） |
| `RELAY_ALLOW_PRIVATE_UPSTREAM` | `0` | 允许上游指向内网（默认拒绝，防 SSRF） |
| `RELAY_ALLOWED_ORIGINS` | 空 | 逗号分隔的跨域白名单；`*` 表示任意（不带 Cookie） |
| `RELAY_ALLOW_WEBVIEW_ORIGIN` | `1` | 放行 Android WebView 固定来源 `appassets.androidplatform.net` |
| `RELAY_ALLOW_NULL_ORIGIN` | `1` | 允许 WebView 的 `Origin: null` |
| `RELAY_ALLOW_LAN_ORIGINS` | `1` | 允许回环/局域网来源直连 |
| `RELAY_TRUST_PROXY` | `0` | 在 Nginx/Caddy 后面才开，用于读 `X-Forwarded-For` |
| `RELAY_HTTPS_BRIDGE_PORT` | `0` | 内置 HTTPS 桥端口。公网走隧道/反代但本地是 HTTP 时，把隧道出口指向此端口，自动补 `X-Forwarded-Proto: https`，详见 `docs/HTTPS-SETUP.md` |
| `RELAY_PROXY_PREFIXES` | 见上 | 代理路径前缀，逗号分隔 |
| `RELAY_BACKUP_DIR` | `<data>/backups` | 备份目录 |
| `RELAY_BACKUP_INTERVAL_HOURS` | `24` | 自动备份间隔；`0` 关闭 |
| `RELAY_BACKUP_KEEP` | `14` | 最多保留份数，超出删最旧的 |
| `RELAY_MAX_AUTH_BODY` | 64KB | 登录/设置请求体上限 |
| `RELAY_MAX_JSON_BODY` | 4MB | 普通 JSON 上限 |
| `RELAY_MAX_SYNC_BODY` | 32MB | 同步批请求上限 |
| `RELAY_MAX_PROXY_BODY` | 256MB | 代理上传上限（流式计数） |
| `RELAY_MAX_PAYLOAD` | 24MB | 单会话 payload 上限 |
| `RELAY_BATCH_LIMIT` | `200` | 单批同步条数 |
| `RELAY_CHANGES_PAGE` | `500` | changes 单页条数 |
| `RELAY_LOGIN_PER_IP` | `10` | 10 分钟内每 IP 登录失败上限 |
| `RELAY_API_PER_MINUTE` | `600` | 每用户普通 API 每分钟上限 |
| `RELAY_PROXY_PER_MINUTE` | `120` | 每用户代理每分钟上限 |
| `RELAY_SYNC_RETENTION_DAYS` | `180` | 变更流水保留天数 |
| `RELAY_COMPRESS_ABOVE` | `4096` | 超过该字节数才 gzip，0 关闭 |
| `RELAY_SECRET` | 空 | 加密 DSH/上游 Key 的主密钥；留空自动生成 `data/secret.key` |
| `RELAY_ADMIN_PASSWORD` | 空 | 首次启动的管理员密码；留空随机生成并打印 |
| `RELAY_LOGIN_BROWSER` | 空 | 登录弹窗使用的浏览器路径，默认自动找 Chrome / Edge |
| `RELAY_DSWEB_BASE` | `https://chat.deepseek.com` | 官方站点，测试时可指向本地 mock |
| `RELAY_DSWEB_FILES_BASE` | `https://files.deepseek.com/api` | 附件原件服务；拉取时按 `signed_path` + `ty=p/r` 下载 |
| `RELAY_DSWEB_CONCURRENCY` | `2` | 拉取并发 |
| `RELAY_DSWEB_INTERVAL_MS` | `300` | 每条之间的间隔，避免官方限流 |
| `RELAY_DSWEB_COOLDOWN_MIN` | `30` | 命中限额后暂停该账号多久（分钟） |
| `RELAY_UPDATE_CHECK` | `1` | 是否检查新版本；`0` 完全关闭 |
| `RELAY_UPDATE_REPO` | `xdtbp/DaFeiYu-relay-server` | GitHub 仓库（`owner/repo`） |
| `RELAY_UPDATE_TOKEN` | 空 | 仓库私有时的只读令牌（Releases: Read）；公开后无需配置 |
| `RELAY_UPDATE_URL` | 空 | 自定义 JSON 清单，内网 / 镜像部署时优先于 GitHub |
| `RELAY_UPDATE_TTL_MS` | `21600000` | 检查结果缓存时长（6 小时） |
| `RELAY_UPDATE_TIMEOUT_MS` | `8000` | 单次检查超时 |
| `RELAY_SEARCH_MAX_SCAN` | `20000` | 单次搜索最多扫描多少条会话（防极端库拖死请求） |
| `RELAY_SEARCH_CACHE_CHARS` | `24000000` | 搜索文本缓存上限（字符）；超出按最早写入淘汰 |
| `RELAY_LOG_LEVEL` | `info` | `error` / `warn` / `info` / `debug` |

完整示例见 `.env.example`。

---

## 4. 检查更新

版本号只有一个来源：`package.json`。启动时和每 6 小时各检查一次，**只有远端版本严格大于本地才提醒**（同版本、降级、预发布低于正式版都不提示）：

```
发现新版本：v2.7.1 → v2.7.2
  发布：v2.7.2
  下载：https://github.com/xdtbp/DaFeiYu-relay-server/releases/tag/v2.7.2
  提示：替换程序文件后重启进程即可，数据目录无需迁移。
```

WebUI「设置 → 版本更新」同样可以查看当前 / 最新版本、发布时间和发布说明，并强制刷新一次检查结果。

版本比较规则（`src/update.mjs`）：

- 按 `major.minor.patch` 逐段做**数值**比较，`2.10.0 > 2.9.9`；
- 预发布按 semver：`2.7.0-beta.2 < 2.7.0-beta.10 < 2.7.0-rc.1 < 2.7.0`；
- 允许 `v` 前缀与 `+build` 元数据；无法解析的版本一律视为相等，宁可不提醒也不误报。

检查更新**只读**元数据，不下载、不覆盖文件、不重启进程——否则它就是一个远程代码执行入口。

私有仓库期需要只读令牌：

```bash
RELAY_UPDATE_TOKEN=github_pat_xxx
```

也可以完全不访问 GitHub，自建一份清单：

```json
{ "version": "2.7.2", "url": "https://example.com/relay/v2.7.2", "notes": "修复若干问题" }
```

```bash
RELAY_UPDATE_URL=https://example.com/relay/latest.json
```

---

## 5. 安全清单（公网必做）

1. **上 TLS**：Caddy / Nginx 反代到 `127.0.0.1:8443`，或配置 `RELAY_TLS_CERT/KEY`；
2. 中继只监听 `127.0.0.1`（反代模式），防火墙只开 443；
3. 登录 WebUI 后**立即修改 admin 密码**；
4. 设置 `RELAY_ALLOWED_ORIGINS` 为实际前端域名，不要留空给公网；
5. 如无特殊需要，不要开 `RELAY_ALLOW_PRIVATE_UPSTREAM`；
6. 定期备份 `data/relay.db`；或用 WebUI「备份与运维」页立即备份、下载、校验；
7. 不要把 `data/secret.key` 一起提交到 Git；换密钥会导致已保存的 DSH/上游 Key 无法解密。

服务端已内置：scrypt 慢哈希、令牌只存哈希、AES-256-GCM、登录双维度限速、CORS 白名单、CSRF 同源校验、SSRF 内网拦截、请求体上限、nonce CSP、审计日志。

### 4.1 HTTPS 怎么开

默认是 HTTP，只是因为还没有提供证书，不是不支持 HTTPS。三种方式：

**推荐：Caddy / Nginx 终止 TLS**（公网）

```caddyfile
relay.example.com {
  reverse_proxy 127.0.0.1:8443 {
    flush_interval -1
  }
}
```

中继监听 `127.0.0.1:8443`，Caddy 自动申请和续期证书。完整示例在 `deploy/`。

**本机 / 局域网：自签证书（一键）**

```bash
npm run cert
# Windows
start-https.bat
# Linux / macOS
chmod +x start-https.sh && ./start-https.sh
```

脚本会自动设置 `RELAY_TLS_CERT` / `RELAY_TLS_KEY`，并默认在 8080 做 HTTP → HTTPS 跳转（可用 `RELAY_HTTPS_REDIRECT_PORT` 改）。浏览器首次会提示证书不受信任，需要手动信任；公网不要用自签证书。

**手动控制跳转端口**

一键 HTTPS 启动器默认用 8080。想改成 80：

```bash
RELAY_HTTPS_REDIRECT_PORT=80
```

会另开一个 HTTP 端口，把所有请求 301 到 `https://<host>:<port>`。Linux 上绑定 80 需要 root 或 `CAP_NET_BIND_SERVICE`；普通用户可用 `8080`，或交给 Caddy/Nginx 处理跳转。

> Android 客户端的 WebView Origin 固定是 `https://appassets.androidplatform.net`。用 HTTPS 中继可以避免 WebView 的混合内容限制；服务端默认已放行这个来源，仍要求 `x-relay-token`。

---

## 6. 客户端接入

两个客户端（`D:/zh/ds_web` 与 `2026-11-17-12-51-13`）都已经内置 `web/src/services/relay.ts` 与 `relaySync.ts`，**无需改代码即可连 v2**。对应关系：

```ts
// 1. 连接测试
GET  /api/v1/relay/info
// 2. 登录换令牌
POST /api/v1/auth/login        { username, password, device }
// 3. 之后所有请求带
x-relay-token: shr_...
// 4. 同步
GET    /api/v1/sync/state
GET    /api/v1/sync/changes?since=<cursor>
GET    /api/v1/sync/sessions/:id
PUT    /api/v1/sync/sessions/:id   { baseRev, updatedAt, deleted, payload }
DELETE /api/v1/sync/sessions/:id   { baseRev }
POST   /api/v1/sync/batch          { items }
// 5. 转发
POST /api/v1/proxy/anthropic/v1/messages
```

**可选增强**：

| 需求 | 做法 |
| --- | --- |
| 指定某套上游 | 请求头 `x-relay-upstream: <id|name>` |
| 使用服务端 DSH 账号 | 请求头 `x-relay-dsh: <id|default>`；不传且没有 Key 时自动用默认账号 |
| 显式确认同步进度 | `POST /api/v1/sync/ack {cursor}` |

> 客户端只带 `x-relay-token`、不带上游 Key 时，只要 WebUI 里有一个状态正常的默认 DSH 账号，代理会自动用它；不需要在 App 里再填 API Key。

客户端设置页的「中继服务器」有两种接法：

**App（推荐，当前客户端已改为这种）**：只填地址 + 密钥，密钥是 WebUI「账号与令牌」里创建的 `shr_...`；所有请求带 `x-relay-token`，不再调登录接口。

- 地址：`https://relay.example.com` 或 `http://192.168.1.x:8443`
- 密钥：`shr_...`（只显示一次，创建后立刻复制）

**Web / 旧客户端**：地址 + 用户名 + 密码，「测试连接」走 `GET /api/v1/sync/state`，登录换令牌后同上。

> Android WebView 的 Origin 固定为 `https://appassets.androidplatform.net`。服务端已默认放行；如需收紧，可设 `RELAY_ALLOW_WEBVIEW_ORIGIN=0`，再用 `RELAY_ALLOWED_ORIGINS` 精确控制。

---

## 7. 部署

### 6.1 systemd

```ini
[Unit]
Description=dafeiyu relay
After=network-online.target

[Service]
WorkingDirectory=/opt/dafeiyu-relay
ExecStart=/usr/bin/node src/server.mjs
Environment=RELAY_PORT=8443
Environment=RELAY_HOST=127.0.0.1
Environment=RELAY_PUBLIC_ORIGIN=https://relay.example.com
Restart=always
User=relay
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

见 `deploy/relay.service`。

### 6.2 Caddy（自动 HTTPS，推荐）

```caddyfile
relay.example.com {
  reverse_proxy 127.0.0.1:8443 {
    flush_interval -1
  }
}
```

`flush_interval -1` 让 SSE 不被缓冲。见 `deploy/Caddyfile`。

### 6.3 Nginx

```nginx
server {
  listen 443 ssl http2;
  server_name relay.example.com;
  ssl_certificate     /etc/letsencrypt/live/relay.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

  client_max_body_size 256m;

  location / {
    proxy_pass http://127.0.0.1:8443;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;          # SSE 必须
    proxy_read_timeout 3600s;
  }
}
```

设 `RELAY_TRUST_PROXY=1` 才能读到真实 IP。见 `deploy/nginx.conf`。

### 6.4 Docker

```bash
docker build -t dafeiyu-relay -f deploy/Dockerfile .
docker run -d --name relay -p 8443:8443 \
  -v relay-data:/app/data \
  -e RELAY_PUBLIC_ORIGIN=https://relay.example.com \
  dafeiyu-relay
```

或 `docker compose -f deploy/docker-compose.yml up -d`。

### 6.5 单文件分发

Node 22 可用 SEA（Single Executable Application）打包，但配置较繁琐；更简单的是：

```bash
npx @yao-pkg/pkg src/server.mjs --targets node22-linux-x64,node22-win-x64,node22-macos-arm64
```

或后续按 `docs/DESIGN.md` 平移到 Go（`go:embed` + 单二进制），接口与数据库不变。

---

## 8. 升级与备份

### 从 v1（serve.zip）升级

直接用 v2 指向旧 `relay.db`：

```bash
RELAY_DATA=/old/path/relay.db node src/server.mjs
```

启动时自动：

- 补 `users.disabled`、`tokens.prefix/revoked_at`、`sessions.size/encoding`、`changes.at`、`calls.profile/dsh_id/bytes` 等列；
- 保留全部账号、会话、游标；
- 旧 `scrypt$salt$hash` 口令仍可登录。

已用 v1 数据库实测通过（`npm run test:migration`）。

### 备份与恢复

WebUI 有独立的 **「备份与运维」** 页面：

- 立即备份（`VACUUM INTO` 一致性快照，不停机）；
- 列表显示时间、大小，可下载、校验完整性、删除；
- 默认每 24 小时自动备份一次，保留最新 14 份（`RELAY_BACKUP_INTERVAL_HOURS` / `RELAY_BACKUP_KEEP` 可调）；
- 备份默认在 `data/backups/`，建议再复制一份到异地。

**恢复（必须离线）**：

```bash
# 1. 停止中继
# 2. 校验并恢复，脚本会先保存当前库为 pre-restore-*.db
node scripts/restore.mjs backup-2026-11-26T08-40-58-216Z.db
# 3. 重新启动
node src/server.mjs
```

脚本会先 `PRAGMA integrity_check`，失败拒绝恢复；检测到 `relay.db-wal` 时会提示先停服务（确认已停可加 `--force`）。

**手动备份**：停机复制 `data/relay.db`（连同 `-wal`、`-shm`），或 `sqlite3 relay.db ".backup backup.db"`。

---

## 9. 测试

```bash
# 一个实例
RELAY_PORT=18443 RELAY_ADMIN_PASSWORD=smoke-test-123 node src/server.mjs

# 另一个终端
BASE=http://127.0.0.1:18443 RELAY_PASSWORD=smoke-test-123 npm run smoke
BASE=http://127.0.0.1:18443 RELAY_PASSWORD=smoke-test-123 npm run test:perf
BASE=http://127.0.0.1:18443 RELAY_PASSWORD=smoke-test-123 node test/backup-test.mjs
npm run test:proxy-auth
npm run test:migration
npm run test:update      # 版本号比较 + 检查更新，自带本地清单服务器，不联网
npm run test:search      # 搜索文本抽取 + 多关键词 + 接口端到端
npm run test:export      # 批量导出分页 + 附件票据 + NDJSON
npm run test:export-deepseek  # 官方格式导出 + ZIP 写入器 + 回灌
npm run test:dsweb       # 官方账号：多账号 / 差异 / 合并 / 附件 / 定时 / 异步队列（本地 mock）
npm run test:voice       # 语音实验接口（本地 mock WebSocket）
npm run test:failover    # DS 账号限额标记与自动切换
```

代理/SSE 测试需要先启动假上游与两个实例：

```bash
node test/mock-upstream.mjs
RELAY_PORT=18444 RELAY_UPSTREAM=http://127.0.0.1:19090 \
RELAY_UPSTREAM_KEY=server-key-123 RELAY_ALLOW_PRIVATE_UPSTREAM=1 \
RELAY_ADMIN_PASSWORD=smoke-test-123 node src/server.mjs
RELAY_PORT=18445 RELAY_UPSTREAM=http://127.0.0.1:19090 \
RELAY_ALLOW_PRIVATE_UPSTREAM=1 RELAY_ADMIN_PASSWORD=smoke-test-123 node src/server.mjs

BASE=http://127.0.0.1:18444 NO_KEY_BASE=http://127.0.0.1:18445 \
RELAY_PASSWORD=smoke-test-123 npm run test:proxy
```

本机实测：契约 33 项、凭据选择 8 项、备份/令牌 11 项、代理/SSE 9 项、迁移 7 项、性能 5 项、熔断 9 项、口令 4 项、文件归档 14 项、断点续推 9 项、聊天记录导入 18 项全部通过；WebUI 内联脚本编译自检 + 无头浏览器验证（六页切换、页面滚动、空状态不重复、附件/思考渲染、侧边栏折叠、直连代理路径、导入进度条、更多设置读写、搜索结果外链）。真实 225MB 导出包端到端导入 1471 会话 + 643 图片，约 11 秒（上传 6 秒 + 后台 4 秒）。

---

## 10. 目录

```
relay-server/
├── src/                 服务端（config/crypto/store/http/auth/proxy/dsh/routes/webui/server）
├── scripts/
│   ├── gen-cert.mjs     生成自签 TLS 证书
│   └── restore.mjs      离线恢复备份
├── docs/API.md          统一接口规范
├── docs/DESIGN.md       架构、威胁模型、性能
├── docs/CLIENT-CHANGES.md  客户端对接改动清单（含代码片段）
├── deploy/              systemd / Caddy / Nginx / Docker
├── test/                契约、代理/SSE、迁移、性能、备份、UI
│   ├── ui-dashboard.png WebUI 概览截图
│   ├── ui-backup.png    WebUI 备份与运维截图
│   └── ui-login.png     登录页截图
├── start-windows.bat
├── 启动-无窗口.vbs      Windows 后台启动（调用 scripts/start-hidden.ps1）
├── 关闭中继.vbs        Windows 后台停止（调用 scripts/stop-relay.ps1）
├── start-linux.sh
├── start-mac.sh
├── start-https.bat
├── start-https.sh
└── .env.example
```

## 11. 许可

客户端前端基于 DeepSeek 官方 `chat-demo`（MIT）修改；本中继为独立实现，仅做转发与存取，与 DeepSeek 官方无关。账号登录属于非公开用法，请自行评估风险。
