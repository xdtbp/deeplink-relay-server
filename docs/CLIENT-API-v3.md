# deeplink 客户端接口设计 v3（历史记录分源 + 统一任务 + 迁移）

> 状态：**已于服务端 2.19.0 实现**（2026-12-10）。客户端按本文与 `docs/client-api-v3.json` 的机器可读清单接入即可；旧接口保留给 WebUI，App 不再使用。
> 目标：把「本地 / 中继(API) / DS 官方账号」三套历史彻底分开，客户端只面对**一套统一的核心接口（16 个 + 4 个辅助）**；旧的 86 个接口继续保留给 WebUI 与老客户端，但 App 不再直接使用。
> 与旧接口的对应关系见第 9 节「合并与兼容」。

---

## 0. 一页看懂

```text
                      ┌───────────── 客户端（App）─────────────┐
                      │  bootstrap / sources / identity        │
                      │  sessions(list/detail/meta)            │
                      │  models / balance / chat / attachments │
                      │  jobs(transfer·import·export·pull)     │
                      │  storage / events                      │
                      └──────────────────┬─────────────────────┘
                                         │ 统一信封 + source 维度 + 通用 Job
                      ┌──────────────────▼─────────────────────┐
                      │              中继服务端                 │
                      │  ┌────────┐  ┌────────┐  ┌──────────┐  │
                      │  │ 本地库  │  │ 中继 API│  │ DS 官方   │  │
                      │  │ (local) │  │(relay) │  │ ds:<id>  │  │
                      │  └────────┘  └────────┘  └──────────┘  │
                      └────────────────────────────────────────┘
```

- **source（数据源）** 是唯一的一等公民：`local` / `relay` / `ds:<accountId>`。所有历史、模型、余额、发送、迁移都带 `source`。
- **Job（任务）** 统一所有耗时操作：迁移、导入、导出、拉取刷新、附件补齐、压缩。进度/提示/确认/取消都走一套协议。
- **迁移矩阵** 由服务端下发：两种执行方式 `download`（客户端直接下载/上传）与 `replay`（服务端向 DS 官方逐条重放，客户端只显示提示）。
- **头像与身份**：DS 账号头像由服务端代理获取并签名缓存，客户端只拿 URL；身份显示（本机/中继/DS）由一个 `identity` 对象统一给出。

---

## 1. 核心概念

### 1.1 Source（数据源）

```json
{
  "id": "local",
  "kind": "local",
  "label": "本地",
  "shortLabel": "本地",
  "order": 0,
  "enabled": true,
  "avatarUrl": "/api/v1/client/avatar?source=local&v=8f3c&exp=1797&sig=…",
  "capabilities": {
    "listSessions": true,
    "readSession": true,
    "sendMessages": true,
    "stream": true,
    "copyMode": true,
    "attachments": true,
    "models": true,
    "balance": false,
    "refreshList": "none",
    "transferIn": ["upload", "replay", "download"],
    "transferOut": ["upload", "download"]
  },
  "status": { "state": "ready", "message": "", "lastError": "" },
  "sessionCount": 42,
  "lastSyncAt": 0
}
```

| kind | id 形式 | 聊天去向 | 历史来源 |
| --- | --- | --- | --- |
| `local` | `local`（固定，只有一个） | 本地/中继 API（由客户端选择模型） | 客户端本地数据库经中继同步的副本 |
| `relay` | `relay`（固定，当前配置的 API 上游） | 中继代理到上游 API | 中继的会话库（`/api/v1/sync/*` 同源） |
| `ds` | `ds:<accountId>`（如 `ds:dsa_6a79…`） | 中继套壳直发 DS 官方网页会话（**不拼上下文**） | 官方账号历史（按账号隔离，互不干涉） |

规则：

1. **三个体系互不干涉**：`local` 的历史只来自本地客户端同步；`relay` 的历史是中继 API 会话；`ds:<id>` 每个官方账号一个独立历史空间。拉取、发送、删除都不跨源。
2. **DS 历史不回灌本地**，除非用户显式发起迁移（第 6 节）。
3. `label` 来自 DS 账号备注名（如「199皓」）。备注名在 WebUI 修改后，`GET /sources` 的 ETag 变化，客户端通过 `events` 或轮询刷新；`shortLabel` 由服务端截断（超长省略号），客户端不用自己截。
4. 被「服务调度 → DS 账号」**关闭**的账号不出现在 `GET /sources`（`enabled=false` 的只在下发的 `sources.disabledCount` 里出现数字）。语音服务不受影响。

### 1.2 Identity（身份）

```json
{
  "effective": { "displayName": "皓", "avatarUrl": "…", "origin": "ds:dsa_6a79…" },
  "localUser": { "username": "admin", "displayName": "皓", "avatarUrl": "…" },
  "relay":     { "name": "中继名称", "avatarUrl": "…" },
  "dsAccounts": [
    { "accountId": "dsa_6a79…", "label": "199皓", "avatarUrl": "…", "available": true }
  ],
  "options": ["local", "relay", "ds:dsa_6a79…"]
}
```

- DS 头像由服务端代理（`GET /api/v1/client/avatar?source=ds:<id>`）返回图片字节，客户端只缓存 URL；拿不到官方头像时服务端返回**首字母占位图**（不与客户端约定颜色，服务端统一）。
- `relay`（API 账号）的昵称与头像跟随当前「身份」配置：身份选择 DSH 账号时，切到 API 账号拿到的就是该 DSH 账号的昵称与头像（`source=relay` 走同一套解析）。
- 所有 `avatarUrl` 都是服务端短期/可缓存 URL；`source` 支持 `local|relay|dsh:<id>|ds:<id>|dsweb:<id>`，客户端可直接做 `<img>` 源，不需要额外令牌头。

### 1.3 Envelope（统一信封）

所有接口（除裸图片/流外）返回：

```json
{
  "ok": true,
  "data": { },
  "error": null,
  "meta": {
    "api": 3,
    "server": { "name": "中继名称", "version": "2.19.0", "time": 1796880000000, "requestId": "req_ab12" }
  }
}
```

失败：

```json
{
  "ok": false,
  "data": null,
  "error": {
    "code": "source_unavailable",
    "message": "DS 账号 199皓 的令牌已失效，请重新登录",
    "messageEn": "…",
    "retryable": false,
    "details": { "source": "ds:dsa_6a79…" },
    "actions": [{ "id": "relogin", "label": "重新登录", "url": "/api/v1/dsweb/login/start" }]
  },
  "meta": { "api": 3, "server": { "…": "…" } }
}
```

