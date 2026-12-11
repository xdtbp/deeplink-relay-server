# deeplink-relay-server

<p align="center">
  <strong>私人 DeepSeek 生态的中继服务器</strong><br />
  统一上游转发 · 多端会话同步 · 官方记录归档 · 单机可部署
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-2.21.2-2f81f7" />
  <img alt="node" src="https://img.shields.io/badge/node-%3E%3D22.13-339933" />
  <img alt="database" src="https://img.shields.io/badge/database-SQLite%20%2B%20WAL-003b57" />
  <img alt="license" src="https://img.shields.io/badge/license-private-lightgrey" />
</p>

> 当前版本：**2.21.2**（2026-12-11）
>
> 公开仓库：<https://github.com/xdtbp/deeplink-relay-server>  
> 私有仓库：<https://github.com/xdtbp/deeplink-relay-server-private>

## 项目定位

deeplink-relay-server 是 deeplink 生态的私有中继层。它把 DeepSeek 官方 API、官方网页版、DSH 账号和第三方兼容网关包装成统一接口，为手机端、Web 端和浏览器 WebUI 提供聊天、会话同步、附件归档、官方记录拉取与导出能力。

设计目标：

- **单进程、单机可跑**：一个 Node.js 进程 + 本地 SQLite，没有 Redis、消息队列或对象存储依赖。
- **数据留在自己机器上**：会话、附件、账号令牌与密钥全部保存在本地数据目录。
- **客户端无感切换上游**：官方 API、第三方 API、DSH 账号、DS 网页账号可以按顺序编排与故障切换。
- **官方能力尽量保留**：联网搜索、思考、附件、引用来源、重新生成与历史版本。

## 总体架构

```mermaid
flowchart TB
    subgraph clients["客户端"]
        android["deeplink<br/>Android"]
        web["deeplink-web<br/>Web 客户端"]
        browser["浏览器<br/>WebUI"]
    end

    subgraph edge["接入层"]
        proxy["Caddy / Nginx / 隧道<br/>TLS · SSE 透传"]
        http["http.mjs<br/>路由 · 鉴权 · 限流 · 日志"]
    end

    subgraph core["中继核心"]
        auth["auth.mjs<br/>用户 / 设备 / 能力"]
        client["client-api.mjs<br/>Client API v3"]
        relay["proxy.mjs<br/>上游选择 · 熔断 · SSE"]
        sync["同步与搜索<br/>会话 · 增量流水 · 全文索引"]
        dsweb["dsweb-routes.mjs<br/>DS 账号 · 定时拉取"]
        dsproto["dsweb-proxy.mjs<br/>网页协议适配<br/>PoW · 搜索 · 重新生成"]
        ui["WebUI<br/>单文件内联前端"]
        updater["self-update.mjs<br/>检查 / 校验 / 回滚"]
    end

    subgraph data["本地数据"]
        db[("relay.db<br/>SQLite WAL")]
        blobs[("files/blobs<br/>")]
        backups[("backups<br/>一致性快照")]
        secret[("secret.key<br/>加密根")]
    end

    subgraph upstream["上游"]
        api["DeepSeek API<br/>OpenAI 兼容"]
        third["第三方 API<br/>OpenAI / Anthropic"]
        dsh["DSH 账号"]
        ds["chat.deepseek.com<br/>网页版"]
    end

    android -->|"HTTPS / SSE"| proxy
    web -->|"HTTPS / SSE"| proxy
    browser -->|"HTTPS"| proxy
    proxy --> http
    http --> auth
    http --> client
    http --> ui
    client --> relay
    client --> sync
    client --> dsweb
    relay --> api
    relay --> third
    relay --> dsh
    dsweb --> ds
    dsweb --> dsproto
    dsproto --> ds
    sync --> db
    sync --> blobs
    dsweb --> db
    dsweb --> blobs
    relay --> db
    ui --> db
    db --> backups
    blobs --> backups
    secret --> db
    updater -.-> ui
```

### 一次聊天请求

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户端
    participant R as 中继
    participant D as 本地数据
    participant U as 上游

    C->>R: POST /api/v1/proxy/v1/chat/completions (SSE)
    R->>R: 鉴权、限流、解析来源
    R->>D: 读取会话上下文 / 账号配置
    alt API / DSH / 第三方
        R->>U: OpenAI 或 Anthropic 请求
        U-->>R: 流式 delta
    else DS 网页账号
        R->>U: PoW + /api/v0/chat/completion
        U-->>R: fragments / search / usage
    end
    R-->>C: SSE delta / thinking / search
    R->>D: 落库会话、版本与用量
    R-->>C: done + 同步事件
