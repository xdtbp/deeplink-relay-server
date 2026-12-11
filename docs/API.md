# 中继服务器 API v1（统一接口标准）

> 适用范围：Web 客户端（`D:/zh/ds_web`）、Android 客户端（`2026-11-17-12-51-13`，内含同一套 Web 前端）以及后续任何第三方客户端。
>
> 原则：**旧字段只增不改**。v1 客户端已经在用的路径、字段、状态码全部保留；新能力只追加。
>
> 快速查接口请先看 **[API-INDEX.md](./API-INDEX.md)**（86 个接口的用途速查表），本文档是逐项详细说明。

## 1. 通用约定

| 项 | 约定 |
| --- | --- |
| Base URL | `https://<host>:8443`（HTTP 亦可，公网强烈建议 TLS） |
| 业务接口 | `/api/v1/*` |
| WebUI | `/`、`/web/*`（Cookie 会话） |
| 编码 | JSON UTF-8；`Content-Type: application/json` |
| 时间 | 毫秒时间戳（number） |
| ID | 不透明字符串，客户端不要解析 |
| 分页 | `limit` + 游标/偏移；响应带 `hasMore` 或 `cursor` |
| 版本 | 路径版本 `/api/v1`；`GET /api/v1/relay/info` 返回能力声明 |

### 1.1 认证

同一个账号体系，三条入口：

| 入口 | 用法 | 说明 |
| --- | --- | --- |
| 推荐 | `x-relay-token: shr_...` | 客户端首选；`Authorization` 留给上游 Key |
| 兼容 | `Authorization: Bearer shr_...` | 仅当值不是 `sk-` 开头时当作中继令牌 |
| WebUI | Cookie `dshr` | `HttpOnly; SameSite=Strict; Secure(HTTPS)` |

WebUI 的写操作（POST/PUT/PATCH/DELETE）会校验 `Origin` 必须同源，防 CSRF；客户端用令牌不受影响。

Android 客户端是 WebView，Origin 固定为 `https://appassets.androidplatform.net`。服务端默认放行这个来源（`RELAY_ALLOW_WEBVIEW_ORIGIN=1`），但仍然要求 `x-relay-token`；没有 Android 客户端时可设为 `0` 收紧。

### 1.2 请求头

| 头 | 作用 |
| --- | --- |
| `x-relay-token` | 中继令牌 |
| `x-relay-device` | 设备名，仅用于日志/审计，可省略 |
| `x-relay-upstream` | 选择上游配置（id 或 name）；缺省用默认上游 |
| `x-relay-dsh` | 选择 DSH 账号（id 或 `default`），由中继注入账号令牌 |
| `x-relay-session-id` | 对话会话 id（8–64 位）。**也可用 `?session_id=` 查询参数代替**，后者不触发浏览器预检，是 WebView 首选 |
| `x-relay-stream-id` | SSE 断点续推的流 id（8–64 位）；带 `Last-Event-ID` 重连时不再打上游 |
| `Last-Event-ID` | 续推游标，来自 SSE 帧的 `id:` 字段 |
| `x-file-name` / `x-file-mime` | 上传附件原件时的名称与 MIME，中继会嗅探后覆盖声明值 |
| `x-request-id` | 可选；合法时原样回显，否则服务端生成 |
| `Accept: text/event-stream` | 流式对话；中继按 SSE 透传并关闭缓冲 |

### 1.2.1 CORS 预检白名单（重要）

浏览器/WebView 跨域请求带自定义头时会先发 `OPTIONS`。服务端 `Access-Control-Allow-Headers` 完整列表：

```
authorization, content-type, accept, anthropic-beta, x-api-key, x-dsh-auth-token,
x-relay-token, x-relay-device, x-relay-upstream, x-relay-dsh,
x-relay-session-id, x-relay-stream-id, last-event-id, x-file-name, x-file-mime,
x-request-id, idempotency-key
```

**不在表里的头会让请求在预检阶段就被浏览器拦掉**——表现是客户端 `Failed to fetch`，服务端日志完全看不到请求。
历史故障：`x-relay-session-id` 曾不在白名单，导致"同步正常、聊天全废"；客户端 v0.8.32 改走 `?session_id=` 规避，
服务端随后也把这个头补进了白名单，两种写法现在都能用。

`Access-Control-Allow-Credentials` 只对配置里显式列出的来源开启；Android WebView 来源只放行令牌请求。
预检缓存 `Access-Control-Max-Age: 86400`，改白名单后如仍异常请清一次缓存。

### 1.3 错误结构

```json
{
  "error": "用户名或密码错误",
  "code": "invalid_credentials",
  "details": null
}
```

`error` 是给人看的字符串（旧客户端直接展示），`code` 给程序判断。

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `invalid_request` / `invalid_json` / `invalid_upstream` | 参数问题 |
| 401 | `unauthorized` / `invalid_credentials` | 未登录 / 账号密码错误 |
| 403 | `forbidden` / `csrf_blocked` / `path_not_allowed` / `origin_blocked` | 权限 / 来源 / 路径被拒 |
| 404 | `not_found` | 资源不存在 |
| 409 | `conflict` | 同步版本冲突，响应带 `current` |
| 413 | `payload_too_large` | 请求体/单会话超限 |
| 429 | `rate_limited` | 触发限速，响应带 `Retry-After` |
| 502 | `upstream_error` / `dsh_error` | 上游或平台失败 |

---

## 2. 公开接口

### `GET /healthz`

```json
{ "ok": true, "version": "2.0.0", "uptime": 123 }
```

### `GET /readyz`

检查数据库完整性；正常 `200 {ok:true}`，异常 `503`。

### `GET /api/v1/relay/info`

客户端连接测试 / 能力发现，无需认证。

```json
{
  "name": "中继服务器",
  "version": "2.0.0",
  "authRequired": true,
  "serverTime": 1795677088922,
  "capabilities": {
    "proxy": true, "sync": true, "dsh": true,
    "upstreams": true, "backups": true, "webui": true, "streaming": true,
    "streamResume": true, "files": true,
    "chatMirror": true,
    "enabled": { "chat": true, "speech": true, "files": true, "search": true, "tools": true, "sync": true }
  },
  "limits": {
    "batch": 200,
    "changesPage": 500,
    "maxSyncBody": 33554432,
    "maxProxyBody": 268435456
  }
}
```

### `GET /api/v1/relay/diagnose`（需认证）

一次性回答「为什么客户端用不了接口」。返回检查项、凭据现状、能力开关和推荐端点。

```json
{
  "ok": false,
  "checks": [
    { "ok": true,  "code": "credential_ok", "message": "1 个带 Key 的上游、1 个可用 DSH 账号", "hint": "" },
    { "ok": false, "code": "capability_speech", "message": "语音服务（ASR / TTS）已被服务端禁用", "hint": "到「设置 → 能力开关」开启后客户端才能用" }
  ],
  "upstreams": [{ "name": "deepseek", "hasKey": true, "isDefault": true, "enabled": true }],
  "dsh": [{ "name": "皓", "status": "ok", "isDefault": true }],
  "enabledCapabilities": ["chat", "files", "search", "tools", "sync"],
  "recentFailureRate": 0.02,
  "endpoints": {
    "proxy": "/api/v1/proxy/{path}",
    "proxyDirect": "也支持直接请求 /v1/... 或 /anthropic/... （自动补前缀）",
    "sync": "/api/v1/sync/{state|changes|batch}",
    "authHeader": "x-relay-token: shr_... 或 Authorization: Bearer shr_..."
  },
  "listen": { "host": "0.0.0.0", "port": 8443 },
  "hint": "0.0.0.0 只是监听全部网卡，客户端请填手机能访问到的 127.0.0.1 或局域网 IP"
}
```

常见 `code`：`no_upstream`（没有任何上游/DSH）、`no_credential`（上游没 Key 且无 DSH）、
`capability_<key>`（某类接口被禁用）、`high_failure_rate`（最近 100 次失败超三成）。

### `GET /api/v1/system/update`（需认证）

检查是否有新版本。默认走 6 小时缓存；`?force=1` 强制刷新（仅管理员）。只读元数据，不下载、不替换文件。

自动更新相关字段：`auto`（是否开启自动更新）、`assetSuffix`（优先资产后缀，默认 `-src.zip`）、`window`（允许更新的时间窗）；`POST /api/v1/system/update/apply` 的 `GET` 返回持久化的更新状态（`data/updates/state.json`）。

```json
{
  "ok": true,
  "current": "2.7.0",
  "latest": "2.7.1",
  "hasUpdate": true,
  "releaseName": "v2.7.1",
  "releaseUrl": "https://github.com/xdtbp/deeplink-relay-server/releases/tag/v2.7.1",
  "publishedAt": 1796000000000,
  "notes": "## 修复\n- ...",
  "repo": "xdtbp/deeplink-relay-server",
  "source": "github",
  "tokenConfigured": false,
  "checkedAt": 1796000000000,
  "cached": false
}
```

检查失败时仍返回 200，但 `ok: false` 并给出 `error` / `hint`（例如私有仓库 404、限流 403、超时）：

```json
{
  "ok": false,
  "current": "2.7.0",
  "error": "找不到发布页（HTTP 404）",
  "hint": "仓库可能仍是私有的；私有仓库需要配置 RELAY_UPDATE_TOKEN（只读令牌）。",
  "checkedAt": 1796000000000
}
```

`hasUpdate` 只有在远端版本**严格高于**本地时才为 `true`；同版本、降级、预发布低于正式版都不会提示。

---

## 3. 认证与令牌

### `POST /api/v1/auth/login`

```json
{ "username": "admin", "password": "******", "device": "android" }
```

`200`：

```json
{
  "token": "shr_...",
  "expiresAt": 1803453089069,
  "user": { "id": "u_...", "username": "admin", "isAdmin": true }
}
```

失败：`401 invalid_credentials`；同一 IP 连续失败 10 次、或同一用户名连续失败 5 次后，10 分钟内返回 `429`。

### `GET /api/v1/auth/me`

```json
{
  "user": { "id": "u_...", "username": "admin", "isAdmin": true },
  "token": { "id": "t_...", "prefix": "shr_abcd1234", "device": "android", "expiresAt": 1803453089069, "via": "header" }
}
```

### `POST /api/v1/auth/logout`

吊销当前令牌；`200 {ok:true}`。

### `GET /api/v1/auth/tokens`

```json
{ "tokens": [ { "id": "t_...", "prefix": "shr_...", "device": "android", "created_at": 0, "expires_at": 0, "last_seen": 0, "revoked_at": 0 } ] }
```

### `DELETE /api/v1/auth/tokens/:id`

默认吊销（保留记录，列表里显示「已吊销」）：

```json
{ "ok": true, "purged": false }
```

`?purge=1` 彻底删除（只能删已吊销/已过期的记录）。

> **WebUI 会话令牌不可吊销**：登录 WebUI 产生的令牌 `device=webui`，删除时返回 `400 webui_token_protected`。它是管理员自己的登录凭证，删掉会把自己锁在门外；需要强制下线请修改密码（会吊销该账号全部令牌）。

带 `?purge=1` 时从数据库彻底删除，只允许已吊销或已过期的令牌：

```json
{ "ok": true, "purged": true }
```

对仍在使用的令牌直接 `purge=1` 返回 `400 not_purgeable`。

### `POST /api/v1/auth/tokens/purge`

一键删除自己所有已吊销 / 已过期的令牌：

```json
{ "ok": true, "count": 3 }
```

---

## 3.5 令牌管理

令牌可选三件事：**名称**、**有效期**、**能力白名单**。管理接口在 `/web/tokens`（Cookie 会话 + 管理员）。

### `POST /web/tokens`

```json
{
  "name": "我的手机",
  "capabilities": ["chat", "files"],
  "days": 30
}
```

有效期三选一：

| 写法 | 含义 |
| --- | --- |
| `"days": 30` | 相对天数（默认 90） |
| `"expiresAt": 1795850000000` | 绝对毫秒时间戳 |
| `"neverExpires": true` | 永不过期（`expiresAt` 存 0） |

`capabilities` 为空数组 = 不限制，跟随账号的能力开关；非空时与账号开关**取交集**，
不在白名单里的接口返回 `403 capability_disabled`，消息会指明是哪类能力。

响应里的 `token` 只出现一次：

```json
{ "ok": true, "token": "shr_...", "id": "t_...", "name": "我的手机", "expiresAt": 1795850000000, "capabilities": ["chat"] }
```

### `PATCH /web/tokens/:id`

临时禁用 / 恢复，**不删除令牌**，客户端凭据保持不变：

```json
{ "disabled": true }
```

被禁用的令牌访问任何接口都返回 `403 token_disabled`（不是 401，便于客户端区分"封禁"和"失效"）。

### `DELETE /web/tokens/:id`

吊销（`revoked_at` 置位）。加 `?purge=1` 从列表彻底删除，仅允许已吊销或已过期的令牌。

### 列表字段