约定：`code` 稳定可枚举（见第 8 节）；`message` 为中文可直接展示；`retryable/retryAfterMs` 指导重试；`actions` 用于「重新登录」等引导。

### 1.4 Job（统一任务）

迁移、导入、导出、拉取刷新、附件补齐、压缩全部是一个 **Job**：

```json
{
  "id": "job_7f3a…",
  "kind": "transfer | import | export | pull | compress",
  "status": "queued | running | awaiting_input | paused | done | cancelled | error",
  "phase": "planning | preparing | transferring | uploading | downloading | replaying | finalizing",
  "spec": { },
  "plan": { },
  "progress": { "total": 10, "done": 3, "unit": "message", "percent": 30, "etaSec": 42, "bytes": 1024, "bytesTotal": 4096 },
  "prompts": [ { } ],
  "result": { },
  "events": [ { "seq": 12, "at": 1796880000000, "level": "info|warn|error", "code": "…", "message": "…", "data": {} } ],
  "actions": { "confirm": true, "cancel": true, "pause": false, "download": false },
  "createdAt": 0, "startedAt": 0, "finishedAt": 0
}
```

- 客户端用 `GET /jobs/:id?afterSeq=<n>` 增量拉事件与进度；`status=awaiting_input` 时读取 `prompts`，渲染通用弹窗，把用户选择 `POST /jobs/:id/inputs`。
- 进度条用 `progress.percent`（未开始可为 0，未知可为 null）；`etaSec` 只作参考。
- 任务持久化：服务端保存最近 200 个任务，App 重启后可 `GET /jobs?status=running` 续接。

### 1.5 Prompt（服务端 → 客户端 的通用提示协议）

```json
{
  "id": "p1",
  "code": "target_exists",
  "level": "warning",
  "title": "目标已存在同名会话",
  "message": "「微分方程通解纠错」在 199皓 下已存在，如何处理？",
  "options": [
    { "id": "overwrite", "label": "覆盖目标", "style": "danger" },
    { "id": "new", "label": "新建副本", "style": "primary" },
    { "id": "skip", "label": "跳过此会话", "style": "ghost" }
  ],
  "defaultOption": "new",
  "requiresInput": true,
  "blocking": true,
  "timeoutSec": 0,
  "data": { "sessionId": "…", "targetSessionId": "…" }
}
```

- 客户端不需要认识 `code`：按 `title/message/options` 渲染即可；`style` 只影响按钮样式。
- `blocking=true` 时任务进入 `awaiting_input`，用户选择前不继续；`blocking=false` 只是通知（记入 events）。
- 同一任务可连续弹多个 prompt；客户端按 `prompts[]` 队列逐个显示。

---

## 2. 端点总览（16 个核心 + 4 个辅助）

| # | 方法 | 路径 | 作用 |
| --- | --- | --- | --- |
| 1 | `GET` | `/api/v1/client/bootstrap` | 启动快照：api/身份/源/默认值/特性/限额/迁移矩阵 |
| 2 | `GET` | `/api/v1/client/sources` | 可切换账号列表（ETag） |
| 3 | `GET` | `/api/v1/client/identity` | 身份与头像（含 DS 账号头像） |
| 4 | `PUT` | `/api/v1/client/identity` | 选择/修改身份（本机名称头像、当前身份来源） |
| 5 | `GET` | `/api/v1/client/sessions` | **统一历史列表**（按 source，支持刷新/搜索/分页） |
| 6 | `GET` | `/api/v1/client/sessions/:source/:id` | 会话内容（消息 + 附件票据） |
| 7 | `GET` | `/api/v1/client/sessions/:source/:id/meta` | 会话详情（详情弹窗：名称/大小/来源/日期…） |
| 8 | `GET` | `/api/v1/client/models` | 按 source 的模型列表（不含 `ds-chat` 泄露） |
| 9 | `GET` | `/api/v1/client/balance` | 按 source 的余额（弹窗用多字段） |
| 10 | `POST` | `/api/v1/client/chat` | 统一发送（SSE 流；DS 源=直发官方不拼上下文） |
| 11 | `POST` | `/api/v1/client/attachments` | 统一上传附件（聊天/迁移复用） |
| 12 | `POST` | `/api/v1/client/jobs` | 创建任务（transfer/import/export/pull/compress） |
| 13 | `GET` | `/api/v1/client/jobs/:id` | 任务详情/进度/提示/事件（增量） |
| 14 | `POST` | `/api/v1/client/jobs/:id/inputs` | 回答提示（确认覆盖/新建/跳过等） |
| 15 | `POST` | `/api/v1/client/jobs/:id/cancel` | 取消任务 |
| 16 | `GET` | `/api/v1/client/storage` | 全 App 存储分析（含未知缓存） |
| ★ | `GET` | `/api/v1/client/events` | SSE：源/身份变化、任务进度、会话更新（可选，降级用轮询） |

> 另有两个「裸资源」：`GET /api/v1/client/avatar`（图片字节）、`GET /api/v1/client/jobs/:id/download`（导出/迁移产物下载）。它们不是 JSON，故不计入。

---

## 3. 端点明细

### 3.1 `GET /api/v1/client/bootstrap`

一次拿全启动所需（客户端首屏只发这一个请求）：

```json
{
  "api": {
    "version": 3,
    "minClient": 3,
    "features": {
      "sources": true, "multiDsAccounts": true, "sourceTags": true,
      "transfer": { "download": true, "upload": true, "replay": true },
      "jobs": true, "events": true, "avatars": true,
      "copyMode": true, "streaming": true, "dsChatModel": true
    },
    "deprecations": [{ "endpoint": "/api/v1/dsweb/library", "replace": "/api/v1/client/sessions?source=ds:…&refresh=auto", "removedIn": 4 }]
  },
  "identity": { "…": "见 1.2" },
  "sources": [ { "…": "见 1.1" } ],
  "defaults": {
    "source": "local",
    "autoRefreshOnSwitch": true,
    "copyMode": "auto",
    "transferPolicy": { "onConflict": "ask", "includeAttachments": true }
  },
  "limits": {
    "sessionsPageMax": 200,
    "messageMaxBytes": 262144,
    "attachmentMaxBytes": 26214400,
    "maxDsAccounts": 20
  },
  "transferMatrix": { "…": "见 6.1（也可单独取）" },
  "server": { "name": "中继名称", "version": "2.19.0", "time": 1796880000000 }
}
```

参数：`?include=sources,identity,matrix`（默认全含；`models/balance` 不塞进 bootstrap，避免首屏过大）。

