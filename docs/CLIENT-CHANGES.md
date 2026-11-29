# 客户端对接改动清单（中继 v2.2.0 → ds_web 客户端）

> 结论先说：**必改项为零。** 现有客户端可以原样跑在新服务端上，四项新增能力全部是可选增强。
> 本文把可选项拆到文件、函数、行号，并给出可直接粘贴的代码片段。

- 服务端版本：`2.2.0`（`GET /api/v1/relay/info` 可查 `version` 与 `capabilities`）
- 客户端仓库：`D:/zh/ds_web/web`
- 相关能力开关：
  ```json
  {
    "streamResume": true,
    "files": true
  }
  ```

---

## 0. 现状核实：为什么不用改

我读了客户端现有实现，确认了三点：

1. **未知 SSE 事件会被静默丢弃。**
   `services/api/parseEvent.ts` 的 `readMessageEvent()` 对不认识的 `type` 返回 `null`，
   `client.ts` 里 `for await` 循环遇到 `null` 只记一条 debug 日志。所以服务端新增的
   `relay_meta` / `relay_end` 控制帧**不会**让旧客户端报错或卡住。

2. **中继令牌与上游 Key 已经分离。**
   `services/api/auth.ts` 走中继时只加 `x-relay-token`，`Authorization` / `x-api-key`
   留给上游，服务端 `buildHeaders()` 也做了对应的剥离，两边一致。

3. **WebView 来源已默认放行。**
   服务端内置 `https://appassets.androidplatform.net`，无需再配 `RELAY_ALLOWED_ORIGINS`。

所以第 1 节之前你什么都不改，功能完全正常，只是用不上续推和跨设备附件。

---

## 1. 必改项：无

没有破坏性变更。以下旧行为全部保持：

| 契约 | 状态 |
| --- | --- |
| `POST /api/v1/auth/login` | 不变 |
| `GET /api/v1/relay/info` | 只增字段（`streamResume`、`files`） |
| `GET /api/v1/sync/state`、`/changes`、`/batch`、`PUT /sessions/:id` | 不变 |
| `ALL /api/v1/proxy/*` 路径与鉴权头 | 不变 |
| `x-relay-token` / `x-relay-dsh` / `x-relay-upstream` | 不变 |

唯一新增的错误码，只在**尝试吊销 WebUI 令牌**时出现，客户端不会触发：

```
400 webui_token_protected
```

---

## 2. 可选增强 A：SSE 断点续推（推荐，解决重复计费）

### 2.1 它解决什么问题

现在（未启用）：手机切后台、网络抖动、WebView 被系统回收 → 连接断开 → 上游生成被掐断或客户端重发 → **重复计费 + 回答残缺**。

启用后：上游在自己的生命周期里跑完，客户端重连只补发**游标之后**的帧，不重发请求、不重复计费。

### 2.2 服务端行为（已实测）

**首次请求**：带 `x-relay-stream-id`（8–64 位 `[A-Za-z0-9_-]`，可直接用 `crypto.randomUUID()`）。

响应帧序列：

```
event: relay_meta
data: {"requestId":"7f3a...","cursor":0,"resumed":false}

id: 1
event: message_start
data: {...}

id: 2
event: content_block_delta
data: {...}

...

id: 17
event: message_stop
data: {}

event: relay_end
data: {"requestId":"7f3a...","status":"done","finishReason":"end_turn","code":null}
```

要点：
- `relay_meta` / `relay_end` **不带 `id:`**，故意不污染浏览器的 `lastEventId`。
- 内容帧带**单调递增** `id`，从 1 开始。
- `relay_end.status` 取值 `done` / `error`；`error` 时 `code` 是错误码。

**重连**：同一个 `x-relay-stream-id` + `Last-Event-ID: <最后收到的 id>`。

- 命中缓冲 → 直接补发 `id > cursor` 的帧，**不碰上游**（实测 `upstream hits 1→1`）；
- 流不存在或超过 TTL（默认 30 分钟）→ `410 stream_expired`，此时应当作新请求重发；
- ⚠️ **只带 `x-relay-stream-id` 不带 `Last-Event-ID`，会被当成新流重新打上游**。重连必须两个都带。

### 2.3 客户端改动（3 处）

#### 改动 1：`services/api/client.ts` — 让 `streamMessage` 透出游标与控制帧

现状（约 234–314 行）：

```ts
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  ...
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
```