`GET /api/v1/auth/tokens` 返回 `{ id, prefix, name, capabilities, createdAt, expiresAt, lastSeen, revokedAt, disabledAt, neverExpires }`。
`expiresAt=0` 表示永不过期。

---

## 4. 多端会话同步

服务端把会话 payload 当作**不透明 JSON**，不解析聊天内容。每个会话独立 `rev`，写入必须带 `baseRev`。

### `GET /api/v1/sync/state`

```json
{
  "sessions": 12,
  "bytes": 3456789,
  "deleted": 2,
  "cursor": 88,
  "serverTime": 1795677088922,
  "version": "2.0.0",
  "limits": { "batch": 200, "changesPage": 500 }
}
```

### `GET /api/v1/sync/changes?since=<seq>&limit=<n>`

```json
{
  "cursor": 88,
  "hasMore": false,
  "changes": [
    { "seq": 87, "id": "s_1", "rev": 3, "updatedAt": 1795677088000, "deleted": false }
  ]
}
```

- `since` 是上次拿到的 `cursor`，从 `since+1` 开始。
- 单页最多 `changesPage` 条；未取完时 `cursor` 停在最后一条的 `seq`，下一次从那里继续，不会跳过。
- 服务端会自动记录当前令牌的进度，用于安全清理过期流水。

### `POST /api/v1/sync/ack`

```json
{ "cursor": 88 }
```

客户端显式确认进度。可省略（`changes` 会隐式记录），多设备长期离线时建议显式调用。

### `GET /api/v1/sync/sessions?limit=200&offset=0`

只返回元数据，不含 payload：

```json
{
  "sessions": [
    { "id": "s_1", "rev": 3, "updatedAt": 1795677088000, "deleted": false, "size": 12345 }
  ]
}
```

### `GET /api/v1/sync/sessions/:id`

```json
{
  "id": "s_1",
  "rev": 3,
  "updatedAt": 1795677088000,
  "deleted": false,
  "payload": { "id": "s_1", "title": "会话标题", "messages": [] }
}
```

不存在返回 `404`。

### `PUT /api/v1/sync/sessions/:id`

```json
{
  "baseRev": 2,
  "updatedAt": 1795677088000,
  "deleted": false,
  "payload": { "id": "s_1", "title": "新标题" }
}
```

成功 `200`：

```json
{ "id": "s_1", "rev": 3, "updatedAt": 1795677088000 }
```

版本冲突 `409`：

```json
{
  "error": "conflict",
  "code": "conflict",
  "current": { "id": "s_1", "rev": 3, "updatedAt": 1795677088000, "deleted": false, "payload": {} }
}
```

客户端裁决规则（已在 `relaySync.ts` 实现）：比较 `updatedAt`，新者胜；相等时保留本地并另存冲突副本。

### `DELETE /api/v1/sync/sessions/:id`

```json
{ "baseRev": 3 }
```

写 tombstone（`deleted:true`），返回 `{id, rev}`；冲突同样 `409 + current`，保证「删除不会因旧设备复活」。

### `POST /api/v1/sync/batch`

```json
{
  "items": [
    { "id": "s_1", "baseRev": 2, "updatedAt": 0, "deleted": false, "payload": {} }
  ]
}
```

单批最多 200 条，整批一个事务。响应：

```json
{
  "cursor": 90,
  "results": [
    { "id": "s_1", "ok": true, "rev": 3, "updatedAt": 0 },
    { "id": "s_2", "ok": false, "error": "conflict", "current": { "id": "s_2", "rev": 4, "updatedAt": 0, "payload": {} } }
  ]
}
```

---

### `GET /api/v1/sync/index`（索引同步）

只返回侧边栏需要的摘要，**不含消息正文**，一次给全不分页。客户端拿到列表后按需 `GET /api/v1/sync/sessions/:id` 拉正文。

```json
{
  "total": 1471,
  "cursor": 9921,
  "serverTime": 1795850000000,
  "sessions": [
    { "id": "chat_7f3a", "title": "帮我写个快排", "rev": 3, "updatedAt": 1795840000000, "deleted": false, "size": 12840 }
  ]
}
```

`updatedAt` 是**内容时间**（会话最后一条消息的时间），不是服务端写入时间——
否则导入的历史会话会全部显示成「今天」。1471 条约 200KB。

### `GET /api/v1/search`（服务端搜索）

标题 + 正文搜索，**返回全部命中，不分页、不截断**。`payload` 可能是 gzip，服务端解压后匹配。

正文范围（不只是消息正文）：

- 用户/助手正文 `message.content`、`message.thinking`
- 思考块 `blocks[].thinking`
- 联网搜索的查询词、来源标题、摘要（`blocks[].query` / `results[]` / `citations[]`）
- 工具调用参数与结果块里的文字、附件文件名

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `q` | 必填 | 查询词；按空白切分，**每个词都必须出现**（AND），单个词最长 100 字符，最多 8 个词 |
| `scope` | `all` | `title` 只搜标题；`all` 标题+正文 |

```json
{
  "query": "发票 报销",
  "tokens": ["发票", "报销"],
  "total": 3,
  "scanned": 1508,
  "truncated": false,
  "ms": 130,
  "hits": [
    { "id": "chat_demo_1003", "title": "帮我看看发票", "updatedAt": 1795840000000, "matchIn": "body", "snippet": "…发票怎么贴到报销单上…" }
  ]
}
```

- 默认扫描全部会话（上限 `RELAY_SEARCH_MAX_SCAN`，默认 20000 条，防极端库拖死请求）。
- `truncated=true` 只表示「库里的会话数超过单次扫描上限，还有更老的没扫到」，不是命中被截断。
- `matchIn`：`title` 表示所有词都出现在标题里，否则为 `body`。
- 解压后的文本按 `id:rev` 缓存在内存（上限 `RELAY_SEARCH_CACHE_CHARS`，默认 2400 万字符），
  重复搜索不再解压，1500 条会话约 130ms。

### `GET /api/v1/sync/export`（批量导出）

新设备首次迁移用：**一页多条会话的完整 payload + 附件下载票据**，替代「1 次索引 + 每条一次
`/sync/sessions/:id`」的逐条拉取。1474 条会话约 30 页、服务端解码约 0.4 秒。

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `cursor` | 空 | 上一页返回的 `cursor`，原样带回；空表示从头开始 |
| `limit` | `50` | 每页会话数，最大 `200` |
| `maxBytes` | `8388608` | 每页解码后字节上限（64KB–32MB）。至少返回 1 条，所以超大单条不会卡住游标 |
| `withFiles` | `1` | `0` 只导文字，不签票据、不返回 `files` |
| `format` | `json` | `ndjson` 时按行流式输出（gzip），适合边收边写库 |

```json
{
  "version": 1,
  "items": [
    {
      "id": "chat_1003",
      "rev": 7,
      "updatedAt": 1795840000000,
      "title": "帮我看看发票",
      "pinned": false,
      "size": 18342,
      "payload": { "title": "帮我看看发票", "messages": [{ "role": "user", "content": "…" }] },
      "files": [
        {
          "id": "file_8bda54a14c754ab8",
          "name": "receipt.webp",
          "mime": "image/webp",
          "size": 94390,
          "isImage": true,
          "archived": true,
          "expiresAt": 1795841800000,
          "url": "/api/v1/files/content?file_id=file_8bda…&p=…&t=1795841800000&ty=r"
        }
      ],
      "unreadable": false
    }
  ],
  "cursor": "djE6Y2hhdF8xMDAz",
  "hasMore": true,
  "count": 50,
  "bytes": 812345,
  "total": 1474,
  "fileTtlMs": 1800000,
  "ms": 38
}
```

- **游标按会话 `id` 升序**（不可变主键），导出期间有会话被修改也不会漏读/重复，断点续传直接带
  `cursor` 继续。
- `payload` 与 `/sync/sessions/:id` 返回的完全一致（含思考、联网搜索、附件元数据）。
- 附件票据已写进 `messages[].files[].url`，同时汇总到 `files[]`；`ty=r` 表示下载（`Content-Disposition: attachment`）。
  `archived:false` 表示归档里没有原件（旧占位或已删除），客户端不要重试。
- 票据默认 30 分钟有效（`RELAY_FILES_TOKEN_TTL_MS`）；导出很久时才需要重新签。
- `unreadable:true` 表示该条 payload 解码失败，条目仍返回，避免客户端误以为数据完整。
- `format=ndjson`：首行 `{"type":"meta"}`，中间每行 `{"type":"session",...}`，末行 `{"type":"end","cursor":…,"hasMore":…}`；
  响应带 `Content-Encoding: gzip`，客户端可边读边落库，内存占用与库大小无关。

### `POST /api/v1/files/tickets`（批量签票）

一次最多 **500** 个附件 id，避免逐个 `/files/originals/:id/url` 往返。

```json
{ "ids": ["file_a", "file_b"], "type": "download" }
```

```json
{
  "files": [
    { "id": "file_a", "name": "a.png", "mime": "image/png", "size": 1024, "isImage": true,
      "archived": true, "expiresAt": 1795841800000, "url": "/api/v1/files/content?…&ty=r" },
    { "id": "file_b", "archived": false }
  ],
  "ttlMs": 1800000
}
```

`type` 省略或 `inline` 时票据用于内联展示，`download` 用于保存原件。不存在的 id 不会报错，
只返回 `archived:false`。

### `GET /api/v1/files/originals`（附件列表）

`limit` 默认 `100`，最大 `5000`，按上传时间倒序。此前固定返回 100 条，附件多于 100 个时列表不完整。

### 修复会话结构（维护操作）

`POST /web/maintenance { "action": "normalize" }`：扫描当前用户的全部会话，把「回答跑到提问前面」
「同一回答存了两条」这类坏合并数据整理成「提问 → 回答」，只改结构不改文字；同时给缺少字符串 `id` 的消息补齐 id
（客户端遇到无 id 消息会整条会话判为加载失败），并用 `payload.updatedAt` 还原被误改成当前时间的 `updated_at`。
结果：`{ scanned, changed, fixedIds, restoredAt }`。该自愈会在**每次官方记录拉取结束后**对本次涉及的会话自动执行，并在**服务启动 12 秒后**对全部会话兜底执行一次（幂等，不阻塞启动）。

官方客户端只接受「首条为 USER、parent_id 成链、片段非空」的会话，坏结构的会话会让导入整包失败；
导出与 `mergePayloads` 现在都会自动规整，存量数据用这个按钮修一次即可。


