/**
 * DeepSeek 网页版 → OpenAI / Anthropic 协议适配。
 *
 * 只覆盖「聊天」：把客户端消息拼成一段对话，创建临时 Web 会话，走 PoW + SSE，
 * 再把响应翻译回客户端协议。语音、工具调用、联网搜索暂不支持。
 *
 * 说明：这是逆向 Web 协议的实验性通道，官方改动随时可能让它失效；
 * 有正式 API Key 时应优先走 API 上游。
 */
import { randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import { log } from './http.mjs'
import { solveChallenge } from './dsweb-pow.mjs'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'

const webHeaders = (token, extra = {}) => ({
  authorization: `Bearer ${token}`,
  'user-agent': UA,
  'x-client-platform': 'web',
  'x-client-version': '1.0.0',
  'x-app-version': '20241129.1',
  'content-type': 'application/json',
  ...extra,
})

const webPost = async (token, path, body, extra = {}) => {
  const res = await fetch(`${config.dsweb.base}${path}`, {
    method: 'POST',
    headers: webHeaders(token, extra),
    body: typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(config.dsweb.timeoutMs),
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* SSE/非 JSON */ }
  return { res, text, json }
}

const QUOTA_RE = /(限额|上限|额度|次数|频率|过于频繁|稍后再试|rate.?limit|too many|quota|exceeded)/i
const webError = (message, { status = 0, code = '' } = {}) => {
  const error = new Error(message)
  error.status = status
  error.code = code
  if (QUOTA_RE.test(String(message))) error.quota = true
  return error
}

const createPow = async (token, targetPath) => {
  const { json } = await webPost(token, '/api/v0/chat/create_pow_challenge', { target_path: targetPath })
  const challenge = json?.data?.biz_data?.challenge
  if (!challenge) throw webError(json?.data?.biz_msg || json?.msg || '获取 PoW 挑战失败', { code: json?.data?.biz_code })
  return solveChallenge(challenge)
}

const createSession = async (token) => {
  const { json } = await webPost(token, '/api/v0/chat_session/create', {})
  const id = json?.data?.biz_data?.chat_session?.id
  if (!id) throw webError(json?.data?.biz_msg || json?.msg || '创建 Web 会话失败', { code: json?.data?.biz_code })
  return id
}

const deleteSession = (token, id) =>
  webPost(token, '/api/v0/chat_session/delete', { chat_session_id: id }).catch(() => {})

/* ------------------------------------------------------------ 消息解析 */

const textOfContent = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
}

const imagesOfContent = (content) => {
  if (!Array.isArray(content)) return []
  const images = []
  for (const part of content) {
    if (part?.type === 'image_url' && part.image_url?.url) {
      images.push({ url: String(part.image_url.url), name: part.image_url.name || 'image' })
    } else if (part?.type === 'file' && part.file) {
      const file = part.file
      if (file.file_data?.startsWith('data:')) images.push({ url: String(file.file_data), name: file.filename || 'file' })
      else if (file.file_data) images.push({ base64: String(file.file_data), mime: file.mime_type || 'application/octet-stream', name: file.filename || 'file' })
    } else if (part?.type === 'document' && part.source?.type === 'base64' && part.source.data) {
      images.push({ base64: String(part.source.data), mime: part.source.media_type || 'application/pdf', name: part.title || 'document.pdf' })
    } else if (part?.type === 'image' && part.source) {
      if (part.source.type === 'base64' && part.source.data) {
        images.push({ base64: part.source.data, mime: part.source.media_type || 'image/png', name: 'image' })
      } else if (part.source.type === 'url' && part.source.url) {
        images.push({ url: String(part.source.url), name: 'image' })
      }
    }
  }
  return images
}

export const buildPrompt = (messages, system) => {
  const lines = []
  if (system) lines.push(`[系统]\n${system}`)
  for (const message of messages) {
    const role = message?.role === 'assistant' ? '助手' : message?.role === 'system' ? '系统' : '用户'
    const text = textOfContent(message?.content)
    if (text) lines.push(`${role}：${text}`)
  }
  let prompt = lines.join('\n\n') || '你好'
  // Web 侧没有独立 system 角色，统一塞进对话开头即可
  if (prompt.length > 60000) prompt = prompt.slice(-60000)
  return prompt
}

const collectImages = (messages) => messages.flatMap((message) => imagesOfContent(message?.content))

/* ------------------------------------------------------------ 附件上传 */

export const dataUrlToBlob = (url) => {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(url)
  if (!match) return null
  const mime = match[1] || 'application/octet-stream'
  const data = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]))
  if (!data.length || data.length > config.files.maxBytes) return null
  return { data, mime }
}