`readServerSentEvents` 其实**已经**返回了 `lastEventId`（`sse.ts` 第 13 行有该字段），
只是这里解构时丢掉了。改成：

```ts
export type StreamControl = {
  /** 本次可续推的流 id；服务端未启用时为 null */
  streamId: string | null
  /** 最后收到的帧 id，重连时作为 Last-Event-ID */
  cursor: number
  /** relay_end 的内容，正常/异常都有 */
  end?: { status: 'done' | 'error'; finishReason: string | null; code: string | null }
}

export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  control?: StreamControl,
  streamId?: string
): AsyncGenerator<MessageStreamEvent> {
  const kind = relayFor('chat') ? 'chat' : searchable ? 'search' : 'chat'
  const auth = await resolveAuth(kind, apiKey, 'anthropic', hasFile(body))
  const response = await request(`${auth.base ?? API_ORIGIN}${ANTHROPIC_PATH}/messages`, {
    method: 'POST',
    headers: {
      ...auth.headers,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      // 仅在走中继且调用方给了 id 时启用；直连时忽略
      ...(auth.base && streamId ? { 'x-relay-stream-id': streamId } : {}),
      ...(auth.base && streamId && control && control.cursor > 0
        ? { 'Last-Event-ID': String(control.cursor) }
        : {}),
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  ...
  for await (const { event: eventName, data, lastEventId } of readServerSentEvents(response.body, signal)) {
    // 1) 控制帧先拦掉，不要交给 readMessageEvent
    if (eventName === 'relay_meta') {
      if (control) {
        try {
          const meta = JSON.parse(data) as { requestId?: string }
          control.streamId = meta.requestId ?? streamId ?? null
        } catch { /* 忽略坏帧 */ }
      }
      continue
    }
    if (eventName === 'relay_end') {
      if (control) {
        try {
          control.end = JSON.parse(data)
        } catch { /* 忽略坏帧 */ }
      }
      continue
    }
    // 2) 记录游标：只要带 id 就是可回放的内容帧
    if (control && lastEventId && /^\d+$/.test(lastEventId)) {
      control.cursor = Number(lastEventId)
    }
    ...原有 payload 解析逻辑不变...
  }
```

> 注意：`lastEventId` 在 `sse.ts` 里是**累积的**（最近一次 `id:` 字段），
> 所以每帧读它都能拿到当前最新游标，不需要自己算。

#### 改动 2：`services/chat/store.ts` — 断线后按游标重连

现状（约 1107 行）：

```ts
const events = streamMessage(requestSettings.apiKey ?? '', payload, controller.signal)
for await (const event of events) { ... }
```

改成外层加一个重连循环（只重连，不重发请求体）：

```ts
const RESUME_LIMIT = 3
let control: StreamControl = { streamId: crypto.randomUUID().replace(/-/g, '').slice(0, 32), cursor: 0 }
let resumed = 0
let completed = false

for (;;) {
  try {
    const events = streamMessage(requestSettings.apiKey ?? '', payload, controller.signal, control, control.streamId!)
    for await (const event of events) {
      reply = applyEvent(reply, event, Date.now(), blockIndexes)
      if (event.type === 'message_stop') completed = true
      // ...原有 flush / title 逻辑不变...
    }
    // 流自然结束
    if (control.end?.status === 'error' && !completed) {
      throw new ApiError('stream', control.end.code ?? 'upstream_error')
    }
    break
  } catch (error) {
    if (controller.signal.aborted) throw error
    const resumable = error instanceof ApiError &&
      (error.kind === 'interrupted' || error.kind === 'network') &&
      control.streamId && resumed < RESUME_LIMIT
    if (!resumable) throw error
    resumed += 1
    log.warn('stream', '断线续推', { sessionId, attempt: resumed, cursor: control.cursor })
    await sleep(300 * resumed)   // 轻退避，避免立刻再撞
    continue
  }
}
```

关键点：
- **重连时不要重新准备附件、不要重新 `uploadAttachment`**，直接复用 `payload`。
- `410` 会以 `ApiError('http', ..., 410)` 抛出，此时 `resumable` 为 false，走原来的错误分支即可（或重新发起全新请求）。
- `crypto.randomUUID()` 在 WebView（Android 6+）可用；若担心兼容，用 `Math.random` 拼 32 位。

#### 改动 3（可选）：把 `streamId` 存进会话草稿

