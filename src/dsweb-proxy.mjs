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
import { fetchRemoteConversation } from './dsweb.mjs'
import { parseRequestMessages, sessionIdOf, transcribe } from './transcript.mjs'
import { cleanSessionTitle } from './session-title.mjs'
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

const QUOTA_RE = /(限额|上限|额度|次数|频率|过于频繁|稍后再试|rate.?limit|too many|quota|exceeded|server is busy|usage limit|limit reached|insufficient)/i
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

/**
 * 直接发送用户原话：不加系统提示、不加「用户：/助手：」标签。
 * 单轮就是原文；多轮按自然顺序用空行分隔（网页侧看起来和真人粘贴的历史一样）。
 */
export const buildPrompt = (messages) => {
  const parts = []
  for (const message of messages) {
    // system 不进 prompt：网页版没有独立系统角色，硬塞标签反而更像机器人
    if (message?.role === 'system') continue
    const text = textOfContent(message?.content)
    if (text) parts.push(text)
  }
  let prompt = parts.join('\n\n') || '你好'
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

const safeText = (value, max = 300) => {
  if (value == null) return ''
  if (typeof value === 'string') return value.slice(0, max)
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map((item) => safeText(item, max)).filter(Boolean).join(' / ').slice(0, max)
  if (typeof value === 'object') {
    for (const key of ['text', 'title', 'name', 'query', 'content', 'url', 'snippet']) {
      if (typeof value[key] === 'string' && value[key]) return value[key].slice(0, max)
    }
  }
  return ''
}

/** 联网搜索片段 → 客户端可渲染的块（与 conversationToPayload 保持同一结构） */
const searchBlockOf = (fragment) => {
  const type = String(fragment?.type ?? '')
  if (type === 'TOOL_SEARCH') {
    return {
      type: 'search',
      query: safeText(fragment.queries, 300),
      results: (fragment.results ?? []).slice(0, 20).map((r) => ({
        title: safeText(r?.title, 160),
        url: safeText(r?.url, 600),
        snippet: safeText(r?.snippet, 240),
      })),
    }
  }
  if (type === 'TOOL_IMAGE_SEARCH') {
    return {
      type: 'image_search',
      query: safeText(fragment.queries, 200),
      results: (fragment.results ?? []).slice(0, 20).map((r) => ({
        title: safeText(r?.title, 160),
        url: safeText(r?.source_page_url ?? r?.url, 600),
        snippet: safeText(r?.snippet, 240),
      })),
    }
  }
  if (type === 'TOOL_OPEN') {
    return { type: 'tool_open', name: safeText(fragment.title, 60) }
  }
  return null
}

export const applyPatch = (state, payload) => {
  if (!payload || typeof payload !== 'object') return
  if (payload.v?.response && !payload.p) {
    const response = payload.v.response
    const fragments = Array.isArray(response?.fragments) ? response.fragments : []
    for (const fragment of fragments) {
      const block = searchBlockOf(fragment)
      if (block) {
        const holder = { type: block.type, content: '', search: block }
        state.fragments.push(holder)
        state.searches.push(block)
        continue
      }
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
      const block = searchBlockOf(fragment)
      if (block) {
        state.fragments.push({ type: block.type, content: '', search: block })
        state.searches.push(block)
        continue
      }
      const type = fragment?.type === 'THINK' ? 'thinking' : 'text'
      const content = String(fragment?.content ?? '')
      state.fragments.push({ type, content })
      if (content) state.onDelta(type, content)
    }
    return
  }
  // 官方搜索结果是增量 patch：fragments/<index>/results、fragments/<index>/queries。
  // 这里把结果累积到对应搜索片段，流结束后再统一 onSearch，避免只有空查询没有来源。
  if (payload.p && payload.p.includes('fragments') && (payload.p.endsWith('/results') || payload.p.endsWith('/queries'))) {
    const parts = payload.p.split('/')
    const rawIndex = parts[parts.length - 2]
    const index = rawIndex === '-1' ? state.fragments.length - 1 : Number(rawIndex)
    const holder = state.fragments[index]
    if (holder?.search) {
      if (payload.p.endsWith('/queries')) {
        const queries = Array.isArray(payload.v) ? payload.v : [payload.v]
        const text = queries.map((item) => safeText(item?.query ?? item, 300)).filter(Boolean).join(' / ')
        if (text) holder.search.query = text
      } else {
        const value = payload.v
        const incoming = (Array.isArray(value) ? value : (Array.isArray(value?.results) ? value.results : [value]))
          .filter((item) => item && typeof item === 'object')
        const results = Array.isArray(holder.search.results) ? holder.search.results : []
        const keyOf = (item) => String(item?.url ?? item?.source_page_url ?? '') || `${String(item?.title ?? '')}|${String(item?.snippet ?? '')}`
        if (payload.o === 'APPEND') {
          const seen = new Set(results.map(keyOf))
          for (const item of incoming) {
            if (!seen.has(keyOf(item))) {
              results.push(item)
              seen.add(keyOf(item))
            }
          }
        } else if (incoming.length) {
          holder.search.results = incoming
        } else {
          holder.search.results = results
        }
        holder.search.results = (holder.search.results ?? []).slice(0, 20).map((item) => ({
          title: safeText(item?.title, 160),
          url: safeText(item?.source_page_url ?? item?.url, 600),
          snippet: safeText(item?.snippet, 240),
        }))
      }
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

const streamCompletion = async (token, sessionId, prompt, refFileIds, { thinking, search, parentMessageId = null }, handlers, override = null) => {
  const pow = await createPow(token, override?.endpoint || '/api/v0/chat/completion')
  const requestBody = override?.body || {
    chat_session_id: sessionId,
    // 续聊必须挂在上一轮消息下面；传 null 会被官方当成新的根分支（表现为“重新发一条/编辑输入”）
    parent_message_id: parentMessageId ?? null,
    model_type: 'default',
    prompt,
    ref_file_ids: refFileIds,
    thinking_enabled: Boolean(thinking),
    search_enabled: Boolean(search),
    preempt: false,
  }
  const res = await fetch(`${config.dsweb.base}${override?.endpoint || '/api/v0/chat/completion'}`, {
    method: 'POST',
    headers: webHeaders(token, { 'x-ds-pow-response': pow, accept: 'text/event-stream' }),
    body: JSON.stringify(requestBody),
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
    searches: [],
    usage: 0,
    finished: false,
    onDelta: handlers.onDelta,
    onSearch: handlers.onSearch,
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
      // 官方把重新生成上限等拒绝原因放在 toast/hint 事件里，不能当空流处理
      if ((event === 'hint' || event === 'toast') && payload?.type === 'error') {
        const content = String(payload.content || payload.message || 'Web 接口返回错误')
        state.error = /regeneration limit|regenerate limit|too frequent|too many|重新生成.{0,6}(上限|限制|频繁)|次数.{0,4}(上限|用完)|(编辑|重新生成).{0,4}频繁/i.test(content)
          ? '官方重新生成过于频繁，请稍后再试'
          : content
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
  // 搜索来源在流结束后统一下发一次（含增量补全后的完整 results），避免客户端只收到空查询。
  const seenSearch = new Set()
  const finalSearches = []
  for (const block of state.searches) {
    if (!block?.results?.length) continue
    const key = `${block.type}:${block.query}:${String(block.results[0]?.url ?? '')}`
    if (seenSearch.has(key)) continue
    seenSearch.add(key)
    finalSearches.push(block)
    try { state.onSearch?.(block) } catch { /* 客户端断开不影响收尾 */ }
  }
  return {
    text: state.fragments.filter((f) => f.type === 'text').map((f) => f.content).join(''),
    thinking: state.fragments.filter((f) => f.type === 'thinking').map((f) => f.content).join(''),
    searches: finalSearches,
    usage: state.usage,
  }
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
export const handleDsWebChat = async ({ req, res, store, userId, token, path, body, accountId = '', accountName = '', origin = '' }) => {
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
  // 原样发送用户消息：system 不注入，历史也不加角色标签
  const chatMessages = anthropic ? messages : messages.filter((m) => m?.role !== 'system')
  const prompt = buildPrompt(chatMessages)
  const parsedMessages = parseRequestMessages(JSON.stringify(body ?? {}))
  const images = collectImages(messages)
  const sessionId = await createSession(token)
  const created = Date.now()
  // 本次响应的 id：流式与非流式的每一帧都要用，删掉会直接让客户端收到「id is not defined」
  const id = `chatcmpl-${randomUUID().replace(/-/g, '').slice(0, 20)}`

  /**
   * 抄写本地会话：**先落库**（标题用首句兜底），再后台补网页生成的标题。
   * 之前是「先等网页标题再落库」，网页标题接口慢/超时时整条会话都写不进来，
   * 表现就是客户端必须手动上传。
   */
  const mirror = (result) => {
    const clientSessionId = sessionIdOf(req)
    if (!clientSessionId) {
      log.info('dsweb.mirror_skip', { reason: 'no_session_id' })
      return
    }
    if (!parsedMessages.length) {
      log.info('dsweb.mirror_skip', { reason: 'no_messages', session: clientSessionId })
      return
    }
    try {
      const written = transcribe(store, {
        userId,
        sessionId: clientSessionId,
        messages: parsedMessages,
        reply: result?.text ?? '',
        thinking: result?.thinking ?? '',
        title: '',
        startedAt: created,
        origin,
      })
      log.info('dsweb.mirror_written', {
        session: clientSessionId,
        messages: parsedMessages.length,
        skipped: written === null,
      })
    } catch (error) {
      log.warn('dsweb.mirror_failed', { message: error?.message ?? String(error) })
      return
    }
    // 标题后续补：拿不到也不影响会话已经落库
    void (async () => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const remote = await fetchRemoteConversation(token, sessionId)
          const value = cleanSessionTitle(String(remote?.title ?? ''))
          if (value && !/^(新对话|新会话|新的对话|new chat)$/i.test(value)) {
            const renamed = store.renameSession(userId, clientSessionId, value, origin)
            if (renamed) log.info('dsweb.mirror_title', { session: clientSessionId, title: renamed })
            return
          }
        } catch {
          /* 网页标题还没生成或接口抖动，稍后再试一次 */
        }
        await new Promise((resolve) => setTimeout(resolve, 800))
      }
    })()
  }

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
      void mirror(result)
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
    void mirror(result)
  } finally {
    // 保留云端会话：这样官方历史里能看到通过中继产生的对话，也能被「数据同步」拉回来。
    // 之前会立刻删除，导致反代记录在云端完全不存在。
  }
}

/* 客户端 v3 复用：把内部完成/会话/上传函数暴露出去 */
export const createDsSession = createSession
export const streamDsCompletion = streamCompletion
export const uploadDsFile = uploadFile

/**
 * 官方网页的「重新生成」：替换/分支同一提问下的回答，不会新增重复用户消息。
 * 使用官方 /api/v0/chat/regenerate + chat_message_id（旧回答）/parent_message_id（提问）。
 */
export const regenerateDsCompletion = (token, sessionId, assistantMessageId, parentMessageId, { thinking = false, search = false } = {}, handlers = {}) => {
  const numeric = (value) => (/^\d+$/.test(String(value)) ? Number(value) : value)
  const body = {
    chat_session_id: sessionId,
    child_message_id: numeric(assistantMessageId),
    thinking_enabled: Boolean(thinking),
    search_enabled: Boolean(search),
    user_options: {},
  }
  return streamCompletion(token, sessionId, '', [], { thinking, search }, handlers, {
    endpoint: '/api/v0/chat/regenerate',
    body,
  })
}
