/**
 * DeepSeek 网页版（chat.deepseek.com）历史会话读取。
 *
 * 认证方式与社区导出扩展一致：用浏览器 localStorage.userToken 里的 Bearer 令牌。
 * 服务端直接请求官方 API，不需要无头浏览器；令牌用 SecretBox 加密落库。
 *
 * 官方接口：
 *   GET /api/v0/chat_session/fetch_page?lte_cursor.pinned=false[&lte_cursor.updated_at=…]
 *   GET /api/v0/chat/history_messages?chat_session_id=…&cache_version=0
 *
 * 只读：不会向官方账号写入任何内容。
 */
import { config } from './config.mjs'
import { normalizeMessages } from './session-shape.mjs'
import { cleanSessionTitle } from './session-title.mjs'

const normalizeTime = (value) => {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) {
    const parsed = Date.parse(String(value ?? ''))
    return Number.isFinite(parsed) ? parsed : 0
  }
  // 官方 API 用秒，导出包用 ISO 字符串；小于 1e12 视为秒
  return n < 1e12 ? n * 1000 : n
}

const QUOTA_RE = /(限额|上限|额度|次数|频率|过于频繁|稍后再试|rate.?limit|too many|quota|exceeded|server is busy|usage limit|limit reached|insufficient)/i
const failure = (message, status = 0, code = '') => {
  const error = Object.assign(new Error(message), { status, code })
  if (status === 429 || QUOTA_RE.test(String(message))) error.quota = true
  return error
}