### 3.2 `GET /api/v1/client/sources`

```json
{
  "sources": [ { "id": "local", "…": "…" }, { "id": "relay", "…": "…" }, { "id": "ds:dsa_6a79…", "label": "199皓", "…": "…" } ],
  "disabledCount": 1,
  "updatedAt": 1796880000000
}
```

- 带 `ETag`：`If-None-Match` 命中返回 `304`。
- 备注名变化 → `updatedAt` 与 ETag 变化；客户端切前台时拉一次即可，无需长轮询。
- 只有 `enabled=true` 的 DS 账号返回；`local`/`relay` 恒在。

### 3.3 `GET /api/v1/client/identity`

见 1.2。`PUT` 请求：

```json
{ "displayName": "皓", "avatarSource": "ds:dsa_6a79…" }
```

`avatarSource` 可为 `local|relay|ds:<id>`；只允许这三个来源，不允许上传任意图片（如需上传走 `/api/v1/client/attachments` 后给 id，另议）。

### 3.4 `GET /api/v1/client/sessions`

统一历史列表，**替代** `/web/chats`、`/api/v1/sync/sessions`、`/api/v1/dsweb/sessions|library`。

参数：

| 参数 | 说明 |
| --- | --- |
| `source` | 必填：`local` / `relay` / `ds:<id>` |
| `refresh` | `auto`（默认，服务端缓存超过 `maxAgeSec` 就向官方拉一次）/ `force` / `never` |
| `maxAgeSec` | 默认 60；切到 DS 源时客户端传 `refresh=force` 可实现「及时拉取」 |
| `q` | 标题搜索（服务端搜索）；DS 源会走官方**全文索引**（正文/思考都命中），返回 `searchScope:"official-fulltext"` 与 `snippet/matchCount` |
| `limit` / `cursor` | 分页；`limit<=200` |
| `refresh` | `auto`（默认）/`force`/`never`；DS 源只读快照，`force` 时后台全量刷新，不阻塞本次响应 |
| `include` | `meta,counts,source` 默认全含 |

> DS 列表采用「快照即时返回 + 后台全量刷新」：响应带 `stale` / `refreshing` / `partial` 标记；同一账号的会话按 id 去重，不会因为增量拼接出现重复或错误排序。

响应：

```json
{
  "source": "ds:dsa_6a79…",
  "sourceLabel": "199皓",
  "sourceKind": "ds",
  "refreshedAt": 1796880000000,
  "stale": false,
  "total": 1638,
  "sessions": [
    {
      "id": "uuid-or-official-id",
      "title": "一辩稿左右脑互搏",
      "source": "ds:dsa_6a79…",
      "sourceKind": "ds",
      "sourceLabel": "199皓",
      "createdAt": 1796…, "updatedAt": 1796…,
      "size": 12388,
      "messageCount": 6,
      "attachmentCount": 1,
      "pinned": false,
      "imported": false,
      "link": { "source": "ds:dsa_6a79…", "remoteId": "…" },
      "capabilities": { "read": true, "transfer": true, "delete": false, "rename": false }
    }
  ],
  "nextCursor": "opaque"
}
```

- **来源标记**：客户端直接用列表项的 `sourceLabel/sourceKind` 渲染「本地 / 199皓 / API」徽标（服务端已按备注名返回，备注名变了自动跟着变）。
- DS 源 `refresh=force` 时，服务端先向官方拉一份列表再返回（对应「切换后服务端需要及时拉取一份」）；拉取失败不阻断，返回 `stale=true` + 缓存。
- 分源隔离：`source=local` 只返回本地体系；`source=ds:*` 只返回该官方账号；互不掺混。

### 3.5 `GET /api/v1/client/sessions/:source/:id`

```json
{
  "session": { "…": "同上 session 对象" },
  "messages": [
    {
      "id": "m_1", "parentId": null, "role": "user",
      "content": "用户输入原文", "thinking": "", "blocks": [],
      "createdAt": 1796…, "status": "done",
      "files": [
        { "id": "file_…", "name": "IMG.jpg", "mime": "image/webp", "size": 82414,
          "isImage": true, "archived": true,
          "url": "/api/v1/files/content?file_id=…&p=…&t=…&ty=i" }
      ]
    }
  ],
  "truncated": false
}
```

- `:source` 用路径参数便于缓存与日志：`/api/v1/client/sessions/local/<id>`、`/api/v1/client/sessions/ds:dsa_6a79…/<id>`（冒号在路径里合法，编码为 `%3A` 亦可）。
- 附件 `url` 是签名直链（客户端直接 `<img>`/下载）；未归档的给 `archived:false` 且无 `url`。

### 3.6 `GET /api/v1/client/sessions/:source/:id/meta`

详情弹窗专用（**不返回正文**，DS 源可向官方单条拉取）：

```json
{
  "id": "…",
  "title": "一辩稿左右脑互搏",
  "source": "ds:dsa_6a79…",
  "sourceLabel": "199皓",
  "sourceKind": "ds",
  "size": 12388,
  "sizeText": "12.1 KB",
  "messageCount": 6,
  "attachmentCount": 1,
  "attachmentBytes": 82414,
  "createdAt": 1796…,
  "updatedAt": 1796…,
  "imported": false,
  "link": { "source": "…", "remoteId": "…" },
  "transferHistory": [{ "from": "ds:…", "to": "local", "at": 1796…, "mode": "copy" }],
  "model": "deepseek-chat",
  "official": { "title": "…", "updatedAt": 1796… }
}
```

- 客户端在「…」菜单里点「详情」即调此接口；本地会话秒回，DS 会话由服务端按需拉取（首次可能 0.3–1s，带 `stale` 标记）。

### 3.7 `GET /api/v1/client/models?source=…`

```json
{
  "source": "relay",
  "models": [
    { "id": "deepseek-chat", "name": "DeepSeek Chat", "context": 65536, "type": "chat", "available": true },
    { "id": "deepseek-reasoner", "name": "DeepSeek Reasoner", "context": 65536, "type": "chat", "available": true }
  ],
  "dsChat": null
}
```

- `source=ds:*` 时返回 `dsChat: { id: "ds-chat", name: "DS 网页对话", onlyIn: "ds" }`，`models` 可为空数组。
- **`ds-chat` 不出现在 `local` / `relay` 的 `models` 列表**；若客户端在非 ds 源用 `ds-chat` 调 `/chat`，服务端返回 `409 model_not_allowed_for_source`（对应「该模型仅支持切换账号后调用」）。
- 模型列表同样带 ETag。

### 3.8 `GET /api/v1/client/balance?source=…&refresh=1`