断网跨进程恢复（App 被杀）时，`control` 在内存里会丢。若想支持"重开 App 继续接"，把
`streamId` 和 `cursor` 写进 `sessionStorage`（不是 IndexedDB，避免与消息持久化混在一起），
在 `streamMessage` 前读回。**不做也不影响**正常的同进程重连。

### 2.4 验收方法

```bash
# 1) 起一个会慢速吐字的假上游，或在真机上用弱网
# 2) 对话中把手机切飞行模式 3 秒再恢复
# 3) 看服务端日志：
#    proxy.resume  { streamId: "...", cursor: 17, status: "inflight" }
# 4) 看 WebUI 概览的「请求总数」：应只 +1，不因重连翻倍
```

---

## 3. 可选增强 B：文件原件归档（推荐，解决换设备附件丢失）

### 3.1 它解决什么问题

现在附件只存在浏览器 IndexedDB；换设备、清缓存、重装 App 后，历史消息里的图片和文件就加载不出来了。
归档后服务端留一份原件，任何设备都能重新取回。

### 3.2 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `POST` | `/api/v1/files/originals` | 请求体即文件字节（`Content-Type: application/octet-stream`），文件名/MIME 放头 |
| `GET` | `/api/v1/files/originals` | 当前用户的文件列表 |
| `GET` | `/api/v1/files/originals/:id/url?type=inline\|download` | 换短期票据 URL |
| `GET` | `/api/v1/files/content?file_id=&p=&t=&ty=` | **只验票据，不需要 `x-relay-token`** |
| `DELETE` | `/api/v1/files/originals/:id` | 软删除元数据（blob 留给后续 GC） |

上传示例：

```http
POST /api/v1/files/originals
x-relay-token: shr_...
x-file-name: screenshot.png
x-file-mime: image/png
Content-Type: application/octet-stream

<原始字节>
```

响应 `201`：

```json
{ "file": { "id": "file_45a8de1317174480", "sha256": "…", "size": 70, "mime": "image/png", "name": "screenshot.png", "is_image": true } }
```

### 3.3 客户端改动（2 处）

#### 改动 1：`services/attachments.ts` — 上传成功后同步归档

在 `enqueueUpload` 里，`uploadFile(...)` 成功拿到 `serverId` 后，**并行**发一次归档
（失败只告警，绝不影响主流程）：

```ts
const archiveOriginal = async (apiKey: string, blob: Blob, name: string) => {
  const relay = relayFor('parse')          // 与附件上传同一条路由
  if (!relay) return null                  // 直连模式没有归档服务
  try {
    const res = await relayFetch(relay, '/api/v1/files/originals', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-file-name': encodeURIComponent(name),
        'x-file-mime': blob.type || 'application/octet-stream',
      },
      body: blob,
    })
    if (!res.ok) return null
    return (await res.json()).file as { id: string }
  } catch {
    return null                            // 归档失败不阻塞发送
  }
}
```

拿到 `file.id` 后，写进消息的 `files[]`（新增字段 `storageId`），
这与服务端 `app_file_refs` 的引用重建约定一致。

#### 改动 2：渲染历史附件时优先用票据

现在读附件走 IndexedDB。加一层回退：

```ts
const resolveAttachmentUrl = async (storageId: string | undefined, fallback: string) => {
  const relay = relayFor('parse')
  if (!relay || !storageId) return fallback
  try {
    const r = await relayFetch(relay, `/api/v1/files/originals/${encodeURIComponent(storageId)}/url?type=inline`)
    if (!r.ok) return fallback
    const { url } = await r.json()
    return `${normalizeUrl(relay.url)}${url}`   // 相对路径拼成绝对地址
  } catch {
    return fallback
  }
}
```

票据默认 30 分钟，失效后**重新签一次**即可，不要缓存太久。

> 注意：`/api/v1/files/content` 不走 `x-relay-token`，所以 `<img src>` 可以直接用；
> 但签发票据的 `/url` 接口**必须**带令牌，不要把它也塞给 `<img>`。

### 3.4 大小与类型限制

| 项 | 默认值 | 环境变量 |
| --- | --- | --- |
| 单文件上限 | 64 MiB | `RELAY_FILES_MAX_BYTES` |
| 票据有效期 | 30 分钟 | `RELAY_FILES_TOKEN_TTL_MS` |
| 单条消息引用数 | 4000 | `RELAY_FILES_MAX_REFS` |

服务端会按文件头嗅探真实 MIME，伪装成 `image/svg+xml` 的内容会被降级为二进制下载。