const uploadFile = async (token, data, mime, name) => {
  const pow = await createPow(token, '/api/v0/file/upload_file')
  const form = new FormData()
  form.append('file', new Blob([data], { type: mime }), name || 'file')
  const res = await fetch(`${config.dsweb.base}/api/v0/file/upload_file`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'user-agent': UA,
      'x-client-platform': 'web',
      'x-client-version': '1.0.0',
      'x-ds-pow-response': pow,
    },
    body: form,
    signal: AbortSignal.timeout(60000),
  })
  const json = await res.json().catch(() => null)
  const id = json?.data?.biz_data?.id
  if (!id) throw new Error(json?.data?.biz_msg || 'Web 附件上传失败')
  // 轮询解析状态；文档解析可能慢，但聊天图片通常秒级
  for (let i = 0; i < 30; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    const fetchedRes = await fetch(`${config.dsweb.base}/api/v0/file/fetch_files?file_ids=${encodeURIComponent(id)}`, { headers: webHeaders(token) })
    const fetched = await fetchedRes.json().catch(() => null)
    const file = fetched?.data?.biz_data?.files?.[0]
    if (file?.status === 'SUCCESS') return id
    if (file?.status === 'FAILED') throw new Error('Web 附件解析失败')
  }
  return id
}

const uploadImages = async (token, images) => {
  const ids = []
  for (const image of images.slice(0, 10)) {
    try {
      let data = null
      let mime = image.mime || 'image/png'
      let name = image.name || 'image.png'
      if (image.base64) {
        data = Buffer.from(image.base64, 'base64')
      } else if (image.url?.startsWith('data:')) {
        const parsed = dataUrlToBlob(image.url)
        if (parsed) { data = parsed.data; mime = parsed.mime; name = name || 'image.png' }
      }
      // 远程 URL 不主动抓取，避免 SSRF；只支持 data URL 与 base64
      if (!data || data.length > config.files.maxBytes) continue
      if (!/\./.test(name)) name = 'image.' + (mime.split('/')[1] || 'png')
      ids.push(await uploadFile(token, data, mime, name))
    } catch (error) {
      log.warn('dsweb.attach_failed', { message: error.message })
    }
  }
  return ids
}

/* ------------------------------------------------------------ SSE 解析 */

export const applyPatch = (state, payload) => {
  if (!payload || typeof payload !== 'object') return
  if (payload.v?.response && !payload.p) {
    const response = payload.v.response
    const fragments = Array.isArray(response?.fragments) ? response.fragments : []
    for (const fragment of fragments) {
      const type = fragment?.type === 'THINK' ? 'thinking' : 'text'
      const content = String(fragment?.content ?? '')
      state.fragments.push({ type, content })
      if (content) state.onDelta(type, content)
    }
    state.usage = Number(response?.accumulated_token_usage) || state.usage
    return
  }
  if (payload.p) state.path = payload.p
  if (payload.o === 'BATCH' && Array.isArray(payload.v)) {
    for (const item of payload.v) {
      if (item?.p === 'accumulated_token_usage') state.usage = Number(item.v) || state.usage
      if (item?.p === 'quasi_status' && item.v === 'FINISHED') state.finished = true
    }
    return
  }
  if (payload.p === 'response/status' && payload.v === 'FINISHED') {
    state.finished = true
    return
  }
  if (payload.p === 'response/fragments' && Array.isArray(payload.v)) {
    for (const fragment of payload.v) {
      const type = fragment?.type === 'THINK' ? 'thinking' : 'text'
      const content = String(fragment?.content ?? '')
      state.fragments.push({ type, content })
      if (content) state.onDelta(type, content)
    }
    return
  }
  if (payload.p && payload.p.includes('fragments') && payload.p.endsWith('/content')) {
    const index = payload.p.includes('/-1/') ? state.fragments.length - 1 : Number(payload.p.split('/')[2])
    const fragment = state.fragments[index]
    if (!fragment) return
    if (payload.o === 'APPEND') fragment.content += String(payload.v ?? '')
    else if (payload.v !== undefined) fragment.content = String(payload.v)
    if (payload.v) state.onDelta(fragment.type, String(payload.v))
    return
  }
  if (payload.v !== undefined && typeof payload.v === 'string' && state.path?.includes('fragments')) {
    const fragment = state.fragments[state.fragments.length - 1]
    if (fragment) {
      fragment.content += payload.v
      state.onDelta(fragment.type, payload.v)
    }
  }
}