```json
{
  "source": "relay",
  "available": true,
  "currency": "CNY",
  "summary": "API ¥8.29 · DSH ¥120.00",
  "fields": [
    { "key": "api_total_CNY", "label": "API 余额（CNY）", "value": "8.29", "unit": "元" },
    { "key": "account_up:xxxx_CNY", "label": "官方 API（API）", "value": "8.29", "unit": "元" },
    { "key": "dsh_total_CNY", "label": "DSH 余额（CNY）", "value": "120.00", "unit": "元" },
    { "key": "account_dsh:yyyy_CNY", "label": "199皓（DSH）", "value": "120.00", "unit": "元" }
  ],
  "accounts": [
    { "id": "up:xxxx", "name": "官方 API", "kind": "upstream", "group": "api", "currency": "CNY", "balance": 8.29 },
    { "id": "dsh:yyyy", "name": "199皓", "kind": "dsh", "group": "dsh", "currency": "CNY", "balance": 120, "bonus": 0 }
  ],
  "fetchedAt": 1796880000000,
  "stale": false,
  "refreshable": true,
  "note": "数据来自 API 上游与 DSH 账号"
}
```

- 分类展示：`fields` 先给「API 余额」小计与各 API 账号，再给「DSH 余额」小计与各 DSH 账号；`accounts` 保留完整明细（`group=api|dsh`）。
- 只对 `relay` 返回 `available:true`；`ds:*` 通常 `available:false`（官方没有公开余额接口），客户端隐藏该卡片。
- 第三方网关能否查余额取决于它是否实现 `<base>/user/balance`（按 DeepSeek 兼容格式返回）；不支持的网关会返回该账号的 `note` 错误，不影响其它账号。
- 多字段专供弹窗（对应「点用户头像右边 … 显示完整余额」），侧边栏只显示 `summary`。

### 3.9 `POST /api/v1/client/chat`

统一发送。**DS 源 = 套壳直发官方，原模原样发送用户内容，不携带任何本地上下文**（解决「每次发送都带大量上下文」）。

请求：

```json
{
  "source": "ds:dsa_6a79…",
  "sessionId": null,
  "model": "ds-chat",
  "copyMode": "auto",
  "stream": true,
  "messages": [
    { "role": "user", "content": "帮我看看这道题", "attachments": ["att_ab12"] }
  ]
}
```

字段：

| 字段 | 说明 |
| --- | --- |
| `source` | 必填；`local`/`relay`/`ds:<id>` |
| `sessionId` | 已有会话则传；`null` 表示新建（DS 源会创建官方会话） |
| `model` | `local/relay` 必填；`ds` 源固定 `ds-chat`（也接受省略） |
| `copyMode` | `auto`（默认）/`on`/`off`：套壳模式下客户端可开启中继的「copy（抄写）」以节省带宽、减少请求 |
| `search` | DS 源联网搜索开关；也接受 `webSearch` / `web_search` / `search_enabled` / `tools[].type=search` |
| `stream` | `true` 返回 SSE；`false` 返回一次性 JSON（便于简单客户端） |
| `messages` | 本轮要发送的消息（通常只有一条 user；重放迁移会多次调用但走 job） |
| `attachments` | 先调 `POST /attachments` 得到 id，再引用 |

SSE 事件（`Content-Type: text/event-stream`）：

```text
event: meta
data: {"sessionId":"s_…","source":"ds:dsa_6a79…","model":"ds-chat","createdAt":1796…}

event: delta
data: {"text":"有，不过"}

event: thinking
data: {"text":"用户问的是…"}

event: search
data: {"type":"search","query":"DeepSeek 余额","results":[{"title":"…","url":"https://…","snippet":"…"}]}

event: done
data: {"sessionId":"s_…","messageId":"m_2","title":"一辩稿左右脑互搏","usage":null,"contextPolicy":"none","search":true,"searches":[…]}

event: error
data: {"code":"ds_rate_limited","message":"官方限流，请稍后再试","retryable":true,"retryAfterMs":3000}
```

非流式响应：`{"sessionId","messageId","content","thinking","search","searches","title"}`。

- DS 源开启联网搜索时，`search` 事件与 `done.searches` 会带上查询词与来源（`type` 为 `search` / `image_search` / `tool_open`）；会话详情里的 assistant `blocks` 也会保留同样的搜索块。
- DS 源会话详情现在会按需把官方附件下载归档并返回本地 `url`（`archived=true`），客户端可直接渲染/下载；不再返回空 attachments。

**上下文策略（服务端实现要求）**：

| source | 上下文来源 | 说明 |
| --- | --- | --- |
| `ds:<id>` | 官方会话自身 | 请求只带本轮用户内容 + 附件；历史由 ds 官方维护。`contextPolicy="none"` |
| `relay` | 中继会话库 | 服务端按 `sessionId` 取 relay 源历史拼上下文，**绝不混入 local/ds** |
| `local` | 客户端当前会话 | 兼容旧行为；客户端自己决定上下文 |

### 3.9.1 `POST /api/v1/client/sessions/:source/:id/regenerate`（重新生成回答）

不新增用户消息，针对指定回答重新请求，并把旧回答保留为版本。

请求：`{ "messageId": "可选，默认最后一条回答", "search": true, "thinking": true, "model": "可选" }`

- `source=relay`：服务端用该会话当前分支提问重新请求 API/DSH 上游；不会追加重复用户消息。
- `source=ds:<id>`：调用官方 `/api/v0/chat/regenerate`（`chat_message_id`/`parent_message_id`），官方历史保留旧分支；服务端把重生成前后的内容都放进 `message.versions`。
- 响应为 SSE：`meta` / `delta` / `thinking` / `search` / `done`；`done` 额外带 `versionId` 与 `versions`（版本数）。
- 会话详情里的 assistant message 可能带：
  ```json
  { "activeVersionId": "v_xxx", "versions": [{ "id": "v_old", "blocks": [], "thinking": "", "createdAt": 0 }] }
  ```
  客户端可把 `versions` 展开成同一提问下的兄弟消息（本地已有 `branches.ts` 模型），实现“重新生成前后内容切换”。
- 切换版本后调用 `POST /client/sessions/:source/:id/actions { action:'selectVersion', messageId, versionId }` 持久化选中项；DS 继续对话时应把选中的消息 id 作为 `parentMessageId` 传回 `/chat`，服务端会映射成官方 `message_id`。
- API 源的联网搜索：`search:true` 时服务端会向上游注入 `deepseek_read_url` + `deepseek_web_search` 工具（仅官方/DSH 上游）；第三方网关不保证支持。

