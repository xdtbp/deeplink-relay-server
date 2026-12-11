/**
 * 会话自动抄写：客户端走中继聊天时，服务端自己留一份会话副本，无需客户端手动上传。
 *
 * 触发条件（全部满足才写）：
 *  1. 请求是对话类（service=chat，即 /messages）；
 *  2. 客户端带 `x-relay-session-id`（8–64 位，与客户端本地会话 id 一致）；
 *  3. 同步能力未被管理员关闭。
 *
 * 产出的 payload 尽量贴近客户端 Session 结构，使客户端拉取后能直接渲染：
 *   { id, title, createdAt, updatedAt, messages: Message[] }
 * 其中 user 消息为 { role:'user', content, files:[] }，
 * assistant 消息为 { role:'assistant', blocks:[{type:'text',text}], status:'done' }。
 */
import { cleanSessionTitle } from './session-title.mjs'
import { normalizeMessages } from './session-shape.mjs'

const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

/**
 * 会话 id 两个来源都认：
 *  1. x-relay-session-id 头（旧客户端）
 *  2. ?session_id=xxx 查询参数（v0.8.32 起客户端改用它，避免浏览器预检）
 * 查询参数优先兜底，只有头为空时才读，二者不一致以头为准。
 */
export const sessionIdOf = (req) => {
  const fromHeader = String(req.headers?.['x-relay-session-id'] ?? '').trim()
  if (fromHeader) return fromHeader
  try {
    const query = new URL(String(req.url ?? ''), 'http://relay.local').searchParams.get('session_id')
    return String(query ?? '').trim()
  } catch {
    return ''
  }
}

/** 非对话类的服务归类；其余都视为对话（含 deepseek-flash / deepseek-v4-pro 等归一化模型名） */
const NON_CHAT = new Set(['asr', 'tts', 'files-api-ocr', 'files', 'server-tool-search', 'server-tool-fetch', 'server-tool-image-search'])

export const isTranscribable = (req, service) =>
  !NON_CHAT.has(String(service ?? '')) && SESSION_ID_RE.test(sessionIdOf(req))

/** 把 Anthropic / OpenAI 的 content 压平成纯文本，供服务端展示与会话回放 */
const flattenContent = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (typeof block.text === 'string') parts.push(block.text)
    else if (typeof block.content === 'string') parts.push(block.content)
  }
  return parts.join('\n')
}

/**
 * 从消息 content 里挑出附件元数据。
 * 只保留可展示信息（名称 / 类型 / 大小），绝不复制 base64 正文——那会把库撑爆。
 * storageIds 与收集到的文件按顺序一一对应，用客户端传来的归档 id 补上，WebUI 才能取原件。
 */
const collectFiles = (content, storageIds) => {
  if (!Array.isArray(content)) return []
  const files = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const type = String(block.type ?? '')
    if (type === 'image' || type === 'image_url') {
      const source = block.source ?? block.image_url ?? {}
      files.push({
        id: '',
        kind: 'image',
        name: String(block.name ?? source.name ?? `图片 ${files.length + 1}`).slice(0, 160),
        mime: String(source.media_type ?? source.mime_type ?? '').slice(0, 80),
        size: Number(source.size ?? 0) || 0,
        url: typeof source.url === 'string' ? source.url.slice(0, 500) : '',
      })
    } else if (type === 'document' || type === 'file' || type === 'input_file') {
      const source = block.source ?? block.file ?? {}
      files.push({
        id: '',
        kind: 'file',
        name: String(block.name ?? source.name ?? source.filename ?? `文件 ${files.length + 1}`).slice(0, 160),
        mime: String(source.media_type ?? source.mime_type ?? block.mime_type ?? '').slice(0, 80),
        size: Number(source.size ?? block.size ?? 0) || 0,
        url: '',
      })
    }
  }
  // 按顺序把客户端传来的归档 id 套到收集到的文件上
  if (Array.isArray(storageIds) && storageIds.length > 0) {
    for (let i = 0; i < files.length; i += 1) {
      const id = storageIds[i]
      if (typeof id === 'string' && id) files[i].id = id
    }
  }
  return files
}