const streamCompletion = async (token, sessionId, prompt, refFileIds, { thinking, search }, handlers) => {
  const pow = await createPow(token, '/api/v0/chat/completion')
  const res = await fetch(`${config.dsweb.base}/api/v0/chat/completion`, {
    method: 'POST',
    headers: webHeaders(token, { 'x-ds-pow-response': pow, accept: 'text/event-stream' }),
    body: JSON.stringify({
      chat_session_id: sessionId,
      parent_message_id: null,
      model_type: 'default',
      prompt,
      ref_file_ids: refFileIds,
      thinking_enabled: Boolean(thinking),
      search_enabled: Boolean(search),
      preempt: false,
    }),
    signal: AbortSignal.timeout(300000),
  })
  if (!res.ok) throw webError(`Web completion HTTP ${res.status}`, { status: res.status })
  const type = res.headers.get('content-type') || ''
  if (!type.includes('text/event-stream')) {
    const json = await res.json().catch(() => null)
    throw webError(json?.msg || json?.data?.biz_msg || 'Web completion 返回非流式错误', { status: res.status, code: json?.data?.biz_code })
  }

  const state = {
    path: '',
    fragments: [],
    usage: 0,
    finished: false,
    onDelta: handlers.onDelta,
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let event = ''
  const signal = Math.round(handlers.createdAt / 1000)
  while (!state.finished) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (line.startsWith('event:')) {
        event = line.slice(6).trim()
        continue
      }
      if (!line.startsWith('data:')) continue
      const raw = line.slice(5).trim()
      if (!raw) continue
      let payload
      try { payload = JSON.parse(raw) } catch { continue }
      if (event === 'hint' && payload?.type === 'error') {
        state.error = payload.content || 'Web 接口返回错误'
        state.finished = true
        break
      }
      if (event === 'close' || event === 'finish') {
        state.finished = true
        break
      }
      applyPatch(state, payload)
      signal
    }
  }
  reader.cancel().catch(() => {})
  if (state.error) throw webError(state.error)
  return { text: state.fragments.filter((f) => f.type === 'text').map((f) => f.content).join(''), thinking: state.fragments.filter((f) => f.type === 'thinking').map((f) => f.content).join(''), usage: state.usage }
}

/* ------------------------------------------------------------ 响应输出 */

const sseWrite = (res, event, data) => {
  if (event) res.write(`event: ${event}\n`)
  res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)
}

const openSse = (res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
}