### 3.10 `POST /api/v1/client/attachments`

`multipart/form-data`：字段 `file`，可选 `name` / `mime` / `sourceHint`。

```json
{ "id": "att_ab12", "name": "IMG_2026.jpg", "mime": "image/jpeg", "size": 82414,
  "isImage": true, "url": "/api/v1/files/content?…", "expiresAt": 1796… }
```

- 返回的 `id` 可被 `/chat` 和迁移 `jobs` 引用；DS 源发送时由服务端再上传到官方（客户端无感）。
- 超过 `limits.attachmentMaxBytes` 返回 413。

### 3.10.1 `POST /api/v1/client/sessions/import`（客户端推送会话到服务器源）

把本机聊天 / 本机 DS 账号的会话推送到服务器 API 源（`relay`）或服务器本地（`local`）。**附件必须先用 `POST /attachments` 上传**，这里只接受属于当前用户的 `file_…` id，不接受任意 URL/路径。

请求：

```json
{
  "source": "relay",
  "onConflict": "skip",
  "sessions": [
    {
      "id": "client_sess_12345",
      "title": "导入测试会话",
      "createdAt": 1796977000000,
      "updatedAt": 1796977100000,
      "pinned": false,
      "messages": [
        {
          "id": "m_user_123456",
          "role": "user",
          "content": "请看我上传的图片",
          "createdAt": 1796977000000,
          "files": [{ "id": "file_ec8fc87bb792479e", "name": "测试图片.png" }]
        },
        {
          "id": "m_asst_123456",
          "role": "assistant",
          "createdAt": 1796977100000,
          "blocks": [
            { "type": "thinking", "text": "收到图片" },
            { "type": "text", "text": "图片已收到。" }
          ]
        }
      ]
    }
  ]
}
```

- 单次最多 40 个会话；`source` 只支持 `relay` / `local`；`onConflict` 为 `skip`（默认）/`overwrite`/`new`。
- 服务端按 `link_source=client-push + link_remote_id=<客户端会话 id>` 做幂等：
  - `skip`：已推送过直接跳过；
  - `overwrite`：更新同一条服务器会话；
  - `new`：只在客户端 id 与服务器已有**无关联**会话冲突时生成新 id；已推送过的仍跳过，避免重试产生重复。
- 附件只保留服务器元数据（`id/name/mime/size/kind`），未上传/已删除的附件会计入 `missingFiles`，会话本身仍导入。
- 响应：

```json
{
  "source": "relay",
  "onConflict": "skip",
  "created": 1, "updated": 0, "skipped": 0, "failed": 0,
  "results": [
    { "clientId": "client_sess_12345", "id": "client_sess_12345", "status": "created", "error": "", "missingFiles": 0 }
  ]
}
```

客户端流程：逐条/分批上传附件 → 用返回的 `file_…` 替换 `files[].id` → 分批 POST 本接口 → 刷新 `source=relay` 列表。本地 DS 账号的官方附件如果本机没有字节，需先通过 DS 账号下载后作为普通文件上传；否则只能传正文。

### 3.11 `POST /api/v1/client/jobs`（统一任务创建）

请求（按 `kind` 区分）：

```json
// 迁移 / 复制
{
  "kind": "transfer",
  "from": { "source": "ds:dsa_6a79…", "sessionIds": ["…"], "all": false },
  "to":   { "source": "local" },
  "mode": "copy",
  "policy": { "onConflict": "ask", "includeAttachments": true, "preserveTimestamps": true }
}

// 导入本地历史（zip）
{ "kind": "import", "target": { "source": "local" },
  "options": { "tagSource": "auto", "onConflict": "ask" } }

// 导出本地历史
{ "kind": "export", "scope": { "source": "local", "sessionIds": null },
  "format": "deepseek-zip | ndjson" }

// 刷新 DS 列表 / 补齐附件
{ "kind": "pull", "source": "ds:dsa_6a79…", "scope": "list | attachments | all" }

// 附件压缩（维护）
{ "kind": "compress", "preset": "balanced", "speed": "normal" }
```

响应 `202`：`{ "job": { …Job… } }`。`import` 额外给上传通道：

```json
{ "job": { "id": "job_…", "kind": "import", "status": "awaiting_upload" },
  "upload": { "method": "PUT", "url": "/api/v1/client/jobs/job_…/upload", "maxBytes": 4294967296, "contentType": "application/zip" } }
```

`export` 完成后 `result.downloadUrl` 与 `actions.download=true`；`GET /jobs/:id/download` 流式下载。

**迁移先规划再执行**：`kind=transfer` 创建后服务端立即做规划（匹配标题/官方 id、统计数量、检测冲突），`status=awaiting_input` 时返回 `plan`：

```json
{
  "from": { "source": "ds:dsa_6a79…", "label": "199皓" },
  "to": { "source": "local", "label": "本地" },
  "mode": "replay | download | upload | unsupported",
  "estimated": { "sessions": 1, "messages": 6, "attachments": 1, "bytes": 90602, "seconds": 18, "costWarn": "重放会消耗 DS 额度" },
  "sessions": [
    { "id": "…", "title": "一辩稿左右脑互搏", "action": "create",
      "conflict": { "by": "title", "targetSessionId": "…" } }
  ],
  "prompts": [ { "…": "见 1.5" } ]
}
```

### 3.12 `GET /api/v1/client/jobs/:id`

参数：`afterSeq`（默认 0，只回增量事件）、`include`=`plan,result,events`。

```json
{
  "job": { "…": "完整 Job" },
  "events": [ { "seq": 13, "at": 1796…, "level": "info", "code": "transfer.session", "message": "正在迁移：一辩稿左右脑互搏 (3/10)", "data": { "done": 3 } } ],
  "lastSeq": 13
}
```

进度示例：`progress.done/total` 是**消息条数**（逐条重放/上传），`percent` 供进度条；`phase` 供文案。

### 3.13 `POST /api/v1/client/jobs/:id/inputs`

```json
{ "inputs": [ { "promptId": "p1", "optionId": "overwrite" } ], "applyToAll": false }
```

- 支持一次回答多个 prompt；`applyToAll` 表示同类冲突后续不再问。
- 任务恢复运行并返回 `202 { job }`；若仍有阻塞 prompt，`status` 仍为 `awaiting_input`。

### 3.14 `POST /api/v1/client/jobs/:id/cancel`

`202 { job }`；已完成的不可取消（`409 job_finished`）。取消后 `result` 给出已完成数量，支持后续重新发起（幂等：同 spec 的 `Idempotency-Key` 复用上次结果）。

