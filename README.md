# deeplink-relay-server

## 简介

deeplink-relay-server 是 deeplink 生态的私有中继：向上把 DeepSeek 官方 API 与网页版包装成统一接口，向下为手机端与 Web 端提供多设备会话同步、附件归档、官方记录导入导出，以及统一的账号与上游管理。单进程、不依赖任何外部服务，数据全部留在自己的机器上；唯一的运行时依赖是不必需的 `argon2`（口令哈希，未安装时自动回退到内置 scrypt）。

架构：多个客户端（手机端 & Web）— 中继服务器 — 官方 API。

```mermaid
flowchart LR
    subgraph clients["客户端"]
        A["deeplink<br/>手机端"]
        B["deeplink-web<br/>Web 端"]
    end
    subgraph relay["中继服务器（本项目）"]
        R["转发 · 同步 · 归档<br/>官方账号 · WebUI"]
    end
    C["DeepSeek 官方 API<br/>api.deepseek.com"]
    D["DeepSeek 网页版<br/>chat.deepseek.com"]
    A -->|HTTPS / SSE| R
    B -->|HTTPS / SSE| R
    R -->|"OpenAI / Anthropic 兼容协议"| C
    R -->|"历史 · 附件 · 聊天（PoW）"| D
```

配套项目：

| 项目 | 说明 |
| --- | --- |
| [deeplink](https://github.com/xdtbp/deeplink) | 手机端客户端 |
| [deeplink-web](https://github.com/xdtbp/deeplink-web) | Web 端客户端 |
| **deeplink-relay-server**（本项目） | 中继服务器 |

三个项目共同打造一个私人的 DS 生态。目前有配套的 Web 版 DS 与手机版 DS，均与中继服务器完美对接。项目大量使用 AI 进行开发。

参考与致谢：

- [auth-demo](https://github.com/ChronoKnight-ZZH/auth-demo) — 文件归档与票据设计来源
- [dsh-ee](https://github.com/hikariming/dsh-ee) — DSH 账号托管思路来源
- [deepseek-exporter](https://github.com/agoramachina/deepseek-exporter) — 官方导出格式参考

## 功能

| 功能 | 说明 |
| --- | --- |
| 全接口转发 | OpenAI / Anthropic 兼容协议；多上游按优先级调用，余额阈值跳过；SSE 逐块透传，断线可续推 |
| 会话同步 | 多端实时同步（SSE 推送 + 增量流水 + 回收站）；正文 gzip 存储 |
| DSH 账号托管 | 设备授权登录、令牌自动续期、余额实时查询 |
| DS 网页账号 | 浏览器弹窗登录，多账号统一管理；每个账号即一条 `dsweb` 上游，聊天按顺序调用，限额/令牌失效自动切换 |
| 官方聊天记录 | 远端列表差异标记（本地没有 / 有更新），增量/全量/定时/异步拉取；附件原件一起下载归档 |
| 网页账号转发 | 无 API Key 时聊天走网页协议：DeepSeekHashV1 PoW（复用官网 WASM），支持图片/文档附件与联网搜索 |
| 搜索 | 服务端全文搜索：正文 + 思考 + 联网来源 + 附件名，多词 AND，结果缓存 |
| 记录导入 | 直接导入客户端导出的 `deepseek_data-*.zip`（≤512MB）：流式解压、分支线性化、图片落归档 |
| 导出 | `GET /api/v1/export/deepseek.zip` 官方格式导出（含附件）；`GET /api/v1/sync/export` 分页批量导出（NDJSON 流式） |
| 语音 | `POST /api/v1/dsweb/voice/asr` 实验接口（16k PCM/WAV），TTS 音色列表查询 |
| 文件归档 | 内容寻址去重、原子落盘、HMAC 短期票据访问 |
| 附件压缩 | 维护页内置：均衡 / 极限 / 自定义三档画质 + 快速 / 标准 / 省资源三档速度（并发 4/2/1），WebP 重编码；**内置 sharp 编码器（随包分发，无需安装 ffmpeg）**；压缩前自动硬链接备份，支持取消与实时进度 |
| WebUI | 会话 / 存储 / 备份 / 审计 / 设置 / 官方记录管理，单文件内联、无外部依赖 |
| 备份 | 每日自动 `VACUUM INTO` 快照，保留 14 份；WebUI 可下载/校验/恢复 |
| 更新检查 | 只读远端版本元数据，支持 GitHub Release 与自建清单 |

## 服务结构

```mermaid
flowchart TB
    subgraph edge["接入层"]
        HTTP["http.mjs<br/>路由分发 · 鉴权 · 限流 · 日志"]
        BRIDGE["https-bridge.mjs<br/>隧道回源补 X-Forwarded-Proto"]
    end
    subgraph core["业务层"]
        ROUTES["routes.mjs<br/>账号/令牌/同步/搜索/设置"]
        PROXY["proxy.mjs<br/>上游选择 · 熔断重试 · 用量统计"]
        DSWEB["dsweb-routes.mjs<br/>多账号 · 定时 · 异步队列"]
        DSPROXY["dsweb-proxy.mjs<br/>Web 协议适配 OpenAI/Anthropic"]
        POW["dsweb-pow.mjs<br/>DeepSeekHashV1 WASM"]
        SYNC["sync/changes<br/>增量流水 · 会话版本"]
    end
    subgraph data["数据层"]
        STORE["store.mjs<br/>node:sqlite · WAL · 迁移"]
        FILES["files.mjs<br/>内容寻址归档 · 票据"]
        BACKUP["backup<br/>VACUUM INTO 快照"]
    end
    HTTP --> ROUTES --> STORE
    HTTP --> PROXY --> DSWEB --> POW
    PROXY --> FILES
    HTTP --> DSWEB
```

| 模块 | 职责 |
| --- | --- |
| `src/server.mjs` | 启动装配：端口、HTTPS 桥、定时任务、维护线程 |
| `src/http.mjs` | 请求日志、JSON 读写、错误响应、限流预算 |
| `src/auth.mjs` | 用户/设备/会话令牌，能力白名单 |
| `src/routes.mjs` | 账号、令牌、同步、文件、搜索、设置、备份 |
| `src/proxy.mjs` | 转发主链路：上游解析、SSRF 校验、熔断、SSE 续推、用量统计 |
| `src/store.mjs` | SQLite 存储：WAL、会话版本、增量流水、自动迁移 |
| `src/files.mjs` | 附件归档：sha256 去重、原子写、票据下载 |
| `src/dsweb*.mjs` | 官方网页版：账号、历史拉取、附件下载、Web 协议聊天、语音 |
| `src/dsh.mjs` | DSH 账号设备授权与令牌续期 |
| `src/settings.mjs` | 运行参数（热生效）与高级设置 |
| `src/export*.mjs` | 官方格式导出 / 批量导出 / 流式 ZIP 写入器 |
| `src/archive-import.mjs` | 客户端导出包导入 |
| `src/update.mjs` | 版本检查（只读，不自动下载） |

数据目录：

```
data/
├─ relay.db          主库（WAL）
├─ secret.key        令牌/上游加密密钥（自动生成，勿外传）
├─ files/blobs/      附件原件（sha256 分桶）
├─ backups/          自动备份
└─ logs/             运行日志
```

## 接口定义

完整接口契约与变更记录见 [`docs/API.md`](docs/API.md)，速查表见 [`docs/API-INDEX.md`](docs/API-INDEX.md)。

## 快速配置

环境要求：Node 22.13+（使用内置 `node:sqlite`）。运行时可选安装 `argon2`（仅用于口令哈希，未安装时自动回退到内置 scrypt，功能不受影响）。

```bash
# 启动（首次自动创建管理员，账号密码打印在控制台）
RELAY_PORT=8443 RELAY_HOST=127.0.0.1 node src/server.mjs

# Windows 无窗口启动
wscript.exe 启动-无窗口.vbs

# 运行测试
npm run smoke
```

关键环境变量（完整列表见 `.env.example`）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `RELAY_PORT` / `RELAY_HOST` | `8443` / `127.0.0.1` | 监听地址；公网部署保持 127.0.0.1，由反代对外 |
| `RELAY_ADMIN_PASSWORD` | 随机 | 首次启动的管理员密码 |
| `RELAY_PUBLIC_ORIGIN` | 自动 | 对外访问地址，影响 Cookie 与回调 |
| `RELAY_UPSTREAM` / `RELAY_UPSTREAM_KEY` | 官方 API | 默认上游与其 Key |
| `RELAY_DATA_DIR` | `./data` | 数据目录 |
| `RELAY_UPDATE_REPO` | `xdtbp/deeplink-relay-server` | 更新检查仓库 |
| `RELAY_FFMPEG` | 自动探测 | 附件压缩的可选兜底编码器（默认用内置 sharp，无需配置） |
| `RELAY_UPDATE_TOKEN` | 空 | 仓库私有时需要的只读 PAT |

**开机自启（Windows）**：

```bash
node scripts/install-autostart.mjs            # 写入当前用户「启动」文件夹，登录后无窗口拉起
node scripts/install-autostart.mjs --status   # 查看状态
node scripts/install-autostart.mjs --remove   # 卸载
```

**Linux（systemd）**：

```ini
[Unit]
Description=deeplink-relay-server
After=network-online.target

[Service]
WorkingDirectory=/opt/deeplink-relay-server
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

Docker：`docker build -t deeplink-relay-server -f deploy/Dockerfile .`，或 `docker compose -f deploy/docker-compose.yml up -d`。

## 公网安全配置指南

1. **TLS 终止**：Caddy / Nginx 对外提供 HTTPS，回源 127.0.0.1:8443；或直接把隧道出口指向 8444（内置桥，自动补 `X-Forwarded-Proto`）。Caddy 需 `flush_interval -1`，Nginx 需 `proxy_buffering off`（SSE 必需）。
2. **最小暴露**：`RELAY_HOST` 保持 `127.0.0.1`，只有反代对外；8444 只监听 127.0.0.1，勿直接暴露。
3. **强口令**：管理员密码 ≥ 8 位；`data/secret.key` 是加密根，泄露等于全部令牌/上游 Key 泄露，务必随数据一起保密。
4. **令牌收敛**：客户端用 `shr_...` 设备令牌并按需裁剪能力白名单；不用的令牌及时撤销。
5. **转发面收窄**：`RELAY_PROXY_PREFIXES` 按需裁剪路径白名单；上游 SSRF 校验默认拦截私网/内网地址，仅测试环境放开 `RELAY_ALLOW_PRIVATE_UPSTREAM`。
6. **限流与审计**：API 预算默认开启；WebUI 审计日志覆盖登录、令牌、上游、设置变更；`RELAY_TRUST_PROXY=1` 后审计记录的是反代传来的真实 IP。
7. **官方账号隔离**：DS 网页账号令牌 AES-256-GCM 加密落库，接口不回显；使用属非公开用法，注意频率与风控风险。
8. **更新检查只读**：检查更新仅拉取版本元数据，不自动下载、不替换文件。
9. **备份异地化**：`data/backups/` 建议再同步一份到外部存储。

## 客户端接入指南

能力探测：`GET /api/v1/relay/info` 返回版本、开关与能力矩阵，客户端据此置灰功能。

鉴权二选一：

- **设备令牌（推荐）**：WebUI「账号与令牌」创建 `shr_...`，所有请求带 `x-relay-token`
- **账密登录**：`POST /web/login` 换会话令牌

核心端点：

| 用途 | 端点 |
| --- | --- |
| 聊天转发 | `/api/v1/proxy/v1/chat/completions`（OpenAI）、`/api/v1/proxy/anthropic/v1/messages`（Anthropic） |
| 会话同步 | `/api/v1/sync/index`、`/sync/sessions/:id`、`/sync/changes`、`/sync/stream`（SSE） |
| 批量拉取 | `/api/v1/sync/export?limit=50`（附件票据内嵌，游标续传） |
| 附件 | `/api/v1/files/originals`、`/api/v1/files/tickets`（批量签票） |
| 搜索 | `/api/v1/search?q=&scope=` |
| 官方记录 | `/api/v1/dsweb/*`（账号、差异、拉取、定时） |

上游选择：`x-relay-upstream: <id|name>` 指定；不传时按「已配置的上游」顺序调用。客户端只带中继令牌时，存在可用 DSH 账号会自动接管，无需再填 API Key。

同步语义：会话带独立 `rev`，写入需 `baseRev`，冲突返回当前内容由客户端裁决；`changes` 增量流水带游标，`/sync/ack` 确认进度。

## 备份指南

- **自动**：每 24 小时 `VACUUM INTO` 一致性快照到 `data/backups/`，保留 14 份（`RELAY_BACKUP_INTERVAL_HOURS` / `RELAY_BACKUP_KEEP` 可调），不停机。
- **手动（WebUI）**：「备份与运维」页支持立即备份、下载、完整性校验、删除。
- **手动（命令行）**：停机后复制 `data/relay.db`（连同 `-wal`、`-shm`），或 `sqlite3 relay.db ".backup backup.db"`。
- **附件**：`data/files/blobs/` 与 `data/secret.key` 需随库一起备份，缺一不可。
- **恢复（必须离线）**：

```bash
node scripts/restore.mjs backup-2026-xx-xxTxx-xx-xx.db   # 先 integrity_check，再恢复
```

脚本会先把当前库保存为 `pre-restore-*.db`；检测到 `relay.db-wal` 时提示先停服务。

## 更新与升级

- 检查更新：启动后与每 6 小时各一次，只有远端版本严格大于本地才提醒；WebUI「设置 → 版本更新」可手动刷新/手动更新。
- 自动更新（可选）：设置 `RELAY_UPDATE_AUTO=1` 后，检测到新版本会在后台下载、校验、解压并预检依赖，随后短暂重启；`update-supervisor.mjs` 会等待 `/healthz` 与 `/readyz`，失败自动恢复程序快照和更新前数据库。
- 只更新代码：默认选 `*-src.zip`，不覆盖 `data/`、`node_modules/`、`node/`；依赖或 Node 版本要求变化时拒绝自动更新，需要手动使用完整 run 包。
- 自建清单：`RELAY_UPDATE_URL` 指向 JSON（`{"version":"…","url":"…","sha256":"…","notes":"…"}`），适合服务器访问不了 GitHub 的场景。
- 安全：自动更新要求发布包带 SHA256（GitHub 资产 digest 或清单 `sha256`）；没有摘要默认拒绝，只有显式 `RELAY_UPDATE_ALLOW_UNSIGNED=1` 才放宽。
- 自动更新状态保存在 `data/updates/state.json`，明细日志在 `data/updates/update.log`。

## 测试

```bash
npm run smoke              # 契约 33 项
npm run test:search        # 搜索 31 项
npm run test:export        # 批量导出 18 项
npm run test:export-deepseek  # 官方格式导出 14 项
npm run test:dsweb         # 官方账号 37 项
npm run test:failover      # 限额切换 7 项
npm run test:voice         # 语音 5 项
npm run test:dsweb-proxy   # Web 协议适配 7 项
npm run test:update        # 更新检查 23 项（不联网）
npm run test:migration     # 迁移 7 项
```

## 目录

```
├─ src/            服务端源码（仅可选依赖 argon2）
├─ public/         WebUI 静态资源（KaTeX 本地化）
├─ docs/           API 契约、设计文档、发布清单
├─ test/           单元与端到端测试（官方接口全部走本地 mock）
├─ scripts/        备份恢复、证书生成、开机自启
├─ deploy/         systemd / Caddy / Nginx / Docker 示例
└─ data/           运行数据（自动生成）
```

## 许可

客户端前端基于 DeepSeek 官方 `chat-demo`（MIT）修改；本中继为独立实现，仅做转发与存取，与 DeepSeek 官方无关。账号登录属于非公开用法，请自行评估风险。