维护页的图片重编码，仅管理员可用，依赖外部 ffmpeg（`RELAY_FFMPEG` 或 PATH）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/files/compress/plan?mode=balanced&speed=normal` | 扫描候选与体积预估 |
| `POST` | `/api/v1/files/compress` | 开始压缩，body：`{ "options": { "mode": "balanced" } }` |
| `GET` | `/api/v1/files/compress/:id` | 进度、释放字节、日志 |
| `POST` | `/api/v1/files/compress/:id/cancel` | 请求取消 |
| `GET` | `/api/v1/files/compress/backups` | 附件备份目录列表 |

- 画质预设：`balanced`（最长边 1920 / 质量 80）、`extreme`（1280 / 62）、`custom`（`maxDim` 320–4096、`quality` 30–95、`format` webp|jpeg、`minBytes`）。
- 速度档位 `speed`：`fast`（并发 4、压缩级别 1）、`normal`（并发 2、级别 4）、`eco`（并发 1、级别 6）；并发数不超过 CPU 核数，单个 ffmpeg 的线程数按「核数 ÷ 并发」分配。实测 71MB / 10 张：快速约 0.9s、标准约 1.9s、省资源约 4.4s，释放体积基本相同。
- 只处理 PNG / JPEG / WebP / BMP；GIF 可能带动画，跳过；输出收益不足 2% 时保留原图。
- 压缩前把受影响的 blob 硬链接到 `data/backups/attachments-<时间>/`，并写 `manifest.json`（含原 sha、体积、MIME），不占额外空间。
- 替换顺序：写新 blob → 更新 `app_files` 同 sha 的全部引用 → 无引用后删旧 blob；中途失败最多留下孤儿文件。
- 同一时间只允许一个压缩任务，任务结果保留 30 分钟。

### `GET /api/v1/export/deepseek.zip`（导出官方格式）

把当前用户的全部会话导出成 DeepSeek 官方客户端可导入的 `deepseek_data-YYYY-MM-DD.zip`（format v3）：

```
manifest.json                  { "export_format_version": 3 }
chat_session_index.json        [{ id,title,pinned,message_count,inserted_at,updated_at }]
chat_sessions/{id}.json        { id,title,pinned,current_message_id,inserted_at,updated_at,messages }
chat_sessions/{id}_files/...   附件原件
```

- 消息按线性顺序重新编号（`id` 从 1 递增、`parent_id` 串链，`current_message_id` 指向最后一条）。
- 思考 → `THINK`，正文 → `RESPONSE`，联网搜索 → `TOOL_SEARCH`，打开网页 → `TOOL_OPEN`，提示/风控 → `TIP`/`CONTENT_RISK`。
- 附件写进用户消息的 `FILE` 片段，`export_path` 指向包内原件；归档里没有原件的条目会省略 `export_path`。
- 响应体是流式 zip（`Content-Disposition: attachment`），浏览器登录态可直接下载，不占内存。

### DS 网页账号作为聊天上游（实验性）

连接后，聊天请求默认走 Web 协议（优先于 API 上游）：`/api/v1/proxy/v1/chat/completions` 与
`/api/v1/proxy/anthropic/v1/messages`。带 `x-relay-upstream: <上游 id>` 可强制走 API，带 `x-relay-dsh` 走 DSH：

- 支持：纯文字、思考过程、图片附件（data URL / base64，服务端转存到 Web 文件接口）
- 不支持：语音、文件解析、工具调用、联网搜索开关
- 实现：创建临时 Web 会话 → PoW（DeepSeekHashV1 WASM）→ SSE → 翻译回 OpenAI/Anthropic 协议，结束后删除临时会话
- 属于逆向通道，官方改动可能让它失效；有 API Key 时应优先走 API 上游

### DeepSeek 网页账号（多账号 / 特殊上游）

每个 DS 网页账号会同步成一个 `kind=dsweb` 的**特殊上游**，出现在「已配置的上游」列表里，
默认优先级 50，可改名、启停、上移下移。它只承载聊天，且**聊天 + 文件解析 + 网页搜索必须一起用**：
对 `dsweb` 上游调用非聊天路径会返回 `400 dsweb_chat_only`，不会把文件解析或搜索拆到别的上游。

聊天时按上游优先级依次尝试；命中限额 / 令牌失效 / 网关错误会自动换下一个账号，
全部不可用才返回 `429 dsweb_limited`（或 `502 dsweb_failed`）。网页版额度**每天凌晨 1 点重置**，
命中限额后该账号会一直标记到下一个 01:00；重新登录或 `PUT /accounts/:id { "clearLimit": true }` 可提前解除。

DS 上游可以在「已配置的上游」里**停用**：停用后只保留官方聊天记录的同步能力，不再参与聊天转发；
非聊天接口不会落到它身上（默认上游是 DS 时会自动改用下一个 API 上游）。

文件解析与网页搜索：随聊天一起走 Web 协议——请求里带 `search_enabled` / `web_search` /
`tools[].type` 含 `search` 时开启联网；图片与文档以 base64 上传后通过 `ref_file_ids` 引用。
语音不在这个通道里（见「语音（实验性）」）。

一个中继账号可以连多个 DS 网页账号：账号统一在「上游接口 → 登录 DS 账号」里管理，
「数据同步 → 官方聊天记录」只负责选择账号并同步。每个账号有独立的定时拉取配置。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/dsweb/accounts` | 账号列表（不含令牌）+ 异步队列 |
| `POST` | `/api/v1/dsweb/accounts` | 新增账号，body：`{ token, label?, account?, isDefault? }` |
| `PUT` | `/api/v1/dsweb/accounts/:id` | 改备注 / 设为默认 |
| `DELETE` | `/api/v1/dsweb/accounts/:id` | 删除账号（已同步数据不受影响） |
| `GET` / `PUT` | `/api/v1/dsweb/accounts/:id/schedule` | 该账号的定时拉取 |

新增账号前会先请求一次官方会话列表做校验，失败返回 400。同一个 `userToken` 重复添加时
更新已有账号，不会出现两条重复记录。

```json
{
  "accounts": [
    { "id": "dsa_1a2b3c4d5e6f7788", "label": "工作号", "account": "demo@example.com",
      "isDefault": true, "lastSyncAt": 1795840000000,
      "schedule": { "enabled": true, "intervalSec": 300, "mode": "incremental", "lastRun": 1795839000000 },
      "activeJob": "" }
  ],
  "queue": [{ "id": "q1", "account": "dsa_…", "scope": "syncable", "position": 1 }],
  "async": { "enabled": false, "intervalSec": 5 }
}
```

`GET /api/v1/dsweb/status[?account=<id>]` 返回当前账号的 `connected/account/lastSyncAt/activeJob/schedule`，
外加 `accounts`、`queue`、`async`。不传 `account` 用默认账号。

### `GET /api/v1/dsweb/sessions?cursor=&account=`

代理官方会话列表（只读），`sessions[]` 字段：`id/title/pinned/createdAt/updatedAt/cursor`，`hasMore` 表示还有下一页；把 `cursor` 原样带回即可翻页。

### `GET /api/v1/dsweb/library?account=&refresh=1`（完整列表 + 差异标记）

先翻完官方全部分页，再和本地会话比对。同一账号 60 秒内复用缓存，`?refresh=1` 强制刷新。

```json
{
  "items": [
    { "id": "<官方会话 id>", "title": "推优考察意见", "pinned": false,
      "createdAt": 1791500000000, "updatedAt": 1791500500000,
      "localId": "", "localUpdatedAt": 0, "matchedBy": "",
      "syncable": true, "reason": "new" }
  ],
  "total": 1474,
  "syncable": 12,
  "fetchedAt": 1796200000000
}
```

- `reason=new`：本地没有这个对话（先按 id 匹配；id 不存在时，若标题在本地**唯一**匹配，则视为同一会话，`matchedBy=title`）。
- `reason=newer`：官方 `updatedAt` 比本地新。
- `reason=same`：本地已是最新。
- `syncable` 等价于 `reason !== 'same'`，前端据此打「本地没有」「有更新」标记。

### `GET /api/v1/dsweb/schedule` / `PUT /api/v1/dsweb/schedule`（兼容旧版）

作用于默认账号（可带 `?account=`）。新代码建议直接用 `/accounts/:id/schedule`。字段：

```json
{ "enabled": true, "intervalSec": 300, "mode": "incremental" }
```

- 服务端每 10 秒扫描一次，按每个账号自己的间隔触发；同一用户同一时间只跑一个任务。
- `mode=incremental`：只拉 `library` 里标记为可同步的会话；`mode=full`：每次全量拉取。
- `intervalSec` 最小 30、最大 86400；`lastRun` 返回上次自动触发时间。

### `GET /api/v1/dsweb/async` / `PUT /api/v1/dsweb/async`（异步拉取，全局）

```json
{ "enabled": true, "intervalSec": 120 }
```

- 只影响账号的**第一次拉取**（`lastSyncAt = 0`）：按 `intervalSec` 秒逐条排队，并发固定为 1；默认 120 秒。
- 已有任务在跑时，新的拉取请求返回 `202 { queued: true, position }` 进入队列，而不是 409。
- 之后的增量同步仍按 `dswebIntervalMs` 正常节奏执行，不受此项影响。

### `POST /api/v1/dsweb/pull`（拉取）

```json
{ "account": "dsa_…", "syncable": true, "mode": "merge" }
```

也支持全量或指定会话：

```json
{ "all": true, "mode": "merge" }
{ "ids": ["<官方会话 id>"], "mode": "new" }
{ "all": true, "withFiles": false }
```

- `account` 省略时用默认账号。
- `syncable=true`：服务端先刷新完整列表，只拉「本地没有 / 有更新」的会话；标题匹配的会合并到本地同标题会话，不重复建。
- `mode=merge`（默认）：本地已有同 id 会话时，按 `createdAt` 从旧到新合并消息，同角色同时刻同文本视为同一条（本地优先，保留已归档附件 id）。
- `mode=new`：本地已有的会话直接跳过。
- `withFiles=false`：只拉文字，不下载附件。
- 同一用户同时只能有一个任务，返回 `202 { job }`；异步模式返回 `{ queued, position }`。

**附件原件**：`history_messages` 只给元数据，拉取时服务端会按 `signed_path` 去官方文件服务
（`https://files.deepseek.com/api`，图片用 `ty=p`、其它文件用 `ty=r`）下载并写入本地归档，
消息里的 `files[].id` 换成 `file_…` 本地 id，`archived: true`，`remoteId` 保留官方 id。
已下载过的官方 id 记录在 `app_files.remote_id`，重复拉取直接复用、不会重复下载。
下载失败时按 429/5xx/网络错误退避重试（最多 3 次），`400/401/403/404` 才换另一种 `ty`。
所以从官方账号拉下来的会话也能被 `/api/v1/sync/export`、`/api/v1/export/deepseek.zip` 正常导出附件。

### `GET /api/v1/dsweb/attachments`（附件归档情况）

```json
{ "scannedAt": 1797…, "sessions": 1740, "total": 926, "archived": 67, "missing": 859,
  "pendingSessions": 833, "connected": true, "activeJob": "",
  "top": [{ "id": "<会话 id>", "title": "…", "missing": 4 }] }
```

服务端会解压扫描本地会话正文统计「有官方 id、没有本地归档」的附件；结果缓存 60 秒
（`?refresh=1` 强制重算）。`top` 只给缺失最多的 20 条会话。

### `POST /api/v1/dsweb/backfill`（补齐缺失附件）

```json
{ "account": "dsa_…" }
{ "ids": ["<本地会话 id>"], "account": "dsa_…" }
```

- 只处理「本地已有会话里附件没归档」的部分：重新读取官方会话 → 下载附件 → 写回归档并更新会话，
  **不会新增会话、不会改写正文**；省略 `ids` 时扫描全部缺失会话。
- 同一用户同时只能有一个任务；返回 `202 { job, total, pendingFiles }`，没有缺失时返回
  `200 { job: "", total: 0, nothingTodo: true }`。
- 任务进度用 `GET /api/v1/dsweb/pull/:jobId` 查询，`scope` 为 `files`；
  新增字段 `backfill / backfillFiles / backfillFailed / pendingFiles`。

> 定时/增量拉取也会在每轮结束前顺带补拉一批缺失附件（每用户 30 分钟最多一轮、每轮最多 80 条会话）。
> 官方偶发返回空会话（限流/风控）时该条会被跳过并计入 `skipped`，不会清空本地内容。

### `GET /api/v1/files/attachments`（附件页：全部附件 + 搜索）

```json
{ "total": 303, "limit": 60, "offset": 0, "q": "webp", "kind": "image",
  "files": [{ "id": "file_…", "name": "image.png", "mime": "image/webp", "size": 82414,
    "isImage": true, "createdAt": 1796…, "remoteId": "",
    "sessions": [{ "id": "<会话 id>", "title": "会话标题" }],
    "url": "/api/v1/files/content?file_id=…&p=…&t=…&ty=i" }] }
```

- `q`：同时匹配**文件名**与**所属会话标题**（SQL LIKE，最长 120 字）；
- `kind`：`image` / `file`，省略为全部；
- `limit` 1–200（默认 60），`offset` 分页；`url` 是短期票据直链，可直接用于 `<img>` 或 `<a download>`。
- 旧库没有 `app_file_refs` 索引时，首次请求会扫描会话正文重建一次（之后由写入自动维护）。

### `GET /api/v1/dsweb/pull/:jobId`

```json
{ "status": "running", "phase": "pulling", "account": "dsa_…", "total": 1474, "done": 320,
  "imported": 280, "merged": 30, "skipped": 8, "failed": 2,
  "files": 120, "fileFailed": 0, "backfill": 0, "backfillFiles": 0, "backfillFailed": 0,
  "pendingFiles": 0, "errors": ["…"], "fileErrors": [] }
```

`status` 为 `running` / `done` / `cancelled` / `error`。`POST /api/v1/dsweb/pull/:jobId/cancel` 请求取消
（当前这条处理完就停）。任务结果保留 30 分钟。

### 语音（实验性）

