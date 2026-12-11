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
  // 官方 API 用秒，导出包用 ISO 字符串；小于 1e12 视为秒。
  // 官方秒值常带小数（1796889307.3479），乘 1000 会得到浮点时间戳；
  // 严格类型的客户端按 Long 解析会整条会话失败（空白页），这里统一取整。
  return Math.round(n < 1e12 ? n * 1000 : n)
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
export const listRemoteSessions = async (token, cursor = '', { pinned = false } = {}) => {
  const base = `/api/v0/chat_session/fetch_page?lte_cursor.pinned=${pinned ? 'true' : 'false'}`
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

/**
 * 官方全部会话（含置顶）。置顶会话在官方接口里是单独一页（`pinned=true`），
 * 老版本只翻了 `pinned=false`，所以「在网页上置顶的会话」在列表里根本取不到。
 * 这里先取置顶桶，再取普通桶，按置顶优先 + 更新时间倒序返回。
 */
export const listAllRemoteSessions = async (token, { maxPages = 200, paceMs = 0 } = {}) => {
  const out = []
  const seen = new Set()
  const collect = async (pinned) => {
    let cursor = ''
    for (let page = 0; page < Math.max(1, maxPages); page += 1) {
      const listed = await listRemoteSessions(token, cursor, { pinned })
      for (const item of listed.sessions) {
        if (seen.has(item.id)) continue
        seen.add(item.id)
        out.push(item)
      }
      if (!listed.hasMore || !listed.cursor || listed.cursor === cursor) break
      cursor = String(listed.cursor)
      // 翻页之间留一点间隔，避免一次性打满官方接口被 429
      if (paceMs > 0) await new Promise((resolve) => setTimeout(resolve, paceMs))
    }
  }
  await collect(true)
  await collect(false)
  out.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || (Number(b.updatedAt) - Number(a.updatedAt)))
  return out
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

/** 官方文件名可能是 percent-encoding / UTF-8 被当 latin1 读出来的乱码，统一还原 */
const fixFileName = (value) => {
  const text = asText(value, 200)
  if (!text) return ''
  if (/%[0-9A-Fa-f]{2}/.test(text)) {
    try {
      const decoded = decodeURIComponent(text)
      if (decoded && decoded !== text) return decoded
    } catch { /* 不是合法编码 */ }
  }
  if (/[\u00c0-\u00ff]{2,}/.test(text)) {
    try {
      const decoded = Buffer.from(text, 'latin1').toString('utf8')
      if (decoded && !decoded.includes('\uFFFD') && /[\u4e00-\u9fa5]/.test(decoded)) return decoded
    } catch { /* 保持原样 */ }
  }
  return text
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
 *
 * 官网文件服务会偶发 429/5xx/连接重置；这里按「类型 × 重试」两层循环：
 *   - 429/5xx/网络错误：退避后重试（最多 3 次，尊重 Retry-After）；
 *   - 400/401/403/404：这一种 ty 拿不到，直接换另一种类型。
 * 上层（archiveRemoteFiles）把最终失败记成 archived=false，补齐任务会再次尝试。
 */
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const downloadRemoteFile = async (token, fileId, { isImage = false, name = '', entry = null } = {}) => {
  if (!fileId) throw failure('附件缺少 id', 0, 'file')
  const fresh = await freshFileEntry(token, fileId, entry && entry.signed_path ? entry : null)
  const order = isImage ? ['p', 'r'] : ['r', 'p']
  const ATTEMPTS = 3
  let last = ''
  for (const type of order) {
    const url = remoteFileUrl(fresh, type)
    if (!url) {
      last = '没有可用的签名地址'
      continue
    }
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      try {
        const res = await fetch(url, { headers: FILE_HEADERS, signal: AbortSignal.timeout(config.dsweb.timeoutMs) })
        if (res.ok) {
          const data = Buffer.from(await res.arrayBuffer())
          if (!data.length) {
            last = '文件内容为空'
            break
          }
          return {
            data,
            name: fixFileName(fresh?.file_name ?? name ?? 'attachment'),
            mime: String(fresh?.mime_type ?? res.headers.get('content-type') ?? ''),
          }
        }
        last = `HTTP ${res.status}`
        // 4xx（429 除外）说明这种 ty / 签名就是取不到，换下一种类型
        if (res.status !== 429 && res.status < 500) break
        if (attempt < ATTEMPTS - 1) {
          const retryAfter = Number(res.headers.get('retry-after') ?? 0)
          await sleepMs(retryAfter > 0 ? Math.min(retryAfter * 1000, 8000) : 600 * (attempt + 1))
        }
      } catch (error) {
        last = error?.message ?? String(error)
        if (attempt < ATTEMPTS - 1) await sleepMs(600 * (attempt + 1))
      }
    }
  }
  throw failure(`附件下载失败：${last || '未知错误'}`, 0, 'file')
}

/** 官方 THINK 片段会在正文里夹带英文搜索状态（Found 14 web pages），渲染前清掉 */
const SEARCH_STATUS_RE = /(?:Found|Read|Searched)\s+\d+\s+web\s+pages?\s*/gi
const stripSearchStatus = (value) => String(value ?? '').replace(SEARCH_STATUS_RE, '')

/** 引用匹配只认去掉锚点后的地址：官方 references 常带 #1#2 之类的片段锚点 */
const plainUrl = (value) => String(value ?? '').split('#')[0].replace(/\/+$/, '')

/** 旧版搜索结果的发布时间是秒级时间戳；统一转成 RFC 3339 字符串 */
const publishedAtOf = (value) => {
  if (value == null || value === '') return null
  const text = String(value)
  if (/^\d+(\.\d+)?$/.test(text)) {
    const ms = Number(text) < 1e12 ? Number(text) * 1000 : Number(text)
    return new Date(ms).toISOString()
  }
  return text.slice(0, 60)
}

const searchResultsOf = (fragment, image) => {
  const list = Array.isArray(fragment?.results) ? fragment.results.slice(0, 60) : []
  const output = []
  for (const item of list) {
    const url = image ? (item?.source_page_url ?? item?.url) : item?.url
    if (!url) continue
    output.push({
      title: asText(item?.title, 160),
      url: asText(url, 600),
      snippet: asText(item?.snippet, 240),
      site_icon: asText(item?.site_icon ?? '', 300) || null,
      site_name: asText(item?.site_name ?? '', 120) || null,
      published_at: publishedAtOf(item?.published_at),
      cite_index: Number(item?.cite_index) || 0,
    })
  }
  return output
}

/**
 * 官方正文里的 [reference:N] / [citation:N] → 客户端认识的 [citation:M]。
 * M 与客户端来源列表的编号一致：按搜索块、搜索结果的出现顺序去重编号。
 */
const citationIndexer = (blocks) => {
  const ordered = []
  const byIndex = new Map()
  const seen = new Set()
  for (const block of blocks) {
    if (block?.type !== 'search' && block?.type !== 'image_search') continue
    for (const result of block.results ?? []) {
      const key = plainUrl(result?.url)
      if (!key) continue
      if (!seen.has(key)) {
        seen.add(key)
        ordered.push(result.url)
      }
      if (result?.cite_index && !byIndex.has(result.cite_index)) {
        byIndex.set(result.cite_index, result.url)
      }
    }
  }
  const positionOf = (url) => {
    const key = plainUrl(url)
    return key ? ordered.findIndex((item) => plainUrl(item) === key) : -1
  }
  return { ordered, byIndex, positionOf }
}

const mapCitationTokens = (text, references, indexer) =>
  String(text ?? '').replace(/\[(reference|citation):(\d+)\]/g, (_match, kind, raw) => {
    const n = Number(raw)
    let url = ''
    if (kind === 'reference') {
      const ref = Array.isArray(references) ? references[n] : null
      url = Array.isArray(ref?.urls) ? String(ref.urls[0] ?? '') : ''
    } else {
      url = indexer.byIndex.get(n) || ''
      if (!url && n >= 1 && n <= indexer.ordered.length) url = indexer.ordered[n - 1]
    }
    const at = indexer.positionOf(url)
    return at >= 0 ? `[citation:${at + 1}]` : ''
  })

/** 单个官方消息 → 助手消息；versions 由调用方按同一提问的兄弟消息补齐 */
const assistantMessageOf = (item) => {
  const fragments = Array.isArray(item?.fragments) ? item.fragments : []
  const raw = []
  for (const fragment of fragments) {
    const type = String(fragment?.type ?? '')
    const text = String(fragment?.content ?? '')
    if (type === 'THINK') {
      if (text) raw.push({ type: 'thinking', text, references: fragment.references })
      continue
    }
    if (type === 'RESPONSE' || type === 'TEMPLATE_RESPONSE') {
      if (text) raw.push({ type: 'text', text, template: type === 'TEMPLATE_RESPONSE', references: fragment.references })
      continue
    }
    if (type === 'TOOL_SEARCH' || type === 'TOOL_IMAGE_SEARCH' || type === 'SEARCH') {
      const image = type === 'TOOL_IMAGE_SEARCH'
      const results = searchResultsOf(fragment, image)
      if (results.length) raw.push({ type: image ? 'image_search' : 'search', query: asText(fragment.queries, 300), results })
      continue
    }
    if (type === 'TOOL_OPEN') {
      raw.push({ type: 'tool_open', name: asText(fragment.title, 60) || '打开网页' })
      continue
    }
    if (type === 'TIP' && text) {
      raw.push({ type: 'note', text, style: 'INFO' })
      continue
    }
    if (type === 'CONTENT_RISK' && text) {
      raw.push({ type: 'note', text, style: 'WARNING' })
    }
  }
  const indexer = citationIndexer(raw)
  const blocks = []
  for (const block of raw) {
    if (block.type === 'thinking') {
      const thinking = stripSearchStatus(block.text)
      if (thinking) blocks.push({ type: 'thinking', text: thinking })
    } else if (block.type === 'text') {
      const text = mapCitationTokens(stripSearchStatus(block.text), block.references, indexer)
      if (text) blocks.push({ type: 'text', text, ...(block.template ? { template: true } : {}) })
    } else {
      blocks.push(block)
    }
  }
  if (!blocks.length) {
    const fallback = stripSearchStatus(item?.content ?? '')
    if (fallback) blocks.push({ type: 'text', text: fallback })
  }
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
  const thinking = blocks.filter((b) => b.type === 'thinking').map((b) => b.text).join('')
  return {
    role: 'assistant',
    content: text,
    blocks,
    thinking: thinking || null,
    status: 'done',
    createdAt: normalizeTime(item?.inserted_at) || undefined,
    officialId: String(item?.message_id ?? item?.id ?? ''),
    officialParentId: item?.parent_id == null ? null : String(item.parent_id),
  }
}

/** 官方 history_messages → 本项目 payload（当前分支 + 同提问下的全部回答版本） */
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

  // 助手消息按提问（parent_id）分组；同一提问下的全部回答正是官方保留的重新生成版本
  const siblingsOf = (item) =>
    list
      .filter(
        (candidate) =>
          String(candidate?.role ?? '').toUpperCase() === 'ASSISTANT' &&
          String(candidate?.parent_id ?? '') === String(item?.parent_id ?? '') &&
          (Array.isArray(candidate?.fragments) ? candidate.fragments.length > 0 : Boolean(candidate?.content))
      )
      .sort(
        (a, b) =>
          normalizeTime(a?.inserted_at) - normalizeTime(b?.inserted_at) ||
          Number(a?.message_id ?? a?.id ?? 0) - Number(b?.message_id ?? b?.id ?? 0)
      )

  const messages = []
  for (const item of chain) {
    const role = String(item?.role ?? '').toUpperCase()
    if (role === 'USER') {
      const fragments = Array.isArray(item?.fragments) ? item.fragments : []
      const text = fragments.filter((f) => f?.type === 'REQUEST').map((f) => String(f.content ?? '')).join('\n')
      const files = []
      for (const fragment of fragments) {
        if (fragment?.type !== 'FILE' || !Array.isArray(fragment.files)) continue
        for (const entry of fragment.files) {
          const id = fileIdOf(entry)
          files.push({
            remoteId: id,
            id,
            kind: entry?.is_image ? 'image' : 'file',
            name: fixFileName(entry?.file_name ?? '附件').slice(0, 160),
            mime: String(entry?.mime_type ?? ''),
            size: Number(entry?.file_size ?? 0) || 0,
            width: Number(entry?.width ?? 0) || 0,
            height: Number(entry?.height ?? 0) || 0,
            archived: false,
            signedPath: String(entry?.signed_path ?? ''),
          })
        }
      }
      if (!text && !files.length) continue
      messages.push({
        role: 'user',
        content: text,
        files,
        createdAt: normalizeTime(item?.inserted_at) || undefined,
        officialId: String(item?.message_id ?? item?.id ?? ''),
        officialParentId: item?.parent_id == null ? null : String(item.parent_id),
        remoteMessageId: String(item?.message_id ?? item?.id ?? ''),
      })
      continue
    }
    if (role !== 'ASSISTANT') continue

    const activeId = String(item?.message_id ?? item?.id ?? '')
    const siblings = siblingsOf(item)
    if (!siblings.some((candidate) => String(candidate?.message_id ?? candidate?.id ?? '') === activeId)) {
      siblings.push(item)
      siblings.sort(
        (a, b) =>
          normalizeTime(a?.inserted_at) - normalizeTime(b?.inserted_at) ||
          Number(a?.message_id ?? a?.id ?? 0) - Number(b?.message_id ?? b?.id ?? 0)
      )
    }
    const built = siblings.map((sibling) => assistantMessageOf(sibling))
    const answerHasText = (message) =>
      (message.blocks ?? []).some(
        (block) =>
          (block.type === 'text' && String(block.text ?? '').trim()) ||
          (block.type === 'thinking' && String(block.text ?? '').trim())
      )
    // 官方落库过程中会短暂出现没有正文的兄弟消息：不当作版本，避免空白/幽灵版本
    const completeIndexes = built.map((_, index) => index).filter((index) => answerHasText(built[index]))
    let activeIndex = Math.max(0, built.findIndex((message) => message.officialId === activeId))
    if (!answerHasText(built[activeIndex])) {
      const fallbackIndex = completeIndexes[completeIndexes.length - 1]
      if (fallbackIndex !== undefined) {
        activeIndex = fallbackIndex
      }
    }
    const active = built[activeIndex]
    if (!active) continue
    const versionIndexes = completeIndexes.length ? completeIndexes : [activeIndex]
    if (versionIndexes.length > 1) {
      const versions = versionIndexes.map((index) => {
        const message = built[index]
        return {
          id: `v_${message.officialId}`,
          content: message.content,
          thinking: message.thinking || '',
          blocks: message.blocks,
          createdAt: message.createdAt,
          remoteMessageId: message.officialId,
        }
      })
      active.versions = versions
      active.activeVersionId = `v_${active.officialId}`
    }
    active.remoteMessageId = active.officialId
    messages.push(active)
  }

  const createdAt = normalizeTime(session.inserted_at) || normalizeTime(messages[0]?.createdAt) || Date.now()
  const firstUser = messages.find((message) => message.role === 'user')
  const title = cleanSessionTitle(session.title, String(firstUser?.content ?? '').slice(0, 60) || '官方会话')
  return {
    id: String(session.id ?? ''),
    title: title.slice(0, 255) || '官方会话',
    pinned: Boolean(session.pinned),
    createdAt,
    updatedAt: normalizeTime(session.updated_at) || createdAt,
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

/* ------------------------------------------------------------ 附件合并 */

const fileArchived = (file) => file?.archived === true || String(file?.id ?? '').startsWith('file_')

/** 附件身份：优先官方 id，其次本地归档 id，最后用 文件名+大小 */
const fileKey = (file) => {
  const remote = String(file?.remoteId ?? '').trim()
  if (remote) return `r:${remote}`
  const id = String(file?.id ?? '').trim()
  if (id.startsWith('file_')) return `l:${id}`
  return `n:${String(file?.name ?? '')}|${Number(file?.size) || 0}`
}

/**
 * 合并两份附件列表：同一份附件优先保留「已归档」的那条（本地 id 可被 WebUI 直接取图），
 * 未归档的再用另一端的元数据补全字段。
 */
export const mergeFileLists = (a = [], b = []) => {
  const out = []
  const at = new Map()
  const add = (file) => {
    if (!file || typeof file !== 'object') return
    const key = fileKey(file)
    const prev = at.get(key)
    if (!prev) {
      at.set(key, file)
      out.push(file)
      return
    }
    const winner = fileArchived(file) && !fileArchived(prev) ? file : prev
    const merged = { ...prev, ...winner }
    // 两端都已归档：保留本地已有 id，避免每次合并都换 id 让客户端重复下载
    if (fileArchived(prev) && fileArchived(file)) {
      merged.id = String(prev.id ?? '').startsWith('file_') ? prev.id : file.id
      merged.archived = true
    }
    if (!merged.remoteId) merged.remoteId = prev.remoteId || file.remoteId || ''
    if (!merged.name) merged.name = prev.name || file.name || ''
    if (!merged.size) merged.size = Number(prev.size || file.size) || 0
    if (!merged.mime) merged.mime = prev.mime || file.mime || ''
    if (!merged.kind) merged.kind = prev.kind || file.kind || ''
    const pos = out.indexOf(prev)
    if (pos >= 0) out[pos] = merged
    at.set(key, merged)
  }
  for (const file of Array.isArray(a) ? a : []) add(file)
  for (const file of Array.isArray(b) ? b : []) add(file)
  return out
}

/**
 * 合并本地与官方副本：
 *   - 按 createdAt 从旧到新排序；
 *   - 同一时刻、同样的文字视为同一条消息（本地优先，附件按「已归档优先」合并，
 *     这样「补齐附件」把远端新归档的 id 写回本地消息，WebUI 立刻能取图）；
 *   - 重新编号并串成线性链，保证 UI 与客户端都能正常渲染。
 */
export const mergePayloads = (local, remote) => {
  const merged = []
  const byKey = new Map()
  for (const message of [...(local?.messages ?? []), ...(remote?.messages ?? [])]) {
    if (!message || typeof message !== 'object') continue
    const key = mergeKey(message)
    const prev = byKey.get(key)
    if (prev) {
      // 同一条消息：补全文本 / 思考 / blocks，附件按归档优先合并
      if (!String(prev.content ?? '') && String(message.content ?? '')) prev.content = message.content
      if (!prev.thinking && message.thinking) prev.thinking = message.thinking
      if (!(prev.blocks ?? []).length && (message.blocks ?? []).length) prev.blocks = message.blocks
      const files = mergeFileLists(prev.files ?? [], message.files ?? [])
      if (files.length) prev.files = files
      continue
    }
    byKey.set(key, message)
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