/** 入口：body 已解析，path 决定协议 */
export const handleDsWebChat = async ({ req, res, store, userId, token, path, body, accountId = '', accountName = '' }) => {
  const anthropic = path.includes('/messages')
  const model = String(body?.model ?? 'deepseek-web')
  const stream = Boolean(body?.stream)
  const thinking = Boolean(body?.thinking?.type === 'enabled' || /reason/i.test(model))
  const search = Boolean(
    body?.search_enabled ||
    body?.web_search ||
    body?.web_search_options ||
    (Array.isArray(body?.tools) && body.tools.some((tool) => /search/i.test(String(tool?.type ?? tool?.name ?? ''))))
  )
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const system = anthropic ? textOfContent(body?.system) : textOfContent(messages.find((m) => m?.role === 'system')?.content)
  const chatMessages = anthropic ? messages : messages.filter((m) => m?.role !== 'system')
  const prompt = buildPrompt(chatMessages, system)
  const images = collectImages(messages)
  const sessionId = await createSession(token)
  const created = Date.now()
  const id = `chatcmpl-${randomUUID().replace(/-/g, '').slice(0, 20)}`

  try {
    const refFileIds = images.length ? await uploadImages(token, images) : []
    if (stream) {
      let opened = false
      const ensureOpen = () => {
        if (opened) return
        opened = true
        openSse(res)
      }
      let started = false
      const start = () => {
        if (started) return
        started = true
        ensureOpen()
        if (anthropic) {
          sseWrite(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } })
          sseWrite(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
        } else {
          sseWrite(res, null, { id, object: 'chat.completion.chunk', created: Math.floor(created / 1000), model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
        }
      }
      let thinkingOpen = anthropic
      let textOpen = false
      let result
      try {
        result = await streamCompletion(token, sessionId, prompt, refFileIds, { thinking, search }, {
        createdAt: created,
        onDelta: (kind, text) => {
          if (!text) return
          start()
          if (anthropic) {
            if (kind === 'thinking') {
              if (!thinkingOpen) {
                sseWrite(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } })
                thinkingOpen = true
              }
              sseWrite(res, 'content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } })
            } else {
              if (!textOpen) {
                if (thinkingOpen) sseWrite(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
                sseWrite(res, 'content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } })
                textOpen = true
              }
              sseWrite(res, 'content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } })
            }
          } else {
            const delta = kind === 'thinking' ? { reasoning_content: text } : { content: text }
            sseWrite(res, null, { id, object: 'chat.completion.chunk', created: Math.floor(created / 1000), model, choices: [{ index: 0, delta, finish_reason: null }] })
          }
        },
        })
      } catch (error) {
        // 还没写响应头：交给上层换账号；已经开始的流只能把错误吐给客户端
        if (!opened) throw error
        if (anthropic) sseWrite(res, 'error', { type: 'error', error: { type: 'api_error', message: error.message } })
        else {
          sseWrite(res, null, { error: { message: error.message, type: error.quota ? 'quota_exceeded' : 'upstream_error' } })
          res.write('data: [DONE]\n\n')
        }
        res.end()
        return
      }
      if (!started) start()
      if (anthropic) {
        if (!started) {
          sseWrite(res, 'message_start', { type: 'message_start', message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } })
          sseWrite(res, 'content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
        }
        if (thinkingOpen) sseWrite(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        if (textOpen) sseWrite(res, 'content_block_stop', { type: 'content_block_stop', index: 1 })
        sseWrite(res, 'message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: result.usage || 0 } })
        sseWrite(res, 'message_stop', { type: 'message_stop' })
      } else {
        sseWrite(res, null, { id, object: 'chat.completion.chunk', created: Math.floor(created / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        res.write('data: [DONE]\n\n')
      }
      res.end()
      return
    }

    // 非流式：等完整结果
    const result = await streamCompletion(token, sessionId, prompt, refFileIds, { thinking, search }, { createdAt: created, onDelta: () => {} })
    if (anthropic) {
      const content = []
      if (result.thinking) content.push({ type: 'thinking', thinking: result.thinking })
      content.push({ type: 'text', text: result.text })
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model, content, stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 0, output_tokens: result.usage || 0 } }))
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({
        id,
        object: 'chat.completion',
        created: Math.floor(created / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: result.text, ...(result.thinking ? { reasoning_content: result.thinking } : {}) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 0, completion_tokens: result.usage || 0, total_tokens: result.usage || 0 },
      }))
    }
  } finally {
    void deleteSession(token, sessionId)
  }
}