/** 统一请求官方 API：解包 data.biz_data，非 0 业务码转成可读错误 */
const call = async (token, path, { timeoutMs = config.dsweb.timeoutMs } = {}) => {
  let res
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      res = await fetch(`${config.dsweb.base}${path}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) relay-server',
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)))
        continue
      }
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw failure('连接 DeepSeek 超时，请检查服务器网络', 0, 'timeout')
      }
      throw failure(`连接 DeepSeek 失败：${error.message}`, 0, 'network')
    }
    // 官方限流 / 网关抖动：退避重试；401/403 立即失败
    if ((res.status === 429 || res.status >= 500) && attempt < 2) {
      const retryAfter = Number(res.headers.get('retry-after') ?? 0)
      await new Promise((resolve) => setTimeout(resolve, retryAfter > 0 ? retryAfter * 1000 : 1000 * (attempt + 1)))
      continue
    }
    break
  }
  if (!res) throw failure('连接 DeepSeek 失败', 0, 'network')
  if (res.status === 401 || res.status === 403) {
    throw failure('令牌无效或已过期，请重新从浏览器复制 userToken', res.status, 'invalid_token')
  }
  if (!res.ok) throw failure(`DeepSeek 返回 HTTP ${res.status}`, res.status, 'http')
  let json
  try {
    json = await res.json()
  } catch {
    throw failure('DeepSeek 返回的不是 JSON（可能被网关拦截）', res.status, 'bad_json')
  }
  if (json?.code !== 0) {
    throw failure(json?.msg || `DeepSeek 业务错误 ${json?.code}`, 200, 'biz')
  }
  if (json?.data?.biz_code !== 0) {
    throw failure(json?.data?.biz_msg || `DeepSeek 业务错误 ${json?.data?.biz_code}`, 200, 'biz')
  }
  return json.data.biz_data ?? {}
}

/** 会话列表一页；cursor 传上一页最后一条的 updated_at 原始值 */
export const listRemoteSessions = async (token, cursor = '') => {
  const base = '/api/v0/chat_session/fetch_page?lte_cursor.pinned=false'
  const path = cursor ? `${base}&lte_cursor.updated_at=${encodeURIComponent(cursor)}` : base
  const data = await call(token, path)
  const items = Array.isArray(data.chat_sessions) ? data.chat_sessions : []
  return {
    sessions: items.map((item) => ({
      id: String(item.id ?? ''),
      title: String(item.title ?? '').slice(0, 200),
      pinned: Boolean(item.pinned),
      createdAt: normalizeTime(item.inserted_at),
      updatedAt: normalizeTime(item.updated_at),
      cursor: item.updated_at,
    })).filter((item) => item.id),
    hasMore: Boolean(data.has_more),
    cursor: items.length ? items[items.length - 1].updated_at : '',
  }
}

/** 官方字段有时是字符串、有时是对象/数组，统一转成可读文本 */
const asText = (value, max = 300) => {
  if (value == null) return ''
  if (typeof value === 'string') return value.slice(0, max)
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.map((item) => asText(item, max)).filter(Boolean).join(' / ').slice(0, max)
  if (typeof value === 'object') {
    for (const key of ['text', 'title', 'name', 'query', 'content', 'url', 'snippet']) {
      if (typeof value[key] === 'string' && value[key]) return value[key].slice(0, max)
    }
  }
  return ''
}

const fileIdOf = (entry) => {
  for (const key of ['file_id', 'id', 'storage_id']) {
    if (typeof entry?.[key] === 'string' && entry[key]) return entry[key]
  }
  return ''
}

/**
 * 官方附件原件下载。
 *
 * history_messages 只给元数据，真正的字节要去文件服务：
 *   https://files.deepseek.com/api + signed_path + &ty=p（图片）/ &ty=r（其它文件）
 * signed_path 里的 state 有有效期，过期就重新 fetch_files 换一份。
 */
const FILE_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
}

export const remoteFileUrl = (entry, type) => {
  const signed = String(entry?.signed_path ?? entry?.signedPath ?? '')
  if (!signed) return ''
  const sep = signed.includes('?') ? '&' : '?'
  return `${config.dsweb.filesBase}${signed}${sep}ty=${type}`
}

/** 取一份最新的签名信息；失败时退回历史里的条目 */
const freshFileEntry = async (token, fileId, fallback) => {
  try {
    const data = await call(token, `/api/v0/file/fetch_files?file_ids=${encodeURIComponent(fileId)}`)
    const list = Array.isArray(data?.files) ? data.files : []
    const hit = list.find((item) => item?.id === fileId) ?? list[0]
    if (hit) return hit
  } catch {
    /* 用调用方传入的兜底条目继续尝试 */
  }
  return fallback ?? null
}

/**
 * 下载一个官方附件，返回 { data, name, mime }。
 * 图片只能用 ty=p（ty=r 会 400），其它文件反过来——所以两种都试一遍。
 */
export const downloadRemoteFile = async (token, fileId, { isImage = false, name = '', entry = null } = {}) => {
  if (!fileId) throw failure('附件缺少 id', 0, 'file')
  const fresh = await freshFileEntry(token, fileId, entry && entry.signed_path ? entry : null)
  const order = isImage ? ['p', 'r'] : ['r', 'p']
  let last = ''
  for (const type of order) {
    const url = remoteFileUrl(fresh, type)
    if (!url) {
      last = '没有可用的签名地址'
      continue
    }
    try {
      const res = await fetch(url, { headers: FILE_HEADERS, signal: AbortSignal.timeout(config.dsweb.timeoutMs) })
      if (!res.ok) {
        last = `HTTP ${res.status}`
        continue
      }
      const data = Buffer.from(await res.arrayBuffer())
      if (!data.length) {
        last = '文件内容为空'
        continue
      }
      return {
        data,
        name: String(fresh?.file_name ?? name ?? 'attachment'),
        mime: String(fresh?.mime_type ?? res.headers.get('content-type') ?? ''),
      }
    } catch (error) {
      last = error?.message ?? String(error)
    }
  }
  throw failure(`附件下载失败：${last || '未知错误'}`, 0, 'file')
}

/** 官方 history_messages → 本项目 payload */
export const conversationToPayload = (detail) => {
  const session = detail?.chat_session ?? {}
  const list = Array.isArray(detail?.chat_messages) ? detail.chat_messages : []
  const byId = new Map()
  for (const message of list) byId.set(Number(message?.message_id ?? message?.id), message)
  const chain = []
  const seen = new Set()
  let cursor = byId.get(Number(session.current_message_id))
  if (!cursor) chain.push(...list)
  else {
    while (cursor && !seen.has(Number(cursor.message_id ?? cursor.id))) {
      seen.add(Number(cursor.message_id ?? cursor.id))
      chain.unshift(cursor)
      cursor = cursor.parent_id == null ? null : byId.get(Number(cursor.parent_id))
    }
  }

  const messages = []
  for (const item of chain) {
    const fragments = Array.isArray(item?.fragments) ? item.fragments : []
    const at = normalizeTime(item?.inserted_at) || undefined
    const role = String(item?.role ?? '').toUpperCase()
    if (role === 'USER') {
      const text = fragments.filter((f) => f?.type === 'REQUEST').map((f) => String(f.content ?? '')).join('\n')
      const files = []
      for (const fragment of fragments) {
        if (fragment?.type !== 'FILE' || !Array.isArray(fragment.files)) continue
        for (const entry of fragment.files) {
          const id = fileIdOf(entry)
          files.push({
            // 官方 id（file-xxx）先放在 remoteId；下载成功后再把 id 换成本地归档 id
            remoteId: id,
            id,
            kind: entry?.is_image ? 'image' : 'file',
            name: String(entry?.file_name ?? '附件').slice(0, 160),
            mime: String(entry?.mime_type ?? ''),
            size: Number(entry?.file_size ?? 0) || 0,
            width: Number(entry?.width ?? 0) || 0,
            height: Number(entry?.height ?? 0) || 0,
            archived: false,
            // 仅内存里用于下载兜底，落库前会删掉
            signedPath: String(entry?.signed_path ?? ''),
          })
        }
      }
      if (!text && !files.length) continue
      messages.push({ role: 'user', content: text, files, createdAt: at })
      continue
    }

    const blocks = []
    for (const fragment of fragments) {
      const text = String(fragment?.content ?? '')
      switch (fragment?.type) {
        case 'THINK':
          if (text) blocks.push({ type: 'thinking', text })
          break
        case 'RESPONSE':
          if (text) blocks.push({ type: 'text', text })
          break
        case 'TEMPLATE_RESPONSE':
          if (text) blocks.push({ type: 'text', text, template: true })
          break
        case 'TIP':
          if (text) blocks.push({ type: 'note', text, style: 'INFO' })
          break
        case 'CONTENT_RISK':
          if (text) blocks.push({ type: 'note', text, style: 'WARNING' })
          break
        case 'TOOL_SEARCH':
          blocks.push({
            type: 'search',
            query: asText(fragment.queries, 300),
            results: (fragment.results ?? []).slice(0, 20).map((r) => ({
              title: asText(r?.title, 160),
              url: asText(r?.url, 600),
              snippet: asText(r?.snippet, 240),
            })),
          })
          break
        case 'TOOL_IMAGE_SEARCH':
          blocks.push({
            type: 'image_search',
            query: asText(fragment.queries, 200),
            results: (fragment.results ?? []).slice(0, 20).map((r) => ({
              title: asText(r?.title, 160),
              url: asText(r?.source_page_url ?? r?.url, 600),
              snippet: asText(r?.snippet, 240),
            })),
          })
          break
        case 'TOOL_OPEN':
          blocks.push({ type: 'tool_open', name: String(fragment.title ?? '打开网页').slice(0, 60) })
          break
        default:
          break
      }
    }
    if (!blocks.length) {
      if (typeof item?.content === 'string' && item.content) blocks.push({ type: 'text', text: item.content })
      else continue
    }
    const thinking = blocks.filter((b) => b.type === 'thinking').map((b) => b.text).join('')
    messages.push({
      role: 'assistant',
      content: blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n'),
      blocks,
      thinking: thinking || null,
      status: 'done',
      createdAt: at,
    })
  }

  const createdAt = normalizeTime(session.inserted_at) || normalizeTime(messages[0]?.createdAt) || Date.now()
  // 网页给 API 会话生成的标题带「日期,星期,,Web,中文」前缀，这里剥掉再用首句兜底
  const firstUser = messages.find((message) => message.role === 'user')
  const title = cleanSessionTitle(session.title, String(firstUser?.content ?? '').slice(0, 60) || '官方会话')
  return {
    id: String(session.id ?? ''),
    title: title.slice(0, 255) || '官方会话',
    pinned: Boolean(session.pinned),
    createdAt,
    updatedAt: normalizeTime(session.updated_at) || createdAt,
    // 客户端要求每条消息都有字符串 id 与线性 parentId；官方原始数据没有，统一在这里补齐
    messages: normalizeMessages(messages),
    source: 'deepseek-web',
  }
}

/** 限额探测：刷新一次会话列表，看返回里有没有 quota 相关标记 */
export const probeQuota = async (token) => {
  try {
    const res = await fetch(`${config.dsweb.base}/api/v0/chat_session/fetch_page?lte_cursor.pinned=false`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) relay-server',
      },
      signal: AbortSignal.timeout(8000),
    })
    if (res.status === 401 || res.status === 403) return { limited: false, unauthorized: true, status: res.status }
    if (res.status === 429) return { limited: true, reason: 'HTTP 429' }
    const text = await res.text()
    if (/"quota_exceeded"\s*:\s*(true|1)/i.test(text)) return { limited: true, reason: 'quota_exceeded' }
    const message = text.match(/"quota_exceeded_message"\s*:\s*"([^"]{1,120})"/i)?.[1] ?? ''
    if (message) return { limited: true, reason: message }
    if (/(今日|每日|当天).{0,8}(额度|次数).{0,10}(用完|上限|已达)/.test(text)) {
      return { limited: true, reason: '额度已用完' }
    }
    return { limited: false }
  } catch {
    return { limited: false }
  }
}

export const fetchRemoteConversation = async (token, id) => {
  const data = await call(token, `/api/v0/chat/history_messages?chat_session_id=${encodeURIComponent(id)}&cache_version=0`)
  const payload = conversationToPayload(data)
  if (!payload.id) payload.id = id
  return payload
}

const messageText = (message) => {
  if (message?.role === 'user') return String(message?.content ?? '')
  const blocks = Array.isArray(message?.blocks) ? message.blocks : []
  const parts = blocks.filter((b) => b?.type === 'text' && b.text).map((b) => b.text)
  return parts.join('\n') || String(message?.content ?? '')
}

const mergeKey = (message) => {
  const text = messageText(message).replace(/\s+/g, ' ').trim().slice(0, 200)
  const at = Math.round((Number(message?.createdAt) || 0) / 2000)
  return `${message?.role === 'user' ? 'u' : 'a'}|${at}|${text}`
}

/**
 * 合并本地与官方副本：
 *   - 按 createdAt 从旧到新排序；
 *   - 同一时刻、同样的文字视为同一条消息（本地优先，保留已有附件归档 id）；
 *   - 重新编号并串成线性链，保证 UI 与客户端都能正常渲染。
 */
export const mergePayloads = (local, remote) => {
  const merged = []
  const seen = new Set()
  for (const message of [...(local?.messages ?? []), ...(remote?.messages ?? [])]) {
    const key = mergeKey(message)
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(message)
  }
  merged.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
  // 时间戳在两端并不可靠（出现过回答比提问早 5ms），按「提问为中心」重新归位并合并重复回答
  const messages = normalizeMessages(merged)
  const createdAts = messages.map((m) => Number(m.createdAt) || 0).filter(Boolean)
  return {
    ...local,
    id: local?.id || remote?.id,
    title: remote?.title || local?.title || '合并会话',
    messages,
    createdAt: Math.min(...(createdAts.length ? createdAts : [Date.now()])),
    updatedAt: Math.max(Number(local?.updatedAt) || 0, Number(remote?.updatedAt) || 0),
    source: 'merged',
  }
}