### 3.15 `GET /api/v1/client/storage`

全 App 占用分析（对应「分析存储占用要分析整个 app，出现未知大批缓存」）：

```json
{
  "total": 536870912,
  "breakdown": [
    { "key": "sessions", "label": "聊天正文", "bytes": 214748364, "files": 1638 },
    { "key": "attachments", "label": "附件原件", "bytes": 268435456, "files": 905, "refs": 926 },
    { "key": "backups", "label": "备份副本", "bytes": 31457280, "files": 12 },
    { "key": "cache", "label": "缓存/未归类", "bytes": 20971520, "files": 38,
      "items": [
        { "path": "data/tmp", "bytes": 12582912, "hint": "压缩临时文件，可清理" },
        { "path": "data/logs", "bytes": 4194304, "hint": "运行日志，可清理" }
      ] },
    { "key": "db", "label": "数据库", "bytes": 16027648, "files": 1 }
  ],
  "unknown": [ { "path": "data/xxx", "bytes": 1024, "hint": "未识别的文件/目录" } ],
  "reclaimable": { "bytes": 16777216, "items": ["tmp", "logs"] },
  "scannedAt": 1796…
}
```

- 客户端只渲染列表；「清理」动作后续可加 `POST /api/v1/client/storage/gc`（本期不做，先只读）。
- 服务端必须扫**整个 data 目录 + 已知缓存 + 临时区**，未识别项进 `unknown`（解决"未知大批缓存"）。忽略 `backups` 与 `blobs` 的重复计数（按物理字节 + 引用数分列）。

### 3.16 `GET /api/v1/client/events`（SSE，可选）

```text
event: source.updated    data: {"updatedAt":1796…,"etag":"…"}
event: identity.updated  data: {"…": "identity"}
event: job.progress      data: {"jobId":"job_…","percent":42,"status":"running"}
event: session.updated   data: {"source":"local","id":"…","rev":13}
event: heartbeat         data: {"at":1796…}
```

- 客户端可完全不用，改为 `GET /sources` + `GET /jobs/:id` 轮询；但推荐用事件做「备注名改了立即更新侧边栏」「任务进度」。
- 断线重连带 `Last-Event-ID`，服务端补发最近 100 条。

---

## 4. 侧边栏与切换交互（对应客户端要求）

1. 搜索框下方一行：`本地 | 中继名称 · API | 199皓 | …`（`sources` 顺序渲染，`shortLabel` 已截断）。
   - 一行显示不下时横向滚动（客户端自行处理，服务端保证 `shortLabel<=6 个字符`）。
2. 切到 `local`：模型列表 = 本地模型 + `/models?source=relay` 可选项（按客户端设置可见性）；余额/API Key 卡片可见；身份设置可用。
3. 切到 `relay` 或 `ds:*`：
   - 调 `GET /sessions?source=…&refresh=force` 拉列表；
   - 调 `GET /models?source=…` 换模型列表；
   - 侧边栏余额**不直接显示**，只显示 `identity.avatarUrl + displayName`；点右侧「…」弹出余额弹窗（数据来自 `GET /balance?source=relay`，多字段展示，点 X/空白关闭、带进出动画——纯客户端）；
   - 设置-用户信息禁用；身份修改只在本地可用。
4. 会话列表项来源徽标：`sourceKind=local` → 「本地」；`sourceKind=relay` → 「API」；`sourceKind=ds` → `sourceLabel`（备注名）。备注名变更后 `events.source.updated` 或下次 `sources` 刷新即更新。
5. 会话「…」菜单：`详情`（调 `/meta`）+ `迁移/复制`（弹迁移向导：选目标 source → 调 `POST /jobs` → 依 `plan`/`prompts` 显示确认界面 → 进度条）。
6. 「始终同步最新消息」固定开启（服务端 `defaults.autoRefreshOnSwitch=true`），客户端不再展示该开关；每次切换 source 自动 `refresh=force` 拉列表。
7. 「拉取全部对话到本地」改为选择来源（`local` 不需要；`relay`/`ds:*` 走 `POST /jobs {kind:'pull', scope:'all'}`）；「导出/导入」仅针对本地（`jobs kind=export/import` 且 source=local）。
8. 按钮位置等属客户端 UI，不在接口范围。

---

## 5. 发送与上下文（核心问题的接口化）

| 场景 | 接口 | 上下文 |
| --- | --- | --- |
| 本地对话 | `/chat {source:'local'}` | 客户端自己带上下文（与原行为一致） |
| 中继 API 对话 | `/chat {source:'relay', sessionId}` | 服务端按 relay 会话库拼，绝不混 local/ds |
| DS 账号对话 | `/chat {source:'ds:<id>', sessionId?}` | **只发本轮用户内容 + 附件**，官方会话自己维护上下文 |

- 客户端切到 DS 源后，等同于「套壳网页对话」：发送内容即用户输入，不再在 message 里塞历史（解决"我发送的内容带了大量上下文"）。
- `copyMode` 仍由服务端支持：`auto` 时 DS 源开启抄写（把官方生成的回复写回中继归档，供列表/导出使用），减少重复请求与带宽；`off` 时不抄写。
- **DS 历史不参与本地模型的上下文**：`/models?source=local` 不返回 ds 模型，`/chat source=local` 也读不到 ds 会话（403 `source_scope_violation`）。

---

## 6. 迁移 / 复制

### 6.1 迁移矩阵（服务端下发，客户端据此显示可用项）

```json
{
  "matrix": [
    { "from": "local", "to": "relay", "mode": "upload",   "supported": true,  "clientWork": true },
    { "from": "relay", "to": "local", "mode": "download", "supported": true,  "clientWork": true },
    { "from": "ds",    "to": "local", "mode": "download", "supported": true,  "clientWork": true },
    { "from": "ds",    "to": "relay", "mode": "download", "supported": true,  "clientWork": true },
    { "from": "relay", "to": "ds",    "mode": "replay",   "supported": true,  "clientWork": false, "warnings": ["重放会消耗 DS 额度", "生成内容可能与原回复有出入"] },
    { "from": "ds",    "to": "ds",    "mode": "replay",   "supported": true,  "clientWork": false, "warnings": ["需要逐条重发，耗时较长", "会消耗额度"] },
    { "from": "local", "to": "ds",    "mode": "replay",   "supported": true,  "clientWork": false, "experimental": true, "warnings": ["无法逆向上传官方历史，只能逐条重发用户内容", "助手回复会重新生成，可能与原内容不同", "会消耗额度"] },
    { "from": "local", "to": "local", "supported": false }
  ]
}
```