/** 请求体 → 消息数组；解析失败返回空数组，绝不阻断代理 */
export const parseRequestMessages = (bodyText, attachmentMap = null) => {
  if (!bodyText) return []
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return []
  }
  const list = Array.isArray(body?.messages) ? body.messages : []
  const messages = []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    const role = item?.role === 'assistant' ? 'assistant' : item?.role === 'user' ? 'user' : ''
    if (!role) continue
    const text = flattenContent(item?.content)
    // 客户端通过 ?files= 传来的归档 id，按「消息下标 → storageId 列表」回填
    const ids = Array.isArray(attachmentMap?.[index]) ? attachmentMap[index] : null
    const files = collectFiles(item?.content, ids)
    // 纯附件消息（没有正文）也要留一条，否则会话里会缺这一轮
    if (!text.trim() && !files.length) continue
    messages.push({ role, text, files })
  }
  return messages
}

/**
 * 从 SSE 原文里抽取助手回复与思考过程。
 * - 正文：content_block_delta 的 text_delta、OpenAI 的 choices[].delta.content
 * - 思考：thinking_delta / reasoning_content（DeepSeek-R1 风格）
 * 返回 { text, thinking }，任一为空串时调用方按缺失处理。
 */
export const parseReplyDetailed = (raw) => {
  if (!raw) return { text: '', thinking: '' }
  const trimmed = raw.trim()
  // 非流式：整体就是一个 JSON 对象（能否整体 parse 成功才判断，不能靠有没有换行）
  if (trimmed.startsWith('{') && !trimmed.includes('data:')) {
    try {
      const body = JSON.parse(trimmed)
      // OpenAI 兼容：choices[0].message.content / reasoning_content
      const choice = body?.choices?.[0]?.message
      if (choice) {
        const text = typeof choice.content === 'string' ? choice.content : flattenContent(choice.content)
        const thinking = typeof choice.reasoning_content === 'string' ? choice.reasoning_content : ''
        if (text || thinking) return { text, thinking }
      }
      // Anthropic：content 块数组
      const blocks = Array.isArray(body?.content) ? body.content : []
      if (blocks.length) {
        const thinking = blocks
          .filter((b) => b?.type === 'thinking' || b?.type === 'reasoning')
          .map((b) => (typeof b.thinking === 'string' ? b.thinking : typeof b.text === 'string' ? b.text : ''))
          .join('')
        return { text: flattenContent(blocks), thinking }
      }
      // 直接返回 { content: '...' } 的自建网关
      if (typeof body?.content === 'string') return { text: body.content, thinking: '' }
    } catch {
      /* 落到下面的流式解析 */
    }
  }
  const textParts = []
  const thinkParts = []
  for (const lineRaw of raw.split(/\r?\n/)) {
    const line = lineRaw.trim()
    if (!line) continue
    // 兼容三种来源：带 data: 前缀的原始 SSE、`[DONE]`、以及续推路径直接喂的裸 JSON 帧
    let payload = ''
    if (line.startsWith('data:')) payload = line.slice(5).trim()
    else if (line.startsWith('{')) payload = line
    if (!payload || payload === '[DONE]') continue
    let frame
    try {
      frame = JSON.parse(payload)
    } catch {
      continue
    }
    const delta = frame?.delta
    if (delta?.type === 'text_delta' && typeof delta.text === 'string') textParts.push(delta.text)
    if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') thinkParts.push(delta.thinking)
    // OpenAI 兼容：choices[0].delta.content / reasoning_content
    const choice = frame?.choices?.[0]?.delta
    if (typeof choice?.content === 'string') textParts.push(choice.content)
    if (typeof choice?.reasoning_content === 'string') thinkParts.push(choice.reasoning_content)
  }
  return { text: textParts.join(''), thinking: thinkParts.join('') }
}

/** 只要正文的便捷包装 */

const shortId = (seed) => {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  return hash.toString(36)
}