App 有、网页版没有的两个通道，这里只做了**服务端接入**，没有 WebUI 录音界面：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/v1/dsweb/voice/voices?account=` | 官方语音列表（`voice_id` / 名称 / 语言 / 性别），已验证可用 |
| `POST` | `/api/v1/dsweb/voice/asr?account=` | 上传 16k 单声道 16 位 PCM 或 WAV，返回 `{ text, partial, raw }` |

`POST` 请求体是裸音频（`application/octet-stream` / `audio/wav`），最大 10MB；不支持其它采样率/声道（不做重采样）。

```json
{ "text": "你好，这是一段测试语音", "partial": "你好", "experimental": true, "raw": ["…"] }
```

实现与边界：

- 官方地址 `WS /api/v0/asr/ws`，用网页 `userToken` 做 `Authorization` 可以完成 101 握手；
  服务端先下发 `{type:"start",audio_id}`，之后按「config JSON + 16k PCM 小帧」发送，收集 `partial` / `final`。
- 音频编码没有公开文档，当前实现用静音/测试音只能确认链路不报错，**尚未用真实人声验证识别结果**；
  失败时 `raw` 会带上服务端原始消息，便于继续定位。
- 顺带确认：`GET /api/v0/chat/tts/voices` 可用；`WS /api/v0/chat/tts/` 需要 `chat_session_id`
  和 `message_id`，属于「朗读某条回答」，不是通用 TTS，因此没有开放接口。
- 不要拿真实账号反复试协议：官方可能把该 `userToken` 判为无效（需要重新登录网页版）。

### `POST /api/v1/dsweb/login/start`（登录弹窗）

在**服务器所在电脑**上拉起一个独立的 Chrome / Edge 窗口（临时用户目录 + 随机调试端口，仅绑 `127.0.0.1`），
用户正常登录 `chat.deepseek.com`，服务端通过 DevTools Protocol 读取 `localStorage.userToken`，验证后加密落库并自动关闭窗口。

```json
{ "id": "53c6439f4e2b" }
```

- 登录窗口 5 分钟未完成会自动关闭；重复调用会复用同一个等待中的窗口。
- 找不到浏览器 / 无图形界面时返回 400（`browser_not_found` / `no_display`），可退回手动粘贴。
- 也可用 `RELAY_LOGIN_BROWSER` 指定浏览器可执行文件路径。

### `GET /api/v1/dsweb/login/:id`

```json
{ "id": "53c6439f4e2b", "status": "waiting", "error": "", "startedAt": 1796206496855, "finishedAt": 0 }
```

`status`：`waiting` / `done` / `error` / `cancelled`。前端每 1.5 秒轮询一次，`done` 后令牌已落库。

### `POST /api/v1/dsweb/login/:id/cancel`

取消登录并关闭浏览器、删除临时用户目录。

> 官方接口只返回附件的元数据（文件名、大小、是否图片），不提供原件下载。
> 因此官方拉取的附件会标 `archived:false`；要连图片一起迁移，请用官方导出的 zip 或
> `GET /api/v1/export/deepseek.zip`。

---

## 4.1 同步分页

`changesPage` 默认 **2000**（`RELAY_CHANGES_PAGE` 可调），此前是 500。
1471 条会话一次就能拉完，不再需要客户端来回翻页；客户端仍按 `hasMore` 循环，只是往返次数降到 1。

---

## 5. API 全量转发

### `ALL /api/v1/proxy/*`

把 `/api/v1/proxy` 后面的路径原样拼到上游 Base URL：

```
POST /api/v1/proxy/anthropic/v1/messages  ->  {upstream}/anthropic/v1/messages
GET  /api/v1/proxy/models                 ->  {upstream}/models
POST /api/v1/proxy/v1/tools/asr           ->  {upstream}/v1/tools/asr
```

**直连兼容**：客户端如果把中继地址直接当 API 根，请求 `/v1/chat/completions`、
`/anthropic/v1/messages`、`/models` 也能命中，服务端会自动补上 `/api/v1/proxy` 前缀。
判定前缀：`/v1/`、`/v2/`、`/anthropic/`、`/openai/`、`/chat/`、`/user/`、`/models`、`/beta/`。
鉴权与限速规则完全一致（仍需 `x-relay-token`）。这样客户端少配一层路径也不会 404。

默认放行前缀（可用 `RELAY_PROXY_PREFIXES` 调整）：

```
/anthropic/  /chat/  /user/  /models  /v1/  /beta/
```

未命中返回 `403 path_not_allowed`，避免变成任意转发器。

**鉴权优先级（从高到低）：**

1. `x-relay-dsh: <账号id|default>`：中继解密该账号的 DSH 令牌，注入 `x-dsh-auth-token`，并清掉客户端的 `Authorization` / `x-api-key`；
2. 上游配置自带 Key：注入 `Authorization: Bearer <key>` + `x-api-key`；
3. 全局 `RELAY_UPSTREAM_KEY`；
4. 客户端自带 `Authorization` / `x-api-key` / `x-dsh-auth-token`：原样透传；
5. 以上都没有，且上游是 DeepSeek 时：自动使用该用户**默认 DSH 账号**（`RELAY_AUTO_DSH_DEFAULT=0` 可关闭）。

> 如果客户端用 `Authorization: Bearer shr_...` 做中继鉴权，中继会把该头剥掉，绝不会把中继令牌透传给上游。

**流式**：响应 `Content-Type: text/event-stream` 时逐块透传，带 `X-Accel-Buffering: no`，不会被压缩或缓冲。未启用续推时，客户端断开会同步断开上游（避免白烧 token）。

**限制**：上传最大 `RELAY_MAX_PROXY_BODY`（默认 256MB）；小于 `RELAY_RETRY_BODY_MAX`（默认 2MB）的请求体会缓冲，使熔断重试可重放，大文件保持流式；单用户默认 120 次/分钟。

### SSE 断点续推（可选增强）

对话请求带 `x-relay-stream-id`（8–64 位 `[A-Za-z0-9_-]`）即启用可续推模式：

- 服务端在流首部发 `relay_meta`，每个内容帧带 `id: <递增数字>`，流结束发 `relay_end`；
- 生产者独立于浏览器连接运行，浏览器断开不影响上游继续生成；
- 重连：用**同一个** `x-relay-stream-id` 并带 `Last-Event-ID: <最后收到的 id>` 重新 POST。服务端不碰上游，直接从帧缓冲接回 `id > cursor` 的帧；
- 流不存在或已过期返回 `410 stream_expired`。

```http
POST /api/v1/proxy/anthropic/v1/messages
x-relay-token: shr_...
x-relay-stream-id: 7f3a9c2e4b1d8a6f
Content-Type: application/json

{ "model": "deepseek-chat", "messages": [...], "stream": true }

-- 断线后 --
POST /api/v1/proxy/anthropic/v1/messages
x-relay-token: shr_...
x-relay-stream-id: 7f3a9c2e4b1d8a6f
Last-Event-ID: 17
```

缓冲为进程内内存，TTL 默认 30 分钟（`RELAY_STREAM_TTL_MS`），服务重启后进行中的流不可续推。不传 `x-relay-stream-id` 的客户端行为与之前完全一致。

### 上游熔断与重试

每个上游独立熔断器：滑动窗口内可重试失败达阈值（`RELAY_BREAKER_THRESHOLD`，默认 5）即开路，持续 `RELAY_BREAKER_COOLDOWN_MS`（默认 30s）后半开放行单探针。开路期间请求返回 `503 upstream_unavailable`。

重试只覆盖**尚未拿到上游响应头**的阶段，且仅对可重放请求体生效；指数退避 + 抖动，最多 `RELAY_RETRY_MAX_ATTEMPTS` 次。上游 4xx 不计入熔断，避免一个坏请求打开整个上游。

---

## 6. 上游配置（配置 API）

> 管理员可写，普通用户只读。

### `GET /api/v1/upstreams`

```json
{
  "upstreams": [
    { "id": "up_...", "name": "官方", "kind": "deepseek", "baseUrl": "https://api.deepseek.com", "enabled": true, "isDefault": true, "hasKey": true }
  ],
  "env": { "baseUrl": "https://api.deepseek.com", "hasKey": false }
}
```

### `POST /api/v1/upstreams`（管理员）

```json
{ "name": "自建网关", "baseUrl": "https://gateway.example.com", "apiKey": "sk-...", "isDefault": false }
```

- 名称唯一，1-40 位文字/数字/点/横线/空格；
- `baseUrl` 只允许 `http(s)`，不能带账号密码；
- 默认拒绝内网 / 元数据地址（SSRF），确需内网时设置 `RELAY_ALLOW_PRIVATE_UPSTREAM=1`；
- `apiKey` 使用 AES-256-GCM 加密落库，永不回传。

返回 `201 {upstream}`。

### `PATCH /api/v1/upstreams/:id`（管理员）

字段均可选：`name`、`baseUrl`、`kind`、`apiKey`（传空字符串表示清除）、`enabled`、`isDefault`。

### `DELETE /api/v1/upstreams/:id`（管理员）

删除后若还有其它上游，自动把最早的一个设为默认。

### `POST /api/v1/upstreams/:id/test`

```json
{ "apiKey": "可选，不传则用已保存的或全局 Key" }
```

```json
{ "ok": false, "status": 401, "ms": 320, "hint": "{\"error\":...}", "hasKey": true }
```

只请求 `GET {baseUrl}/models`，8 秒超时，不产生生成费用。

---

## 7. DSH 账号托管（配置 DSH 账号）

目标：账号只在服务端授权一次，客户端不再各自保存 DSH 令牌。

### `GET /api/v1/dsh/accounts`

```json
{
  "accounts": [
    {
      "id": "dsh_...",
      "name": "张三",
      "status": "ok",
      "isDefault": true,
      "profile": {
        "name": "张三",
        "avatar": "https://...",
        "email": "a***@example.com",
        "balance": [{ "currency": "CNY", "balance": "12.34" }],
        "bonus": [],
        "checkedAt": 1795677088000
      },
      "hasToken": true,
      "createdAt": 0,
      "updatedAt": 0,
      "lastUsed": 0
    }
  ]
}
```

令牌本身永不出现在任何响应里。

### `POST /api/v1/dsh/accounts`

导入已有令牌（例如从已登录的旧设备复制）：

```json
{ "name": "备用账号", "token": "..." }
```

会先用 `/users/current` 校验，成功才落库；返回 `201 {account}`。

### `PATCH /api/v1/dsh/accounts/:id`

```json
{ "name": "新备注", "isDefault": true }
```

### `DELETE /api/v1/dsh/accounts/:id`

删除账号及其加密令牌，`200 {ok:true}`。

### `POST /api/v1/dsh/accounts/:id/refresh`

重新拉头像/昵称/余额；令牌失效时把 `status` 置为 `error`，转发会被拒绝并提示重新授权。

### `POST /api/v1/dsh/login`

发起浏览器 PKCE 授权：

```json
{ "deviceId": "web-abc" }
```

```json
{
  "loginId": "lg_...",
  "authorizeUrl": "https://platform.deepseek.com/...",
  "redirectUri": "http://127.0.0.1:8443/oauth/callback",
  "expiresIn": 600
}
```

### `GET /api/v1/dsh/login/:loginId`

轮询结果：

```json
{ "status": "pending" }
```

或

```json
{ "status": "ok", "account": { "id": "dsh_...", "name": "张三", "status": "ok" } }
```

或

```json
{ "status": "error", "message": "登录会话已过期，请重新发起授权" }
```

### `POST /api/v1/dsh/login/:loginId/complete`

回调页打不开时的兜底：把浏览器地址栏整条 URL 里的 `code` / `state` 提交上来。

```json
{ "code": "...", "state": "..." }
```

### `POST /api/v1/dsh/login/:loginId/cancel`

取消本次授权会话。

### `GET /oauth/callback?code=&state=`

平台回跳地址，也兼容 `/api/v1/dsh/callback`。成功/失败都会渲染一个自动关闭的页面，并通过 `postMessage` 通知 opener；同时轮询接口也能拿到结果。

> **回调限制**：平台通常只接受回环地址。中继跑在本机时默认 `http://127.0.0.1:<port>/oauth/callback` 可直接用；公网部署请设置 `RELAY_DSH_REDIRECT_URI`（或 `RELAY_PUBLIC_ORIGIN`）并确认平台放行；否则使用「粘贴回调地址」。

### 在转发中使用账号

```http
POST /api/v1/proxy/anthropic/v1/messages
x-relay-token: shr_...
x-relay-dsh: dsh_xxx
Content-Type: application/json
```

---

## 7.5 文件原件归档

> 这是可选增强，与现有 `POST /api/v1/proxy/anthropic/v1/files` 上传链路并存，互不覆盖。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/files/originals` | 请求体即文件字节；头 `x-file-name` / `x-file-mime`；返回 `{file:{id,sha256,size,mime,name,is_image}}` |
| `GET` | `/api/v1/files/originals` | 当前用户的文件列表 |
| `GET` | `/api/v1/files/originals/:id/url?type=inline\|download` | 签发 30 分钟 HMAC 票据，返回 `{url}` |
| `DELETE` | `/api/v1/files/originals/:id` | 软删除元数据 |
| `GET` | `/api/v1/files/content?file_id=&p=&t=&ty=` | **只验票据，不验令牌**，供 `<img>` / 下载使用 |

- 原件按 sha256 内容寻址存于 `<dataDir>/files/blobs/<前2位>/<sha>`，先写 `tmp` 再原子 rename；同内容自动去重。
- MIME 由文件头嗅探，伪装成 `image/svg+xml` 会降级为 `application/octet-stream`；响应带 `nosniff` 与 `CSP: sandbox`。
- 票据绑定 `userId + fileId + 类型 + 过期时间`，篡改或过期返回 `403 file_token_invalid`；跨用户与不存在统一 404。
- `RELAY_FILES_ENABLED=0` 可整体关闭；`RELAY_FILES_MAX_BYTES`（默认 64MB）、`RELAY_FILES_TOKEN_TTL_MS`（默认 30 分钟）可调。
- 元数据与会话引用存 SQLite（`app_files` / `app_file_refs`），备份 `relay.db` 时一并包含；**blob 目录需要单独备份**（与 `data/` 一起打包即可）。

---

## 7.6 用量统计

### `GET /api/v1/usage/series?range=1h|24h|3d|7d|14d|30d`

按服务分桶的用量时序，供 WebUI 概览的条形图与面积图使用。只统计成功调用（2xx/3xx）。

```json
{
  "range": "24h",
  "since": 1795623212856,
  "now": 1795709612856,
  "bucketMs": 3600000,
  "buckets": [{ "at": 1795623212856, "label": "00:13" }],
  "services": [
    {
      "service": "deepseek-flash",
      "models": ["deepseek-flash"],
      "unitKind": "token",
      "requests": [0, 2, 1],
      "tokens": [0, 128, 64],
      "units": [0, 0, 0],
      "totalRequests": 3,
      "totalTokens": 192,
      "totalUnits": 0
    }
  ],
  "totals": { "requests": 5, "tokens": 192, "services": 3 }
}
```

服务归类规则（`src/usage.mjs`）：

| service | 判定 | 第二指标 |
| --- | --- | --- |
| `deepseek-flash` / `deepseek-v4-pro` | 对话模型名归一化 | `tokens`（输入+输出） |
| `asr` | `/v1/tools/asr` | `units` = 音频秒数 |
| `tts` | `/v1/tools/tts` | `units` = 文本字数 |
| `files-api-ocr` | 路径含 `/files` | `units` = 页数 |
| `server-tool-search` / `-fetch` / `-image-search` | `/v1/tools/*` 对应路径 | 仅请求数 |

分桶：1h→3 分钟×20；24h→1 小时×24；3d→3 小时×24；7d/14d→对应间隔×24；30d→1 天×30。
没有调用的服务不会出现在 `services` 里，前端因此自动隐藏对应卡片。

---

## 7.7 会话归档与回收站（WebUI）

### 自动抄写（免手动同步）

对话请求带上会话 id（8–64 位 `[A-Za-z0-9_-]`）后，服务端会把**请求里的消息 + 本次助手回复**自动写成一条会话，客户端不需要再手动 `PUT /sessions/:id`。

**两种传法都支持，服务端优先读头、头为空再读 query**：

```http
POST /api/v1/proxy/anthropic/v1/messages?session_id=chat_7f3a9c2e4b1d
x-relay-token: shr_...
x-relay-session-id: chat_7f3a9c2e4b1d      # 可选，与 query 二选一
x-relay-session-title: 帮我写个快排      # 可选，缺省取首条用户消息
```

WebView 客户端推荐 **query 写法**：自定义请求头会触发 CORS 预检，历史上 `x-relay-session-id` 不在白名单时导致请求根本发不出去（见 1.2.1）。现在头已补进白名单，两种写法都可用。

- 只在对话类接口生效；ASR/TTS/文件/工具类不会触发。
- 写入是服务端权威路径，不校验 `baseRev`，并广播 `changes` 让各设备下次同步拉取。
- 客户端仍然可以继续用手动同步，两条路互不冲突：谁后写谁生效。

#### 附件归档 id：`?files=`

请求体里的图片/文件只有 base64 或 URL，**抄写时无法反推归档 id**，WebUI 就会显示"该附件暂无归档 id"。
客户端把每条 user 消息的归档 id 按顺序放进 query 即可回填：

```http
POST /api/v1/proxy/anthropic/v1/messages?session_id=chat_7f3a9c2e4b1d&files=%7B%220%22%3A%5B%22file_abc%22%5D%7D
```

```jsonc
// files 解码后：消息下标 → 该消息的 storageId 列表（顺序与 content 里的图片/文件顺序一致）
{ "0": ["file_abc"], "4": ["file_def", "file_ghi"] }
```

- 只用于抄写，**不会转发给上游**；字段名与顺序不匹配时按位对齐，多余项忽略，缺失项留空。
- 走 query 而非自定义头：不触发 CORS 预检。

### 回收站

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/web/chats?trash=0\|1&limit=100` | 会话列表（含 `deletedAt`、`retentionDays`） |
| `GET` | `/web/chats/:id` | 会话详情（含完整 payload） |
| `DELETE` | `/web/chats/:id` | 软删除进回收站（保留 payload 可恢复） |
| `DELETE` | `/web/chats/:id?purge=1` | 彻底删除，不可恢复 |
| `POST` | `/web/chats/:id/restore` | 从回收站恢复 |
| `DELETE` | `/web/chats/trash` | 清空回收站 |

软删除会写一条 `deleted=1` 的变更，其他设备下次同步时本地也删除；恢复会写 `deleted=0` 让它重新出现。
超过保留期（`GET/POST /web/retention`，可选 1/7/14/30 天）的回收站内容由维护任务自动清理。

### `POST /web/chats/clear`（危险操作，管理员）

清空本账号**全部会话**（含回收站）、同步流水与附件归档记录，并清理不再被引用的 blob 文件。不可恢复。

```bash
curl -X POST https://relay/web/chats/clear -b cookie.txt \
  -H 'content-type: application/json' \
  -d '{"confirm":"CLEAR ALL"}'
# → {"ok":true,"sessions":1471,"files":643,"changes":1471,"blobs":643}
```

`confirm` 必须精确等于 `CLEAR ALL`，否则返回 `400 confirm_required`。WebUI 里还要求两次 `confirm()` 才能触发。
内容寻址的 blob 是全库共享的，只有**没有任何用户引用**时才会真正删除。操作写入审计日志。

### 设备与同步

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/web/devices` | 按设备名聚合的令牌与最近活跃时间 |
| `DELETE` | `/web/devices/:device` | 撤销该设备所有令牌 |
| `POST` | `/web/sync/full` | 触发全量同步（为每条存活会话补一条 changes） |

### 能力开关

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/web/capabilities` | 当前开关与中文标签 |
| `POST` | `/web/capabilities` | `{"capabilities":{"speech":false}}`，立即生效 |

关闭后，对应请求在打上游之前直接返回 `403 capability_disabled`，并带可读原因。
`GET /api/v1/relay/info` 的 `capabilities.enabled` 会同步暴露给客户端，供其置灰按钮并提示。

### `GET /web/settings` / `POST /web/settings`（设置页）

`get` 返回可配置项及当前值，另附只读的 `runtime` 启动参数。
`post` 批量写入，返回规范化后的值；**非法值被静默忽略并保留旧值**，不会写脏数据。

```json
{
  "settings": [
    { "key": "relayName", "label": "中继名称", "type": "text", "value": "中继服务器" },
    { "key": "trashRetentionDays", "label": "回收站保留期", "type": "select", "options": [1,7,14,30], "value": 7 },
    { "key": "callsRetentionDays", "label": "调用记录保留期", "type": "number", "min": 3, "max": 365, "value": 90 },
    { "key": "syncRetentionDays", "label": "同步流水保留期", "type": "number", "min": 7, "max": 730, "value": 180 }
  ],
  "runtime": { "version": "2.6.2", "host": "0.0.0.0", "port": 8443, "backup": {} }
}
```

> 图片导入已改为**默认开启且不可关闭**，设置里不再有 `importImages` 开关。

```bash
curl -X POST https://relay/web/settings -b cookie.txt -H 'content-type: application/json' \
  -d '{"settings":{"callsRetentionDays":30}}'
```

保留期由维护任务现读现用，**下一个维护周期（≤10 分钟）生效，不用重启**。
兼容旧版写法 `POST {"name":"xxx"}`（等价于写 `relayName`）。

---

## 7.8 导入聊天记录（管理员）

### `POST /web/import`

请求体直接是客户端导出的 `deepseek_data-*.zip`（`content-type: application/octet-stream`，上限 512MB，可用 `RELAY_IMPORT_MAX` 调整）。
Cookie 会话 + 同源校验，与其它 `/web/*` 写接口一致。上传是流式的，不会把整个包读进内存。

```bash
curl -X POST https://relay/web/import -b cookie.txt \
  -H 'content-type: application/octet-stream' \
  --data-binary @deepseek_data-2026-11-20.zip
# → 202 {"ok":true,"jobId":"imp_...","total":1471,"bytes":235414616}
```

服务端只索引 ZIP 中央目录（毫秒级），随后在后台逐条解压入库。用下面的接口轮询进度：

**导入语义是「替换」**：服务端会先清空该账号的全部会话、回收站与附件归档，再导入归档内容。
这样不会出现"同名会话被跳过"，也不会新旧混杂。加 `?mode=merge` 可退回合并模式（按 `updated_at` 做 LWW，旧副本计入 `skipped`）。
进度接口会返回 `cleared`（清空条数）、`tombstones`（墓碑数）与 `replace`。

**清空时的两条同步规则（踩过坑，别改）**：

1. **只为「不在归档里」的 id 写墓碑**（`changes.deleted=1`）。如果同一个 id 既发墓碑又发新增，
   客户端会先记进 `removed`、同一批里又因为「本地还在」而不拉新内容，最后 apply 时把本地删掉——**会话直接消失**。
2. **同 id 的时间抬到「原 updatedAt + 1ms」**。客户端用 `updatedAt` 做 LWW，
   归档是 11/24、本地是 11/28 时它会判定"本地更新"而拒绝采纳导入内容；
   抬 1ms 既保证覆盖，又不会把历史时间改成当前时刻。

墓碑的 `seq` 一定大于客户端游标（AUTOINCREMENT 不回退），所以下次同步能收到删除信号。

### `GET /web/import/:jobId`

```json
{
  "ok": false,
  "stage": "importing",
  "done": 837,
  "total": 1471,
  "imported": 837,
  "skipped": 0,
  "failed": 0,
  "images": 361,
  "title": "XCPC竞赛介绍",
  "ms": 3200,
  "errors": []
}
```

`stage` 为 `importing` / `done` / `failed`；任务完成后保留 10 分钟。
WebUI 的进度条把上传映射为 0–35%，解析映射为 35–100%。

处理规则：

| 项 | 说明 |
| --- | --- |
| 分支 | 按 `current_message_id` 沿 `parent_id` 回溯，只导入当前分支，废弃分支丢弃 |
| 思考 | `THINK` → `blocks[{type:'thinking'}]`，WebUI 折叠展示 |
| 正文 | `RESPONSE` → `blocks[{type:'text'}]`；`TEMPLATE_RESPONSE` 标记 `template:true` 单独区分 |
| 附件 | `FILE` → 用户消息的 `files[]`（名称/大小/尺寸）；图片条目落文件归档并带 `id` |
| 搜索 | `TOOL_SEARCH` / `TOOL_IMAGE_SEARCH` / `TOOL_OPEN` → `blocks[{type:'search'|'image_search'|'tool_open'}]` |
| 去重 | 服务端已有 `updatedAt` 不早于归档的副本时跳过，避免旧归档覆盖客户端新数据 |

支持 `manifest.json` 的 `export_format_version` 3；ZIP 只解 stored/deflate，遇到 zip64 会明确报错。

---

## 8. 备份管理（管理员）

备份是 `VACUUM INTO` 生成的一致性快照，默认目录 `<data>/backups`，自动每 24 小时一份、保留 14 份。所有接口都要求管理员权限。

### 备份包含什么

| 内容 | 位置 | 说明 |
| --- | --- | --- |
| 数据库 | `backups/backup-<时间>.db` | 会话文本、元数据、附件索引（十几 MB） |
| 附件原件 | `backups/blobs/<xx>/<sha256>` | 图片/文件实体，**增量镜像一份，不随份数增长** |

**为什么 db 很小**：聊天正文是纯文本，压缩后占比很低；200MB 的导入包里绝大部分是图片，
它们按 sha256 落在 `files/blobs`（内容寻址，相同文件只存一份），不进数据库。所以
「导入 200MB、db 备份 13MB」是正常的——但**必须连同 `backups/blobs` 一起才算完整备份**。

恢复时把 `.db` 放回 `data/relay.db`、`blobs/` 放回 `data/files/blobs` 即可。

### `GET /api/v1/backups`

```json
{
  "backups": [
    { "name": "backup-2026-11-26T08-40-58-216Z.db", "size": 122880, "createdAt": 1795682458216 }
  ],
  "latest": { "name": "backup-...", "size": 122880, "createdAt": 1795682458216 },
  "blobs": { "files": 640, "bytes": 191129456 },
  "policy": {
    "dir": "/path/data/backups",
    "intervalHours": 24,
    "keep": 14,
    "auto": true
  }
}
```

`blobs` 是 `backups/blobs` 的附件备份统计（文件数与总体积），WebUI 备份卡片用它展示「附件备份」。

### `POST /api/v1/backups`

立即生成一份备份（同时增量镜像附件原件）：

```json
{
  "ok": true,
  "backup": { "name": "backup-...", "size": 16777216, "createdAt": 0 },
  "pruned": [],
  "blobs": { "total": 654, "bytes": 192000000, "copied": 0, "skipped": 654 }
}
```

`blobs.copied` 为本次新复制的附件数（内容寻址，已存在就跳过），`total` 是附件总数。

### `GET /api/v1/backups/:name/download`

返回 `application/vnd.sqlite3` 附件，文件名与备份一致。

### `POST /api/v1/backups/:name/verify`

只读打开备份做 `PRAGMA integrity_check`：

```json
{ "ok": true, "integrity": "ok", "ms": 1 }
```

### `DELETE /api/v1/backups/:name`

删除指定备份，`200 {ok:true}`。文件名只允许字母、数字、点、下划线、横线，且必须以 `.db` 结尾。

### `POST /api/v1/backups/prune`

按 `RELAY_BACKUP_KEEP` 只保留最新 N 份，返回被删除的文件名：

```json
{ "ok": true, "removed": ["backup-..."] }
```

> 恢复不提供在线接口。必须停止中继后执行 `node scripts/restore.mjs <备份文件名>`；脚本会先校验完整性，并把当前库另存为 `pre-restore-*.db`。

---

## 9. 用户管理（v2.17.0 起已下线）

> 多用户已移除：只保留初始化时创建的唯一管理员，WebUI「个人资料 → 账号管理」也已删除。
> `GET/POST /api/v1/users`、`PATCH/DELETE /api/v1/users/:id` 均不再提供，请求返回 `404 not_found`。
> 管理员本人的改密码与个人资料请使用 `/api/v1/auth/*` 与 `/api/v1/identity`。

---

## 10. WebUI 会话接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/web/login` | `{username,password}`，设置 Cookie |
| POST | `/web/logout` | 吊销当前令牌并清 Cookie |
| GET | `/web/state` | 一次性返回用户、统计、上游、DSH 账号、令牌、用户列表 |
| POST | `/web/tokens` | `{device}` 生成 90 天令牌（只显示一次） |
| POST | `/web/settings` | `{name}` 修改中继显示名（管理员） |
| POST | `/web/password` | `{password}` 修改自己的密码，吊销全部令牌 |
| POST | `/web/backup` | 生成 `VACUUM INTO` 快照（管理员） |
| POST | `/web/maintenance` | `{action:"optimize"\|"checkpoint"\|"integrity"\|"prune"}`（管理员） |
| GET | `/web/audit?limit=100` | 审计日志（管理员） |

`/web/state` 关键字段：

```json
{
  "version": "2.0.0",
  "secure": false,
  "name": "中继服务器",
  "publicOrigin": "",
  "dshRedirectUri": "http://127.0.0.1:8443/oauth/callback",
  "user": { "id": "u_...", "username": "admin", "isAdmin": true },
  "stats": { "sessions": 12, "bytes": 3456789, "deleted": 0, "cursor": 88 },
  "usage": { "total": 100, "today": 5, "avgMs": 820, "byPath": [], "daily": [] },
  "tokens": [],
  "users": [],
  "upstreams": [],
  "dshAccounts": [],
  "envUpstream": { "baseUrl": "https://api.deepseek.com", "hasKey": false },
  "backup": { "dir": "/path/data/backups", "intervalHours": 24, "keep": 14, "auto": true },
  "httpsRedirectPort": 0,
  "limits": { "batch": 200, "changesPage": 500, "dshAccounts": 20 }
}
```

---

## 11. 与现有客户端的兼容矩阵

| 客户端调用 | 服务端 | 状态 |
| --- | --- | --- |
| `fetchRelayInfo()` → `GET /api/v1/relay/info` | 已实现 | ✅ 字段兼容 |
| `loginRelay()` → `POST /api/v1/auth/login` | 已实现 | ✅ |
| `testRelay()` → `GET /api/v1/sync/state` | 已实现 | ✅ 读 `sessions` |
| `relayFetch()` → `x-relay-token` | 已实现 | ✅ |
| `fetchChanges()` → `GET /api/v1/sync/changes?since=` | 已实现 | ✅ `cursor/changes` |
| `GET /api/v1/sync/sessions/:id` | 已实现 | ✅ |
| `PUT` + `baseRev` → `200/409` | 已实现 | ✅ `current` 结构一致 |
| `DELETE` + `baseRev` | 已实现 | ✅ tombstone |
| `POST /api/v1/sync/batch` | 已实现 | ✅ 单批 200 |
| `/api/v1/proxy/*` | 已实现 | ✅ SSE/二进制/multipart |

**客户端可选的增量能力（不改也能用）：**

```ts
// 1. 指定上游配置（多套 API）
headers['x-relay-upstream'] = upstreamId

// 2. 指定 DSH 账号（服务端注入令牌，客户端不再持有）
headers['x-relay-dsh'] = dshAccountId

// 3. 同步完成后显式确认进度（不调用也会在 changes 时隐式记录）
await relayFetch(server, '/api/v1/sync/ack', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ cursor }),
})
```

---

## 12. 同步算法（会话级 LWW）

1. 本地记录 `cursor` 与每个会话的 `rev`；
2. `GET changes?since=cursor`，有变更才继续；
3. 对每个变更：`deleted` → 本地删除；否则 `GET sessions/:id`，`updatedAt` 比本地新就替换；
4. 推本地更新：服务端没有或本地 `updatedAt` 更新 → `PUT`，带 `baseRev`；
5. `409`：比较 `current.updatedAt` 与本地，新者胜；相等保留本地并生成冲突副本；
6. 本地已删、服务端还在 → `DELETE` 推墓碑；
7. 保存新 `cursor`。

极端并发下可能丢一次编辑，用冲突副本兜底；消息级合并留到后续版本。

---

## 13. 版本与变更

- `v2.18.3`：附件压缩改用**内置 sharp 编码器**（随包分发，不再要求用户安装 ffmpeg；ffmpeg 保留为可选兜底）。压缩仍走 `/api/v1/files/compress/plan|start`，`plan.codec` 会返回 `{ available, engine: 'sharp'|'ffmpeg', version }`。另修复附件页「下载/会话」按钮对齐，并在跳转会话后把左侧会话列表滚动到对应位置。

- `v2.18.2`：**会话管理新增「附件」页**（`GET /api/v1/files/attachments`：全部附件、缩略图、按文件名/会话标题搜索、类型过滤、下载、回到会话；新增 `app_file_refs` 引用索引并自动维护）。**附件补齐增强**：补齐请求遇到运行中任务时自动排队（不再 409）；自动补拉上限 80→300 会话/轮、间隔 30→10 分钟、节奏 1s→0.4s；补齐完成后把本地 `file_…` id 写回会话。

- `v2.18.1`：修复**官方 DS 网页版附件拉取/补齐**。① 附件下载增加 429/5xx/网络错误退避重试（最多 3 次，尊重 `Retry-After`），签名过期自动 `fetch_files` 续签；② `mergePayloads` 按官方 id / 本地 id / 文件名+大小 合并消息附件，**已归档优先**，补齐后会把本地 `file_…` id 写回会话（此前本地优先会把新归档丢掉）；③ 新增 `GET /api/v1/dsweb/attachments`（统计已归档/缺失）与 `POST /api/v1/dsweb/backfill`（只补有官方 id、没本地归档的会话，`scope=files`，可取消），WebUI「官方聊天记录 → 拉取」新增「补齐缺失附件」按钮；④ 定时/增量拉取会顺带自动补拉（每用户 30 分钟最多一轮、每轮最多 80 条会话）；⑤ 官方返回空会话时跳过并计数，不覆盖本地内容。当前 ds_web 调用逻辑还在打磨，暂时不推荐使用。

- `v2.18.0`：版本号由 2.17.0 升级到 2.18.0，用于验证「检查更新」链路（公开仓库 `xdtbp/deeplink-relay-server` 的 Release）；本次不改变运行时逻辑，仅版本号与发布/文档更新。当前 ds_web 调用逻辑还在打磨，暂时不推荐使用。

- `v2.15.0`：新增**附件压缩**（维护页，均衡/极限/自定义，WebP 重编码，压缩前硬链接备份，进度与取消）；仪表盘时间轴改为「MM/DD HH:MM」并按分桶边界对齐，1h/24h/3d 的起止窗口直接显示在 KPI 副标题；附件压缩支持快速 / 标准 / 省资源三档速度；新增维护操作「修复会话结构」，导出与官方合并都会自动把消息规整成「提问 → 回答」并合并重复回答（官方客户端对坏结构会整包解析失败）。

- `v2.14.2`：README 增加项目简介；清理遗留的一次性截图脚本（含本机绝对路径），发布流程支持删除远端多余文件。

- `v2.14.1`：修复 Windows 开机自启包装脚本的编码问题——写入「启动」文件夹的 vbs 改为 UTF-16LE + BOM，避免中文路径被 WSH 按系统 ANSI 解读成乱码导致自启失败。

- `v2.13.3`：**定时同步改为增量翻页**——自动拉取（增量模式）从上次同步时间往后找，翻到整页都是旧会话就停，不再每 5 分钟把上千条会话的列表完整拉一遍（约 5000 次请求/天，正是触发官方风控的典型模式）；部分列表不写入 UI 缓存，手动「刷新列表」仍是全量。

- `v2.17.0`（自动抄写修复）：①`transcript.mjs` 引用 `cleanSessionTitle` 但漏了 import，导致每次抄写都抛 `ReferenceError`、会话写不进去（表现：客户端必须手动上传）；②DS 网页分支的 `mirror` 改为**先落库、再后台补网页标题**，原来「等网页标题再写」在标题接口超时时整条会话都丢；③`parseReplyDetailed` 新增 OpenAI 非流式解析（`choices[0].message.content` / `reasoning_content`），之前非流式聊天抄写只存了提问、丢了回答；④新增 `test:mirror`（5 项）与 `test:transcribe`（3 项，含流式与非流式端到端）。
- `v2.17.0`（标题清洗）：DeepSeek 网页给 API 创建的会话生成的标题是 `日期,星期,,Web,中文\n\n首句\n\n回复开头` 这种格式。新增 `src/session-title.mjs`：剥掉元信息段、取首段内容，只有清洗过的标题才做「首句 + 回复开头」截断，普通标题原样保留。`conversationToPayload`、反代抄写（`mirror`）、`transcribe` 全部走清洗；DB v19 启动时把历史标题一次性洗掉（只改文本，不动 rev）。
- `v2.17.0`（DS 拉取）：修复「卡在第一个」的观感与真问题。①异步首次拉取默认间隔 120 秒 → 10 秒（DB v17 迁移旧值）；②`jobView` 新增 `step` / `currentTitle` / `fileDone` / `fileTotal` / `nextInMs`，进度条能显示「下载附件 3/8」「下一条 7 秒后」；③已有任务时 `POST /api/v1/dsweb/pull` 返回 409 且带 `job` id，前端直接接上进度；④排队模式也显示进度并自动接上开始后的任务；⑤拉取请求支持 `withFiles:false` 跳过附件下载（前端加「同时下载附件」开关）。
- `v2.17.0`（DS 网页转发）：`buildPrompt` 不再拼「用户：/助手：」标签、不再注入 `[系统]`，单轮直接发送用户原话，多轮按自然顺序用空行分隔；转发完成后按网页生成的标题抄写本地会话（轮询 3 次，拿不到才回退），不再用「第一句话」当标题。
- `v2.17.0`（审计修复）：新增 `test/audit-test.mjs`（89 项攻击面断言）。修复：`/api/v1/system/update/apply` 未认证会 500（`auth` 未定义）→ 现在 401；超大请求体直接断连 → 先按 `content-length` 返回 413；SSRF 白名单遗漏保留域名（`localhost.localdomain`、`*.local`、`*.internal` 等）→ 一并拒绝；`/` 与 `/vendor/*` 接受任意 HTTP 方法（TRACE 返回 200）→ 只允许 GET/HEAD；下载文件名里的控制字符会进入 `Content-Disposition` → 统一清洗并同时给 ASCII 兜底与 RFC 5987 编码。清理：删除旧上游列表渲染/测试函数、未使用的 `uiIcon`/`stamp`/`bindTip` 与 8 个后端导出。
- `v2.17.0`：**控制台精简 + 自动更新 + 单账号**。①「来源编排」改名「服务调度」，DS 账号面板改名「服务调度（反代）」并拆成「DS 账号 / 语音服务」两列；「未知模型报错」固定开启，删除开关。②「已配置的上游」顶部新增连通性检测（单项 / 一键全部）。③设置页新增程序内自动更新（下载 Release zip → 覆盖程序文件 → 自动重启），备份页支持历史备份热加载（恢复后自动重启）。④移除多用户：`/api/v1/users` 与 WebUI 账号管理删除，保留单一管理员。⑤新增「显示身份」：本机名称/头像、任一 DSH 账号、任一 DS 账号三选一，客户端通过 `relay/info` 拿到解析结果。⑥备份：手动/自动分区，自动间隔与保留份数可自定义，手动备份不限量、可重命名；令牌「吊销」改为直接删除。⑦附件压缩去掉终端输出，改为结果摘要；异步拉取并入定时拉取卡片。
- `v2.13.2`：修复客户端在默认上游是 DS 网页账号时提示「上游地址不合法」——非聊天接口会自动落到下一个已启用的 API 上游，显式指定 DS 时返回可读的 `dsweb_chat_only`；「已配置的上游」支持停用/启用（DS 账号停用后仍可同步聊天记录，但不参与转发）；联网搜索摘要只显示「N 条结果」，不再拼接查询词；DS 限额改为按天处理（每天 01:00 重置），移除冷却时间设置。

- `v2.13.1`：修复联网搜索展示成 `[object Object]`——官方 `queries` / 结果字段有时是对象或数组，抽取与前端渲染都改为安全文本；移除「聊天默认走 DS 网页账号」开关，聊天严格按「已配置的上游」顺序调用（`defaultUpstream` 也改为纯优先级排序，不再让 `is_default` 插队）。

- `v2.13.0`：**DS 账号升级为特殊上游**——每个网页账号自动同步成 `kind=dsweb` 的上游（优先级 50、可改名/启停/排序），聊天按上游顺序调用，命中限额/令牌失效/网关错误自动切下一个账号（DB v12 增加 `limited_until`/`limited_reason`）；非聊天路径调用 dsweb 上游直接 400，保证「聊天 + 文件解析 + 网页搜索」不被拆开。对话结束后自动探一次限额（对应「刷新页面就能看到」）。「登录 DS 账号」页新增风险提示与免责声明、账号改名、解除限额；异步拉取默认间隔改为 120 秒。

- `v2.12.0`：**官方聊天记录多账号化 + 附件原件下载**。DS 网页账号改由「上游接口 → 登录 DS 账号」统一管理（可多个、可设默认、可删除），「数据同步」只负责选账号；每个账号独立定时拉取。拉取时按 `signed_path` 从 `files.deepseek.com/api` 下载图片（`ty=p`）与文件（`ty=r`）写入本地归档，`app_files.remote_id` 去重，重复拉取不再重复下载——官方拉取的会话因此也能被批量导出 / 官方格式导出带上附件。新增 `GET/POST /api/v1/dsweb/accounts`、`PUT/DELETE /api/v1/dsweb/accounts/:id`、`/accounts/:id/schedule`、`/api/v1/dsweb/async`（异步拉取，只影响第一次拉取）、`/pull/:jobId/cancel`。聊天记录里的图片附件改为只显示缩略图，其它文件显示截断文件名 + 下载按钮。设置页新增「高级」分组（搜索扫描上限、官方拉取并发/间隔、聊天默认走网页账号）与「恢复默认」。DB v11 新增 `ds_web_accounts` / `ds_web_prefs`，`app_files.remote_id`。

- `v2.11.2`：Web 转发补充文档附件——OpenAI `file` / Anthropic `document` 的 base64 内容会随图片一起上传到 Web 文件接口。

- `v2.11.1`：DS 网页账号聊天的优先级改为「默认优先」——连接后即使配置了 API Key，聊天也走 Web 协议；带 `x-relay-upstream: <id>` 或 `x-relay-dsh` 可强制走 API / DSH。

- `v2.11.0`：DS 网页账号接入聊天转发（实验性）——无 API Key/DSH 时，OpenAI/Anthropic 聊天请求自动走 Web 协议；实现 DeepSeekHashV1 PoW（复用官网 WASM、自动发现 hash）、临时会话、SSE 翻译、图片附件上传（upload_file + ref_file_ids）。语音/文件/工具仍不支持。

- `v2.10.1`：修复官方会话列表标题被 100% 宽的复选框挤没——复选框限定 16px，顺序改为「标题 / 勾选 / 状态 / 时间」。

- `v2.10.0`：官方聊天记录改为**先统计再拉取**——新增 `GET /api/v1/dsweb/library` 翻完远端全部分页，按 id / 唯一标题匹配本地并标记 `new/newer/same`；拉取支持 `syncable` 只同步可同步项。新增定时拉取（30 秒–24 小时、增量/全量、每 10 秒调度扫描），DB v10 增加 `auto_*` 列。页面改为左右布局：左侧账号/定时/拉取，右侧列表带标题标注；「上游接口」新增「登录 DS 账号」tab。

- `v2.9.2`：官方账号登录改为**本机浏览器弹窗 + 自动回调**——服务端拉起独立 Chrome/Edge（临时用户目录、随机 127.0.0.1 调试端口），通过 DevTools Protocol 读取并验证 `userToken` 后加密落库；超时/取消自动关窗清目录，找不到浏览器时仍可手动粘贴。

- `v2.9.1`：官方拉取增加 429/5xx 退避重试；角色大小写归一（兼容 `user`/`USER`）；导出包路径对非法字符做净化。

- `v2.9.0`：新增**官方聊天记录**——「数据同步 → 官方聊天记录」粘贴浏览器 `userToken` 连接 DeepSeek 网页版，列出远端会话并按需拉取（全部/选中），`mode=merge` 时同 id 会话按时间合并本地与官方消息（同角色同刻同文本去重、重新编号成线性链），`mode=new` 只导本地没有的；令牌 AES-GCM 加密落库、只读官方账号。新增 `GET /api/v1/export/deepseek.zip`：流式导出官方 format v3（manifest/索引/会话/附件原件），可直接导入官方客户端；新增 0 依赖流式 ZIP 写入器。DB v9 新增 `ds_web_tokens` 表。官方接口只返回附件元数据，拉取的附件标 `archived:false`，原件仍需官方导出包或本服务导出包。
- `v2.8.0`：新增**批量导出** `GET /api/v1/sync/export`——按会话 id 游标分页，一页默认 50 条完整 payload，附件票据直接写进 `messages[].files[].url`，支持 `format=ndjson` 流式 gzip；实测 1509 条会话 31 页、服务端解码 440ms（原方案 1475 次请求）。新增 `POST /api/v1/files/tickets` 批量签票（一次 500 个）；`GET /api/v1/files/originals` 支持 `limit`（默认 100、最大 5000），修复附件超过 100 个时列表不全。
- `v2.7.1`：**修复搜索漏结果**。正文提取从「content + blocks[].text」扩展到思考过程（`message.thinking` / `thinking` 块）、联网搜索的查询词/来源标题/摘要、嵌套工具结果、附件文件名——实测同一个词命中数最多差 3 倍；查询词改为按空白切分、全部命中（AND），`发票 报销` 这类多词查询不再要求连续短语；去掉 `sessionsForSearch` 隐式 5000 条上限（此前接口声称扫全部，实际只扫最近 5000），`truncated` 改为「库中还有更老的没扫到」；解压文本按 `id:rev` 缓存（上限 2400 万字符），重复搜索从约 700ms 降到约 130ms。新增 `RELAY_SEARCH_MAX_SCAN` / `RELAY_SEARCH_CACHE_CHARS`，测试 `npm run test:search`。
- `v2.7.0`：新增**版本更新检查**——启动 1.5 秒后后台检查、长跑每 6 小时复查，控制台发现新版本时打印版本号与下载链接；WebUI「设置 → 版本更新」卡片展示当前/最新版本、发布时间、发布说明，管理员可强制刷新；新增 `GET /api/v1/system/update`（`?force=1` 仅管理员）。版本比较按 semver：数值段逐段比较、预发布按 semver 排序、支持 `v` 前缀与 `+build`，无法解析时视为相等（宁可不提醒也不误报）。只读远端元数据，不下载、不替换文件。版本号统一由 `package.json` 提供。
- `v2.6.7`：新增**统一存储统计规则 `storage-accounting-v1`**——`GET /api/v1/storage` + WebUI「数据同步 → 存储占用」卡片；明确分层口径：聊天正文（`sessions.size` 原始 JSON 字节，**注意不是压缩后**）、附件按 `files/blobs` 物理去重字节（`app_files.size` 逻辑引用量单列，**不进合计**）、备份副本单列（`totalLive` 不含备份）。规则全文见 `docs/STORAGE-RULE.md`。
- `v2.6.6`：**WebUI 按 Linear 设计规范重写视觉**（参照 `awesome-design-md/linear.app/DESIGN.md`）——四种表面阶梯（canvas `#010102` → surface-1 `#0f1011` → surface-2 `#18191a` + hairline `#23252a` 边框）替代阴影分层，lavender `#5e6ad2` 作唯一强调色，圆角统一 8/12px，hover 改为表面提升，聚焦环改 2px lavender 半透明；深色下彻底去掉阴影（Linear 的「无阴影」原则），弹层用 `--shadow-pop`；代码高亮分两套（浅色 Atom One Light / 深色 One Dark）。**备份界面新增「附件备份」统计**（`GET /api/v1/backups` 返回 `blobs:{files,bytes}`），不再只显示数据库那 13.9MB。
- `v2.6.5`：**备份改为包含附件原件**——`backup()` 之外新增 `backupBlobs()`，把 `files/blobs`（内容寻址、只增不改）增量镜像到 `backups/blobs`，解决「导入 200MB 但备份只有 13MB、换机恢复丢图片」的问题；备份返回新增 `blobs` 统计（total/bytes/copied/skipped）。同时修复**导入临时包泄漏**：进程被强杀时 `finally` 不执行，225MB 的 `files/tmp/imp_*.zip` 会永久占盘（实测残留 450MB），现在启动时和每 10 分钟维护周期清理 mtime 超过 2 小时的 `imp_*.zip`。
- `v2.6.4`：修复**附件"无归档 id"**——客户端发对话时通过 `?files={"消息下标":["归档id"]}` 带上附件引用（走 query 避免 CORS 预检），中继抄写时按位置回填 `files[].id`，WebUI 才能取到原图；WebUI 图片改为内联缩略图（点击看原图）；同时修复上传文件名未解码（`%E6%B5%8B…` 乱码）；布局优化：登录卡片垂直居中、设置页去掉重复的保留期卡片、「更多设置」自适应四列、会话空状态加图标说明、侧边栏折叠按钮重做、运行信息长路径字体与列宽调整。
- `v2.6.3`：修复导入后**时间分组消失 + 排序错乱**——`purgeAll` 彻底清空时不再把旧库的 `updated_at` 作为 `floorUpdatedAt` 传给导入（旧时间已被上次导入污染成同一瞬间，当 floor 会把新导入时间再次抬平）；现在归档原始时间完整保留，1471 条时间跨度恢复 2025-01-26 ~ 2026-11-24，列表按新→旧正确排序。
- `v2.6.2`：修复「请求过多请重试」——客户端 `pushLocalSessions` 改为批量 `POST /api/v1/sync/batch`（服务端上限 200→500、客户端按 400 分片），API 限流 600→6000/分钟；`/api/v1/search` 返回完整列表（去掉 100 命中与 800 扫描上限，snippet 加长）；导入 replace 模式彻底清空会话/回收站/同步流水（**含墓碑**）；移除 `importImages` 设置项，图片导入恒定开启。
- `v2.6.1`：修复**布局根因**——设备管理卡片里残留一个多余的 `</div>`，把 `.main` 提前闭合，导致后续 section 全挂在 `.body` 下，`.main>section` 规则全部失效，表现为数据同步/设置/个人资料页内容挤在右侧且无滚动条；同时删掉设备管理的重复设备列表卡、修复侧边栏拖动（改用按下时宽度+位移，点击手柄不再跳变）、美化侧边栏（圆角项/时间分栏线/搜索框）、聊天消息改为仿 chat-demo 的浅灰气泡右对齐 + 助手无气泡纯文本。
- `v2.6.0`：会话侧边栏重构（时间分栏、搜索框移入、宽度可调、全量渲染不再只显示 100 条、多选、「···」菜单四项操作）；聊天预览支持代码块高亮/复制、链接与联网搜索结果可点击、附件下载；令牌创建移到设备管理并去掉单令牌能力限制；备份/维护/审计/导入/清空/清空回收站集中到数据同步；设置新增日志导出（CSV）；最近活动展示全部接口；修复清空回收站误删墓碑导致客户端无法同步删除的问题。
- `v2.5.1`：修复导入后的同步错乱——清空时给被删会话写墓碑（此前客户端拿不到删除信号，旧会话永久残留）；同 id 不再同时发墓碑与新增（会让客户端删掉本地后不再拉取，会话消失）；同 id 的 `updatedAt` 抬到原值 +1ms，让客户端 LWW 愿意采纳导入内容。
- `v2.5.0`：修复自动抄写丢助手回复（续推路径只喂 usage 帧、裸 JSON 帧无换行导致解析全失败、采样器只保留尾部 64KB）；`updatedAt` 改用内容时间，导入的历史会话不再全显示「今天」；导入改为「清空后替换」；令牌支持名称/有效期/能力白名单/临时禁用；新增 `GET /api/v1/sync/index`（只同步标题，点开再拉正文）与 `GET /api/v1/search`（服务端搜索）；`changesPage` 500→2000。
- `v2.4.2`：补齐 CORS 预检白名单（`x-relay-session-id`、`x-relay-stream-id`、`last-event-id`、`x-file-name`、`x-file-mime`），修复 WebView「只能同步、不能聊天」与附件归档失败；自动抄写同时接受 `?session_id=` 查询参数；联网搜索结果保留 URL 并在 WebUI 渲染成可点击外链；导入默认覆盖同名会话（可在设置关闭）；新增 `POST /web/chats/clear` 清空历史记录（二次确认）。
- `v2.4.1`：聊天记录导入改为流式上传 + 按需解压（真实 225MB / 1471 会话 / 643 张图，7 秒、峰值 89MB；旧版整包读内存且 64MB 上限会直接拒绝），WebUI 加两段式导入进度条、新增 `GET/POST /web/settings` 与「更多设置/运行信息」面板，保留策略改为即时生效。
- `v2.4.0`：接口可用性修复与记录导入——`relay/info` 增加 `chatMirror`（客户端可免手动同步）；代理支持 `/v1/*`、`/anthropic/*` 等直连路径（自动补前缀，解决客户端 base URL 少配一层就 404）；新增 `GET /api/v1/relay/diagnose` 自检；抄写与导入均保留思考过程、附件、联网搜索块（并修复多轮历史里 assistant 被错标成 user 的问题）；新增 `POST /web/import` 导入 `deepseek_data-*.zip`；WebUI 修复页面无法滚动、空状态重复累加、品牌与搜索框显示，补图标与切页动画。
- `v2.3.0`：同步语义重做——走中继的对话由服务端自动抄写（`x-relay-session-id`），客户端无需手动上传；删除改为软删除进回收站，保留期 1/7/14/30 天可恢复；WebUI 登录不再产生设备令牌；新增能力开关（可禁用聊天/语音/文件/搜索/工具/同步）、设备管理、全量同步；修复 tokens 统计（此前只统计输入）。
- `v2.2.0`：WebUI 改版——可折叠侧边栏、控制台式概览（堆叠条形图 + 每服务面积图、6 档时间尺度）、接口设置合并上游与 DSH、数据管理独立成页、WebUI 会话令牌不可吊销；calls 表记录 service/model/tokens/计费单位。
- `v2.1.0`：从 auth-demo 移植四项增强——上游熔断与退避重试、SSE 断点续推、文件原件归档、Argon2id 口令（兼容旧 scrypt 并自动升级）；全部对旧客户端向后兼容。
- `v2.0.0`：统一 `/api/v1`、上游多配置、DSH 账号托管、审计、批量事务、payload 压缩、v1 数据库自动升级；备份管理、已吊销令牌清理、内置 HTTPS/301 跳转、Android WebView 来源默认放行。
- `v1`（`serve.zip` 0.1.0）：登录、代理、同步、基础 WebUI。v2 完全兼容其接口与数据库。
- `v2.6.8`：**多设备实时同步基础 + 一批修复**。新增 SSE 端点 `GET /api/v1/sync/stream`（`store.onChange` 订阅，写入提交后推送 `{id,rev,updatedAt,deleted,cursor}`，25s 心跳，只推本用户）。修复 `listSessionIndex` 未按 `pinned` 排序且不返回 pinned（置顶现在生效，索引接口带 `pinned` 字段）；`PATCH /web/chats/:id/pin` 支持 `{pinned:false}` 取消置顶。新增 `PATCH /web/tokens/:id` 支持 `{name}` 改名（原只支持 disabled），WebUI 令牌列表加「改名」按钮。备份列表每项标注「数据库 X + 附件 Y(共享)」，明确附件是共享镜像不按份重复。仪表盘存储占用改用统一口径（正文+附件去重），原来只显示会话正文严重低估。OCR 页数扩充字段名并加 1 页兜底。删除多处说明文案。
- `v2.6.9`：**WebUI 大改版**。①会话管理：删除多选「完成」按钮，搜索栏下新增全选/反选/删除操作栏（不遮挡列表）；Markdown 渲染重写（标题/列表/表格/引用/行内代码/链接），内置 KaTeX 渲染数学公式（`public/vendor/katex`，离线可用，`/vendor/*` 静态路由带路径穿越防护）；AI 回复加气泡；联网搜索结果改为整块可点的卡片（标题+域名+摘要）。②数据同步页：拆成「数据存储/数据备份/数据维护/审计日志」四个 tab；存储占用加环形图与图例；维护操作改为卡片网格 + 独立危险区；审计日志页内集成导出。③新增「上游接口」页：已配置的上游（统一 DSH 账号与 API 上游，按优先级排序、上移下移、余额阈值、改名、删除）+ 登录 DSH 账号 + API 接入。DB v7 给 `upstreams`/`dsh_accounts` 加 `priority`/`min_balance`；新增 `GET /api/v1/upstreams/all`、`PATCH /api/v1/upstreams/{dsh|api}/:id/priority`、`PATCH/DELETE /api/v1/upstreams/:id`。④备份：显示相对时间、附件共享体积、新增逐份「校验」。⑤动画：tab 切换、多选栏滑入、菜单弹出/收起、列表新增项入场、分段按钮过渡。⑥WebUI 订阅 `sync/stream`，客户端新建会话时侧边栏自动置顶并播放动画。
- `v2.6.9`（修正）：**SSE 只推给「其他设备」**。变更事件新增 `origin`（发起写入的 token id），`/api/v1/sync/stream` 会跳过与自身 token 相同的事件。语义：**发送方不收到自己刚提交的变更**——它本就知道结果，再推一次只会触发无意义的重复拉取（长对话时尤其明显）。服务端产生的变更（对话抄写、归档导入）`origin` 为空，所有设备都会收到。实现：`upsertSession` / `batchUpsert` / `upsertSessionFromServer` 全部接受 `origin` 参数，proxy 抄写时传 `auth.tokenRow.id`。**客户端无需改动**，写入结果以 HTTP 响应里的 `rev` 为准。测试：`test/sse-origin-test.mjs`。

### 来源编排与 DS 独立路线（v2.16.0）

**四列（`routes`）**

- `chat`（文字聊天）：允许同一块积木按不同模型多次放入（`DeepSeek-Flash` / `DeepSeek-Pro` 各一块），
  同一「积木 + 模型」只保留一份；空 `model` 视为该积木的默认（第一个）模型。
- `files` / `search` / `speech`：没有模型维度，**每个积木只能出现一次**；重复项会被合并，`model` 一律清空。
- DS 网页账号不进四列（`dsweb`、`dsweb_*` 一律拒绝）：它有自己的独立路线。
- 第三方 API 仍然只承接 `chat`；`files` / `search` / `speech` 放入会被丢弃。

**DS 独立路线（`dsLane`）**

`GET/PUT /api/v1/upstreams/routes` 里的 `dsLane` 是 `[{ id }]` 数组，顺序即调用顺序，最多 50 项：

- 元素可以是 DS 账号（`dsweb_<账号id>`）或**语音服务来源**（`官方 API / DSH 账号`，第三方不参与）。
- DS 账号只走这条路：聊天类请求按数组顺序逐个尝试，失败/限额切下一个；**不会回落到四列**。
- 数组里的语音来源会排在 `speech` 列之前，供这条路线自己的语音请求使用；`speech` 列仍然可独立配置。
- `null`（字段从未写过的旧库）表示「全部 DS 账号按优先级参与」，与旧行为一致；
  **空数组 `[]` 表示不启用 DS 网页账号**（清空路线就是这个语义）。
- 清空 DS 路线只影响编排，不会删除账号；账号本身在「登录 DS 账号」页面删除。
- 旧字段 `dsRows`（四列共用行号）已废弃：启动时自动迁移成 `dsLane`，四列里残留的 `dsweb*` 条目会被清理。

### 单账号与展示身份（v2.17.0）

- **多用户已下线**：只保留初始化时创建的管理员。`/api/v1/users` 系列接口移除，WebUI「个人资料 → 账号管理」删除；
  `users` 表与 `user_id` 字段保留（历史数据与单账号查询仍需要）。
- **显示身份** `GET/PUT /api/v1/identity`：`{ source, name, avatar }`，source 可为
  `local`（本机名称 + 头像地址）、`dsh:<id>`（DSH 账号昵称/头像）、`dsweb:<id>`（DS 网页账号备注名，无头像）。
  WebUI 顶栏与客户端拿到的是解析后的结果。
- `GET /api/v1/relay/info` 新增 `displayName` 与 `avatar`；`relay/info` 保持匿名可访问，
  身份按单一管理员解析。`/api/v1/auth/me` 与 `/web/state` 的 `user` 也带这两个字段。

### 连通性检测（v2.17.0）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/upstreams/probe` | 检测一个来源，body `{ id }`；`id` 可以是上游 id 或 `dsh:<账号id>` |
| `POST` | `/api/v1/upstreams/probe-all` | 串行检测全部来源，返回 `{ results, ok, failed }` |

探活方式：DS 网页账号拉一页会话列表（能识别令牌失效/限额），DSH 刷新账号信息，官方 API 查 `/user/balance`，
第三方/自建网关 `GET {base_url}/models`。

### 自动更新（v2.17.0）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/system/update/apply` | 下载 GitHub Release 的 zip → 校验版本 → 备份当前文件 → 覆盖 → 自动重启 |
| `GET` | `/api/v1/system/update/apply` | 更新进度 `{ status, message, progress, current, target }` |

- 只覆盖 `src / public / scripts / docs / test`、`package.json`、启动脚本；不触碰 `data`、`backups`、`node_modules`
- 覆盖前把当前程序复制到 `data/updates/backup-<版本>-<时间>/`
- 重启由 `scripts/relaunch.mjs` 完成：等旧进程退出 →（可选）替换数据库 → 用相同 cwd/env 拉起 `src/server.mjs`
- 失败会停在 `status: "error"` 并保留原文件，不影响正在运行的服务

### 备份（v2.17.0）

- 手动备份文件名 `manual-*.db`，**不受自动保留份数限制**，只能手动删除；自动备份 `backup-*.db`
- `GET /api/v1/backups` 返回 `manual` 标记、`label`（重命名后的显示名）、`policy`
- `POST /api/v1/backups` 创建手动备份，body 可带 `{ label }`
- `PATCH /api/v1/backups/:name` 重命名（只改显示名，不动文件名）
- `PUT /api/v1/backups/policy` `{ enabled, intervalHours(1-720), keep(1-365) }`；清理只针对自动备份
- `POST /api/v1/backups/:name/restore` 校验完整性后替换数据库并重启（期间服务中断数秒，先另存 `pre-restore-*.db`）

### 严格模型（v2.17.0）

「未知模型报错」固定开启，开关已删除：请求的模型没有对应积木配置时返回 `400 model_not_found`。
`默认`/空模型不参与严格校验，按列顺序取第一块。第三方积木按「模型目录」匹配，目录里的模型都可以直接请求。

### 模型命名（全链路统一）

对外只用两个规范名：`DeepSeek-Flash` / `DeepSeek-Pro`。

| 位置 | 取值 |
| --- | --- |
| `GET /v1/models` | `默认` + 该用户「文字聊天」列配置的模型（去重） |
| WebUI、调用日志 | `DeepSeek-Flash` / `DeepSeek-Pro` |
| 发往官方上游（DSH / DS API） | `deepseek-flash` / `deepseek-v4-pro` |
| 第三方 API | 原样透传配置的模型名 |

- 请求里的 `默认`、空值或任何别名（`deepseek-chat`、`DeepSeek-V4.1-Flash`、`deepseek-v4-pro` …）都会先归一，再按「文字聊天」列顺序匹配来源。
- 匹配不到时按列顺序回落；开启「未知模型报错」则返回 `400 model_not_found`。
- DS 网页账号固定 `DeepSeek-Chat`（请求体与调用日志都写这个值）。
- 上游改名只需改 `src/upstream-model.mjs` 的 `UPSTREAM_OFFICIAL` 与 `ALIASES` 两张表。
- 改写请求体后会同步 `content-length`，否则上游会等待剩余字节直到超时。

### 官方 API 余额刷新

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET/PUT` | `/api/v1/upstreams/refresh-settings` | `{settings:{enabled,intervalSec,afterCall}}`，间隔 60–86400 秒（默认 3600） |
| `POST` | `/api/v1/upstreams/balance/refresh-all` | 立即刷新全部官方 API，返回 `{total,ok,failed}` |
| `POST` | `/api/v1/upstreams/:id/balance` | 单个上游查余额（已有） |

只刷新「官方 API」来源（排除 `dsweb` 与 `thirdparty`），查询 `GET {base_url}/user/balance`。
定时器每 30 秒检查一次；`afterCall` 为真时调用结束 1.5 秒后刷新该上游，同一上游 60 秒内不重复。

### DS 网页账号独立路线（v2.16.0）

- 四列编排只保留文字聊天 / 文件解析 / 网页搜索；DS 网页账号从列里移出，在「已配置的上游 → DS 账号」里单独编排。
- DS 面板是一条**独立路线**：可以自由组合「DS 账号积木」与「语音服务积木」，顺序即调用顺序。
- DS 账号的模型统一为 `DeepSeek-Chat`：客户端 `/v1/models` 在路线里存在可用账号时返回它，请求该模型即走 DS 网页链路。
- 路线顺序存 `dsLane`；从未配置时视为全部账号参与，配置过（含空数组）就严格按列表执行。
- 过期字段 `dsRows` 会在启动时迁移并删除；`upstream_routes` 里残留的 `dsweb*` 条目也会被清理。