```

### 分层职责

| 层 | 主要模块 | 职责 |
| --- | --- | --- |
| 接入层 | `http.mjs`、`auth.mjs` | 路由、JSON、鉴权、能力白名单、限流、审计 |
| 客户端接口 | `client-api.mjs` | Client API v3：来源、会话、聊天、附件、任务、事件 |
| 转发层 | `proxy.mjs` | 上游编排、SSRF 校验、熔断重试、SSE 续推、用量统计 |
| DS 网页层 | `dsweb*.mjs` | 账号登录、PoW、聊天、搜索、重新生成、历史与附件同步 |
| 同步与搜索 | `sync`、`search.mjs` | 多端增量流水、版本冲突、全文索引 |
| WebUI | `webui.mjs`、`public/` | 会话、存储、备份、上游、设置、审计 |
| 数据层 | `store.mjs`、`files.mjs` | SQLite WAL、迁移、附件寻址、HMAC 票据 |
| 更新层 | `update.mjs`、`self-update.mjs` | Release 检查、摘要校验、外部 supervisor、回滚 |

## 主要能力

| 能力 | 说明 |
| --- | --- |
| 全接口转发 | OpenAI / Anthropic 兼容协议；多上游按顺序调用，失败或限额自动切换，SSE 逐块透传 |
| DS 网页聊天 | 无 API Key 时走官方网页协议；复用官网 WASM 完成 PoW；支持图片、文档、联网搜索与引用来源 |
| 多端会话同步 | SSE 推送 + 增量流水 + 冲突版本 + 回收站；会话正文 gzip 存储 |
| 官方记录归档 | 远端列表差异标记；增量、全量、定时、异步拉取；附件下载归档；失败附件下一轮定时拉取重试 |
| 重新生成与版本 | 服务器 API / 服务器 DS 支持重新生成；保留历史版本，可切换当前回答 |
| 附件 | 内容寻址去重、原子落盘、缩略图、HMAC 短期票据、删除进回收站 |
| 搜索 | 正文、思考、联网来源、附件名全文检索，多词 AND |
| 导入导出 | 导入官方 `deepseek_data-*.zip`；导出官方格式或 NDJSON 流式批量包 |
| 备份 | 每日 `VACUUM INTO` 快照；WebUI 可下载、校验、恢复 |
| WebUI | 单文件内联、无外部 CDN；会话、存储、备份、上游、设置、审计 |
| 更新 | GitHub Release 检查；自动更新可选且默认关闭；SHA256 校验与失败回滚 |

## 快速开始

### 环境

- Node.js **22.13+**（使用内置 `node:sqlite`）
- 可选：`argon2`（口令哈希；未安装时回退到内置 scrypt）
- Windows 可运行包已自带 Node，无需另装

### 从源码启动

```bash
npm install
RELAY_PORT=8443 RELAY_HOST=127.0.0.1 node src/server.mjs
```

首次启动会自动创建管理员，并在控制台打印初始密码。随后打开 `http://127.0.0.1:8443/`。

### 使用发布包