/** 由首条用户消息生成标题，与服务端列表的展示习惯一致 */
export const titleFrom = (messages, fallback = '新会话') => {
  const first = messages.find((m) => m.role === 'user')
  const text = (first?.text ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return fallback
  return text.length > 48 ? `${text.slice(0, 48)}…` : text
}

/** 流式 search 事件 → 服务端持久化的简化搜索块（客户端 normalizeHistoryBlocks 可直接还原） */
export const searchHistoryBlocks = (searches) => {
  const blocks = []
  for (const item of Array.isArray(searches) ? searches : []) {
    const results = (Array.isArray(item?.results) ? item.results : [])
      .filter((result) => result && typeof result.url === 'string' && result.url)
      .slice(0, 20)
    if (!results.length) continue
    const query = (Array.isArray(item.queries) ? item.queries : [item?.query])
      .map((value) => (typeof value === 'string' ? value : value?.text ?? value?.query ?? ''))
      .filter(Boolean)
      .join(' ')
    blocks.push({
      type: item?.type === 'image_search' ? 'image_search' : 'search',
      query,
      results: results.map((result) => ({
        title: String(result.title ?? '').slice(0, 160),
        url: String(result.url).slice(0, 600),
        snippet: String(result.snippet ?? '').slice(0, 240),
        site_name: String(result.site_name ?? ''),
        site_icon: String(result.site_icon ?? ''),
        published_at: String(result.published_at ?? ''),
      })),
    })
  }
  return blocks
}

/**
 * 写入会话。baseRev 由服务端自己取当前值（抄写是权威路径，不走乐观锁），
 * 但若服务端记录的 updatedAt 比这次请求还新（说明客户端刚上传过），则跳过，避免覆盖。
 *
 * 请求体里的 messages 是多轮历史：必须按原顺序 user/assistant 交替写入，
 * 否则历史回复会被错标成用户发言。历史轮的思考过程在请求里通常不带，
 * 因此从已有的会话副本里按正文回填，保证只读一遍也能看到思考。
 */
export const transcribe = (store, { userId, sessionId, messages, reply, thinking = '', searches = [], title, startedAt, origin = '' }) => {
  const current = store.getSession(userId, sessionId)
  const now = Date.now()
  if (current && Number(current.updated_at) > now - 1000 && !current.deleted) {
    // 同一秒内已有更新，避免并发请求互相覆盖
    return null
  }

  // 上一次落库的 assistant 正文 → 思考过程，用来给历史轮补回 thinking
  const priorThinking = new Map()
  if (current && !current.deleted) {
    try {
      const previous = store.sessionPayload(current)?.payload
      for (const m of previous?.messages ?? []) {
        if (m?.role !== 'assistant') continue
        const blocks = Array.isArray(m.blocks) ? m.blocks : []
        const body = blocks.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('')
        const thought = blocks.find((b) => b?.type === 'thinking')?.text ?? m.thinking ?? ''
        if (body && thought) priorThinking.set(body, thought)
      }
    } catch {
      /* 旧数据解析失败不影响写入 */
    }
  }

  const history = []
  let index = 0
  const pushUser = (text, files) => {
    history.push({
      id: `m_${shortId(`${sessionId}:${index}:u`)}`,
      role: 'user',
      content: text,
      files: files ?? [],
      createdAt: startedAt || now,
    })
    index += 1
  }
  const pushAssistant = (text, thought, tools = []) => {
    const blocks = []
    if (thought) blocks.push({ type: 'thinking', text: thought })
    blocks.push(...tools)
    if (text) blocks.push({ type: 'text', text })
    history.push({
      id: `m_${shortId(`${sessionId}:${index}:a`)}`,
      role: 'assistant',
      createdAt: now,
      model: null,
      blocks,
      thinking: thought || null,
      status: 'done',
      prefix: false,
    })
    index += 1
  }

  for (const message of messages) {
    if (message.role === 'assistant') pushAssistant(message.text, priorThinking.get(message.text) ?? '')
    else pushUser(message.text, message.files)
  }
  // 本次新回答：思考优先用本次流里的，没有就沿用同名历史（通常是重试）
  if (reply.trim() || thinking.trim()) pushAssistant(reply, thinking || priorThinking.get(reply) || '', searchHistoryBlocks(searches))

  const payload = {
    id: sessionId,
    title: cleanSessionTitle(title) || titleFrom(messages),
    createdAt: current ? Number(current.created_at ?? now) : now,
    updatedAt: now,
    // 与读取接口保持同一套 id/parentId（m_1、m_2…），否则客户端拿着接口 id 调重新生成会对不上
    messages: normalizeMessages(history),
  }
  return store.upsertSessionFromServer(userId, sessionId, payload, origin)
}