---

## 4. 不需要改的部分（但值得知道）

| 能力 | 为什么不用改 |
| --- | --- |
| **Argon2id 口令** | 纯服务端。旧 scrypt 口令仍能登录，成功后服务端自动 rehash |
| **上游熔断 + 退避重试** | 纯服务端。开路时返回 `503 upstream_unavailable`，客户端按普通 5xx 处理即可 |
| **WebUI 控制台改版** | 只影响管理界面 |
| **WebUI 令牌不可吊销** | 只影响管理界面；设备令牌行为不变 |
| **用量统计**（model/tokens/计费单位） | 服务端从请求体和响应流自动采集，客户端无需上报 |

---

## 5. 新增错误码速查

| code | HTTP | 触发场景 | 客户端建议 |
| --- | --- | --- | --- |
| `stream_expired` | 410 | 重连时缓冲已过期 | 当作新请求重发（新 streamId、cursor=0） |
| `file_token_invalid` | 403 | 附件票据篡改/过期 | 重新调 `/url` 换一张 |
| `file_access_denied` | 404 | 文件不存在或不属于当前用户 | 回退到本地 IndexedDB 副本 |
| `files_disabled` | 503 | 服务端关了文件归档 | 只用本地副本，不重试 |
| `payload_too_large` | 413 | 上传超过 64 MiB | 提示用户压缩 |
| `webui_token_protected` | 400 | 试图吊销 WebUI 会话令牌 | 管理界面专用，客户端不会遇到 |
| `upstream_unavailable` | 503 | 熔断开路 | 提示"上游繁忙，稍后重试" |

---

## 6. 建议的落地顺序

| 阶段 | 内容 | 风险 | 收益 |
| --- | --- | --- | --- |
| 第 1 步 | 什么都不改，直接连 | 无 | 立即可用 |
| 第 2 步 | 续推（`client.ts` + `store.ts` 两处） | 低，失败自动退回原行为 | 消除重复计费与回答残缺 |
| 第 3 步 | 文件归档（`attachments.ts` 两处） | 低，归档失败只降级 | 换设备不丢附件 |
| 第 4 步 | `streamId` 持久化到 sessionStorage | 中，需要处理跨进程状态 | App 被杀后还能接回 |

每一步都能独立上线、独立回滚：只要不传 `x-relay-stream-id`，服务端就走原来的直通路径。

---

## 7. 一句话总结

**服务端全部向后兼容，客户端可以先零改动上线。** 真正值得做的是第 2 步（续推），
它直接消除"网络一抖就重复扣费 + 回答断一半"这个最影响体验的问题。

---

## 8. 更新：v2.4.2 修复 CORS 预检（对应客户端 v0.8.32）

这条解释了「能同步、不能聊天」的真实原因，客户端已定位并规避，服务端也已补齐。

### 8.1 根因

`x-relay-session-id` 曾不在服务端 `Access-Control-Allow-Headers` 里。客户端 v0.8.28 给聊天请求加了这个头，
浏览器/WebView 的 `OPTIONS` 预检失败，请求根本没发出去——客户端报 `Failed to fetch`，服务端一条日志都没有。
同步只用 `x-relay-token`（本来就在白名单里），所以同步完全正常。

### 8.2 现在的状态

服务端 allow-headers 已包含以下 5 个头，**客户端不用再规避，也不用改代码**：

```
x-relay-session-id   对话抄写会话 id
x-relay-stream-id    流式续推
last-event-id        续推游标
x-file-name          附件归档名
x-file-mime          附件归档 MIME
```

其中后两个此前导致附件归档一直失败（"归档原件异常 Failed to fetch"），现在修复。

### 8.3 两种会话 id 传法都支持

服务端 `sessionIdOf()` 优先读 `x-relay-session-id` 头，头为空时读 `?session_id=` 查询参数。
客户端 v0.8.32 改用的 query 写法能正常触发自动抄写：

```http
POST /api/v1/proxy/anthropic/v1/messages?session_id=<本地会话id>
```

### 8.4 建议

- 保留现在的 query 写法即可，不触发预检更稳。
- 若要启用续推，`x-relay-stream-id` + `Last-Event-ID` 现在不会预检失败了。
- 附件归档恢复后，`x-file-name` / `x-file-mime` 可以正常带上。

预检缓存 `Access-Control-Max-Age: 86400`，升级后如果仍看到旧的 allow-headers，清一次浏览器缓存。