- `clientWork=true`：客户端可直接下载/上传（对应「本地→API 直接上传」「API→本地直接下载」）；
- `mode=replay`：**只能服务端做**，客户端只显示 `prompts` 与进度；
- 同名/同 id 冲突：规划阶段用 `title` 或 `link.remoteId` 匹配，命中则 `conflict`，由 prompt 让用户选 `overwrite/new/skip`（对应"覆盖/更新提示"）。

### 6.2 迁移流程（客户端视角）

```text
1) 用户在会话「…」→ 迁移/复制
2) 客户端弹目标选择（来自 sources + matrix）
3) POST /client/jobs {kind:'transfer', from, to, mode, policy}
4) 202 → job.status=awaiting_input（有 prompt）或 running
5) 有 prompt：按 title/message/options 渲染确认框 → POST /jobs/:id/inputs
6) 轮询 GET /jobs/:id?afterSeq → 进度条（percent/done/total/phase）
7) done：读取 result（created/updated/skipped/failed/sessionIdMap）
8) 失败：result.errors[] 显示；可 重新发起（Idempotency-Key 幂等）
```

### 6.3 各方向的数据流

| 方向 | 服务端做什么 | 容量/耗时提示 |
| --- | --- | --- |
| 本地 → relay | 客户端上传会话 payload → 中继落 relay 源库 | 秒级 |
| relay → 本地 | 客户端下载 relay 会话 + 附件票据 | 秒级 |
| ds → local / ds → relay | 从已归档的官方会话复制（含附件） | 秒级（无需调官方） |
| relay → ds | 服务端逐条把 relay 里的**用户消息**重放给官方会话（新会话），附件重新上传；助手回复由官方重新生成 | 每会话 10–60s，消耗额度 |
| ds → ds | 服务端逐条把源账号的**用户消息**重放给目标账号（新会话），附件重新上传 | 同上，最慢 |
| local → ds | 同上（实验性；只重放用户消息，回复重新生成） | 同上 |

> 服务端重放限制：只重放 `role=user` 的消息（官方不允许伪造助手消息）；每条之间做限速与重试；失败保留断点，可续跑。

---

## 7. 导入 / 导出 / 存储 / 备份

### 7.1 导入（仅本地）
- `POST /jobs {kind:'import', target:{source:'local'}, options:{tagSource:'auto'}}`
- `PUT /jobs/:id/upload`（zip 二进制）
- 规划时**匹配官方历史**：若导入会话与某 `ds:<id>` 会话 `link.remoteId` 相同或标题完全一致，则
  - 默认 `tagSource:'auto'` → 该会话 `source` 标为 `ds:<id>`（优先标记为 ds 账号），并写 `link`；
  - 冲突时发 prompt（覆盖/保留本地/新建副本）。
- 结果：`result.imported/updated/skipped/matchedDs`。

### 7.2 导出（仅本地）
- `POST /jobs {kind:'export', scope:{source:'local'}, format:'deepseek-zip'}`
- 完成后 `result.downloadUrl`、`GET /jobs/:id/download` 下载。
- 不再提供「导出所有历史对话（含官方副本）」的旧语义；官方副本可另行导出（后续 `source=ds:*` 的 export，本期先不开放）。

### 7.3 存储
- 只读 `GET /storage`（第 3.15 节）；本期不提供分源清理。

### 7.4 备份
- 明确**不拆分**：备份仍是全量（数据库 + 附件 + 设置），`/api/v1/backups/*` 不变；文档与客户端文案保持"全量备份"。

---

## 8. 错误码（枚举）

| code | HTTP | 含义 | 客户端动作 |
| --- | --- | --- | --- |
| `unauthorized` | 401 | 令牌无效/过期 | 重新登录 |
| `forbidden` | 403 | 权限不足 | 提示 |
| `not_found` | 404 | 资源不存在 | 提示/刷新列表 |
| `source_unavailable` | 409 | 该源当前不可用（DS 令牌失效等） | 显示 `actions`（重新登录） |
| `source_disabled` | 409 | 账号已被关闭 | 从侧边栏移除并刷新 sources |
| `source_scope_violation` | 403 | 跨源访问/上下文混用 | 客户端 bug，提示 |
| `model_not_allowed_for_source` | 409 | 非 DS 源用了 ds-chat | 切到 DS 源或换模型 |
| `transfer_unsupported` | 409 | 矩阵不支持 | 隐藏入口 |
| `conflict` | 409 | 迁移/导入冲突（通常已被 prompt 处理） | 读 prompt |
| `job_busy` | 409 | 同类任务已在跑 | 接续已有 job |
| `job_finished` | 409 | 任务已结束，不能取消 | 提示 |
| `awaiting_input` | 409 | 需要先回答 prompt | 渲染 prompt |
| `rate_limited` | 429 | 官方/上游限流 | 按 `retryAfterMs` 退避 |
| `payload_too_large` | 413 | 附件/正文超限 | 提示 |
| `unsupported_format` | 415 | 导入格式不支持 | 提示 |
| `internal_error` | 500 | 服务端异常 | 允许重试 |

统一信封里的 `error.retryable` 与 `error.retryAfterMs` 优先于客户端猜测。

---

## 9. 合并与兼容（86 → 16）

### 9.1 合并策略

| 旧接口（客户端曾用） | v3 替代 |
| --- | --- |
| `/api/v1/relay/info` | `GET /client/bootstrap`（`relay/info` 保留只读兼容） |
| `/api/v1/sync/sessions`、`/api/v1/sync/state` | `GET /client/sessions?source=local`（服务端内部仍用 sync 落库） |
| `/api/v1/sync/sessions/:id` | `GET /client/sessions/local/:id` |
| `/api/v1/web/chats*` | 客户端不再调用；本地列表 = `sessions?source=local`，详情/元信息同理 |
| `/api/v1/dsweb/sessions`、`/library` | `GET /client/sessions?source=ds:<id>&refresh=auto/force` |
| `/api/v1/dsweb/pull`、`/pull/:jobId` | `POST /client/jobs {kind:'pull', scope:'list'}` + `GET /client/jobs/:id` |
| `/api/v1/dsweb/backfill`、`/attachments` | `POST /client/jobs {kind:'pull', scope:'attachments'}`（统计并入 job.result） |
| `/api/v1/files/attachments`（附件页） | 保持不变（WebUI 用）；App 附件管理可后续迁移 |
| `/web/import` | `POST /client/jobs {kind:'import'}` + `PUT /jobs/:id/upload` |
| `/api/v1/export/deepseek.zip` | `POST /client/jobs {kind:'export'}` + `/jobs/:id/download` |
| `/api/v1/storage` | `GET /client/storage`（增强：cache/unknown 分类） |
| `/api/v1/dsweb/accounts` 等管理接口 | 保留为管理员/WebUI 接口；App 只读 `GET /client/sources` |
| `/api/v1/dsweb/voice/*` | **不变**（语音服务不受本次调整影响） |
| `/api/v1/backups/*` | **不变**（全量备份，不拆分） |