1. 从 [Releases](https://github.com/xdtbp/deeplink-relay-server/releases) 下载 `deeplink-relay-server-2.21.2-run.zip`。
2. 解压后双击 `启动-无窗口.vbs`（Windows 后台启动），或执行 `start-windows.bat`（前台）。
3. 浏览器打开 `http://127.0.0.1:8443/`，用控制台打印的管理员密码登录。
4. 在「上游接口」添加官方 API、DSH 账号、DS 网页账号或第三方网关。
5. 在「显示身份」和「服务调度」中配置客户端看到的身份与上游顺序。

### Docker

```bash
docker build -t deeplink-relay-server -f deploy/Dockerfile .
docker compose -f deploy/docker-compose.yml up -d
```

## 客户端接入

能力探测：`GET /api/v1/relay/info` 返回版本、开关与能力矩阵。

鉴权：

- **设备令牌（推荐）**：WebUI 创建 `shr_...`，请求头携带 `x-relay-token`
- **账密登录**：`POST /web/login` 换取会话令牌

Client API v3 的来源模型：

| source | 含义 |
| --- | --- |
| `local` | 中继本地归档 / 客户端推送的本地会话 |
| `relay` | 中继 API 账号 |
| `ds:<id>` | 指定的 DeepSeek 网页版账号 |

核心端点：

| 用途 | 端点 |
| --- | --- |
| 聊天 | `/api/v1/proxy/v1/chat/completions`、`/api/v1/proxy/anthropic/v1/messages` |
| 客户端聊天 | `POST /api/v1/client/chat`（SSE） |
| 会话 | `/api/v1/client/sessions/:source`、`/sessions/:source/:id` |
| 重新生成 | `POST /api/v1/client/sessions/:source/:id/regenerate` |
| 版本切换 | `POST /api/v1/client/sessions/:source/:id/actions` |
| 同步 | `/api/v1/sync/changes`、`/api/v1/sync/stream` |
| 附件 | `/api/v1/files/originals`、`/api/v1/files/tickets` |
| 搜索 | `/api/v1/search?q=&scope=` |
| 官方记录 | `/api/v1/dsweb/*` |

完整契约见 [`docs/API.md`](docs/API.md)，速查见 [`docs/API-INDEX.md`](docs/API-INDEX.md)。

## 数据目录

```text
data/
├─ relay.db          主库（SQLite WAL）
├─ secret.key        令牌与上游密钥的加密根
├─ files/blobs/      附件原件（sha256 分桶、内容寻址）
├─ backups/          自动与手动备份
├─ logs/             运行日志
└─ updates/          自动更新状态与日志
```

`relay.db`、`data/files/blobs/` 与 `data/secret.key` 必须一起备份；缺少 `secret.key` 时已加密的账号令牌无法恢复。

## 公网部署与安全

1. **TLS 终止**：Caddy / Nginx 对外提供 HTTPS，回源 `127.0.0.1:8443`；SSE 需要关闭代理缓冲（Caddy `flush_interval -1`，Nginx `proxy_buffering off`）。
2. **最小暴露**：`RELAY_HOST` 保持 `127.0.0.1`，只由反代对外。
3. **强口令**：管理员密码至少 8 位；`data/secret.key` 泄露等同于全部令牌与上游 Key 泄露。
4. **令牌收敛**：设备令牌按需裁剪能力；不用的令牌及时撤销。
5. **出站校验**：上游与头像请求接入 SSRF 防护；测试环境才可放开 `RELAY_ALLOW_PRIVATE_UPSTREAM`。
6. **限流与审计**：默认开启 API 预算；WebUI 审计覆盖登录、令牌、上游与设置变更。
7. **官方账号风险**：DS 网页账号属于非公开用法，令牌加密落库且不回显，但请自行评估频率、风控与账号风险。
8. **备份异地化**：建议把 `data/backups/` 再同步到另一块磁盘或对象存储。

## 更新与发布

- 当前版本：**2.21.2**。
- 发布物：`deeplink-relay-server-2.21.2-run.zip`（Windows 开箱运行，自带 Node）与 `deeplink-relay-server-2.21.2-src.zip`（干净源码）。
- 下载：<https://github.com/xdtbp/deeplink-relay-server/releases>（私有仓库使用对应的 private Releases）。
- 手动检查：WebUI「设置 → 版本更新」。
- 自动更新：设置 `RELAY_UPDATE_AUTO=1` 后启用；**默认关闭**（`0`）。
- 自动更新只应用 `*-src.zip`，不覆盖 `data/`、`node_modules/`、`node/`；依赖或 Node 要求变化时拒绝自动更新。
- 失败时 `scripts/update-supervisor.mjs` 会恢复程序快照与更新前数据库，并拉起旧版本。
- 发布包要求 SHA256；没有摘要默认拒绝。

## 测试

```bash
npm run smoke
npm run test:search
npm run test:export
npm run test:export-deepseek
npm run test:dsweb
npm run test:failover
npm run test:voice
npm run test:dsweb-proxy
npm run test:update
npm run test:migration
```

发布前还会运行 `verify-release.ps1`：隔离数据目录启动、登录、WebUI、包审计、语法检查、压缩包中文名与运行时硬链接等 52 项检查。

## 目录结构

```text
├─ src/            服务端源码
├─ public/         WebUI 静态资源
├─ docs/           API 契约与设计文档
├─ test/           单元与端到端测试（官方接口走本地 mock）
├─ scripts/        备份恢复、证书、更新 supervisor、开机自启
├─ deploy/         systemd / Caddy / Nginx / Docker 示例
└─ data/           运行数据（自动生成）
```

## 配套项目

| 项目 | 说明 |
| --- | --- |
| [deeplink](https://github.com/xdtbp/deeplink) | Android 客户端 |
| [deeplink-web](https://github.com/xdtbp/deeplink-web) | Web 客户端 |
| **deeplink-relay-server** | 中继服务器 |

## 致谢

- [auth-demo](https://github.com/ChronoKnight-ZZH/auth-demo) — 文件归档与票据设计参考
- [dsh-ee](https://github.com/hikariming/dsh-ee) — DSH 账号托管思路参考
- [deepseek-exporter](https://github.com/agoramachina/deepseek-exporter) — 官方导出格式参考

## 许可与声明

客户端前端基于 DeepSeek 官方 `chat-demo`（MIT）修改；本中继为独立实现，仅做转发、同步与本地归档，与 DeepSeek 官方无关。DS 网页账号登录与转发属于非公开用法，请自行评估并承担相关风险。