### 9.2 版本与演进

- 路径固定 `/api/v1/client/*`；破坏性变更才升 `/api/v2/client/*`。
- 响应只增字段、不删字段；枚举值可扩展，客户端需忽略未知值。
- `bootstrap.api.deprecations` 告知客户端哪些旧接口将移除（如 4.0 移除 `/dsweb/library`）。
- 客户端在 `User-Agent` 或 `X-Relay-Client` 里报版本，服务端可做差异化开关（可选）。
- 所有 GET 支持 `ETag/If-None-Match`（sources/identity/models/balance/sessions 列表）。

---

## 10. 需求 → 接口映射（对照表）

| 你的要求 | 接口/字段 |
| --- | --- |
| App 得知可切换账号（本地/ds账号1/ds账号2…） | `GET /client/sources`（`enabled` 过滤）+ `bootstrap.sources` |
| 拉本地列表 / 官方列表 | `GET /client/sessions?source=local` / `?source=ds:<id>` |
| 切换后服务端及时拉一份 | `refresh=auto|force` + `refreshedAt/stale` |
| 侧边栏会话来源标记（本地/备注名，备注改后同步） | session.`sourceKind/sourceLabel` + `sources.srcLabel` + `events.source.updated` |
| 「…」→ 详情（名称/大小/来源/更新日期） | `GET /client/sessions/:source/:id/meta` |
| 导入与官方重合的会话优先标为 ds 账号 | import job 规划匹配 `remoteId`/标题 → `tagSource:'auto'`，结果 `matchedDs` |
| DS 历史与本地分开、互不干涉 | source 模型 + `source_scope_violation` 隔离 |
| 支持 ds→本地迁移，不支持本地直传 ds（只能实验性重放） | 迁移矩阵 `download` vs `replay` + `experimental` 警告 |
| 迁移/复制（本地↔中继↔DS，含附件） | `POST /client/jobs {kind:'transfer'}` + `plan/prompts/progress` |
| 迁移可能弹确认/覆盖提示 | `prompts[]` + `POST /jobs/:id/inputs` |
| 迁移耗时有进度条 | `progress {done,total,percent,etaSec}` |
| 前端切换界面放在「会话管理-全部」，搜索框下方 | 纯客户端；数据来自 `/sources` |
| 切到 DS 后对话=套壳直发官方，原样发送 | `POST /client/chat {source:'ds:…'}`，`contextPolicy=none` |
| copy 模式仍开启，省带宽/防黑名单 | `chat.copyMode`（auto/on/off） |
| 语音模式不变 | `/api/v1/dsweb/voice/*` 不变 |
| 服务调度（反代）DS 账号改为启用开关，禁用的不出现在侧边栏 | 服务端 `ds_accounts.enabled` + `sources` 只返 enabled |
| 备份全量、不拆分 | `/api/v1/backups/*` 不变，文档明示 |
| 不再把 ds-chat 模型给客户端（仅切到 ds 后可用） | `/client/models` 过滤 + `model_not_allowed_for_source` |
| 支持获取 DS 账号头像 | `GET /client/avatar?source=ds:<id>`（服务端代理+缓存）+ `identity.dsAccounts[].avatarUrl` |
| 返回用户昵称/头像 | `identity` 对象（localUser/relay/dsAccounts/effective） |
| 余额多值弹窗 | `GET /client/balance`（`summary` + `fields[]`） |
| 存储占用分析全 App、发现未知缓存 | `GET /client/storage`（cache/unknown 分类） |
| 导入/导出按钮只针对本地 | `jobs kind=import/export` 固定 `source=local` |
| 始终同步最新消息默认开、删选项 | `defaults.autoRefreshOnSwitch=true`（客户端不再显示开关） |

---

## 11. 服务端实现清单（按阶段）

**数据模型**
- `sessions` 增加 `source`（`local|relay|ds:<accountId>`）、`origin`（`local|pull|import|transfer`）、`link_source/link_remote_id`；旧数据迁移为 `source='local'`（或按来源推断）。
- 新表 `session_links`（跨源对应关系）、`avatars`（头像缓存 + 版本）、`jobs`（任务持久化）、`ds_accounts.enabled`（默认开启）。
- 迁移时不复制附件：跨源引用本地 blob（内容寻址天然去重）。

**API 层**
- P0（只读）：`bootstrap/sources/identity/avatar/sessions(list,detail,meta)/models/balance/events`；DS 头像抓取与缓存。
- P1（写）：`chat`（三源统一 + SSE + copyMode）、`attachments`。
- P2（任务）：`jobs` 框架（持久化/进度/事件/prompt/取消/续跑）+ `transfer` 规划与执行（download/upload/replay）+ 冲突匹配。
- P3：`import/export` job、导入匹配打标、`storage` 全盘扫描、`sources` 的启用开关联动。
- P4：老接口标记弃用、`API.md/API-INDEX.md` 迁移说明、客户端联调工具（`docs/client-api-v3.json` 可直接生成 mock）。

**兼容**
- 旧客户端继续走旧接口（行为不变）；新客户端只认 v3；`bootstrap.api.version` 协商。

---

## 12. 待确认的默认值（已按推荐值写进接口）

1. DS 头像来源：优先官方资料接口；失败用首字母占位图（服务端统一生成），不阻塞登录。
2. `ds → local` / `ds → relay` 迁移默认**复制**（保留官方原会话）；`local/relay → ds` 必须**新建官方会话**，不修改已有官方会话。
3. 迁移默认 `includeAttachments=true`、`preserveTimestamps=true`、冲突 `ask`。
4. `local → ds` 标记 `experimental:true`，需用户二次确认（prompt 已内置）。
5. 备份维持全量；存储分析本期只读，不提供分源清理。
6. 语音服务、`/api/v1/backups/*`、管理端 WebUI 接口不在本次合并范围内。

---

> 机器可读清单：`docs/client-api-v3.json`（端点/参数/响应示例/枚举/错误码/迁移矩阵），客户端 AI 可直接按它生成请求层与类型定义。