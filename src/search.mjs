/**
 * 会话搜索：把 payload 里「用户真正能感知到的文字」全部抽出来，再做多关键词匹配。
 *
 * 为什么不能只拼 `content` + `blocks[].text`：
 *   - 助手回复的思考过程在 `message.thinking` / `block.thinking`；
 *   - 联网搜索的来源标题、摘要、命中词在 `block.results` / `block.citations`；
 *   - 工具调用参数、附件文件名也在 payload 里。
 * 只搜前两者会漏掉大量命中（实测同一个词可差 3 倍），用户就会觉得「结果怎么只有一点点」。
 *
 * 匹配语义：查询词按空白切分，**所有词都要出现**（AND）。中文没有空格，通常就是一个词，
 * 行为和原来的整串包含一致；英文/多词查询不再要求连续短语。
 */
import { config } from './config.mjs'

const MAX_PARTS = 4000

const push = (parts, value) => {
  if (typeof value === 'string' && value && parts.length < MAX_PARTS) parts.push(value)
}

const walkBlock = (block, parts) => {
  if (!block || typeof block !== 'object') return
  push(parts, block.text)
  push(parts, block.thinking)
  push(parts, block.query)
  push(parts, block.name)
  push(parts, block.template)
  // 工具结果块（web_search_result / web_fetch_result）把标题、摘要放在顶层
  push(parts, block.title)
  push(parts, block.snippet)
  if (Array.isArray(block.results)) {
    for (const item of block.results) {
      push(parts, item?.title)
      push(parts, item?.snippet)
    }
  }
  if (Array.isArray(block.citations)) {
    for (const item of block.citations) {
      push(parts, item?.title)
      push(parts, item?.snippet)
    }
  }
  if (typeof block.content === 'string') push(parts, block.content)
  else if (Array.isArray(block.content)) for (const item of block.content) walkBlock(item, parts)
  else if (block.content && typeof block.content === 'object') walkBlock(block.content, parts)
}

/** 抽取一条会话的可搜索文本；payload 可能为 null（解码失败 / 已删除） */
export const collectSessionText = (payload) => {
  if (!payload || typeof payload !== 'object') return ''
  const parts = []
  if (Array.isArray(payload.messages)) {
    for (const message of payload.messages) {
      if (!message || typeof message !== 'object') continue
      push(parts, message.content)
      push(parts, message.thinking)
      if (Array.isArray(message.files)) {
        for (const file of message.files) push(parts, file?.name)
      }
      // 旧版客户端把联网搜索放在 message.search
      if (message.search && typeof message.search === 'object') {
        push(parts, message.search.query)
        if (Array.isArray(message.search.results)) {
          for (const item of message.search.results) push(parts, item?.title)
        }
      }
      if (Array.isArray(message.blocks)) {
        for (const block of message.blocks) walkBlock(block, parts)
      }
    }
  }
  return parts.join('\n')
}

/** 查询词切分：全角空格 / 换行也算分隔符；去重、限长、限数量 */
export const tokenizeQuery = (raw, maxTokens = 8, maxTokenLength = 100) => {
  const text = String(raw ?? '').replace(/[\s\u3000]+/g, ' ').trim().toLowerCase()
  if (!text) return []
  const tokens = []
  for (const piece of text.split(' ')) {
    if (!piece) continue
    const token = piece.slice(0, maxTokenLength)
    if (!tokens.includes(token)) tokens.push(token)
    if (tokens.length >= maxTokens) break
  }
  return tokens
}

const buildSnippet = (text, at, tokenLength) => {
  const from = Math.max(0, at - 60)
  const to = Math.min(text.length, at + tokenLength + 160)
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ').trim()
}

/**
 * 判断一条会话是否命中。
 * @param {{title: string, text: string}} item
 * @param {string[]} tokens
 * @returns {{matchIn: 'title'|'body', snippet: string}|null}
 */
export const matchSession = (item, tokens) => {
  if (!tokens.length) return null
  const title = String(item.title ?? '')
  const text = String(item.text ?? '')
  const lowerTitle = title.toLowerCase()
  const lowerText = text.toLowerCase()

  for (const token of tokens) {
    if (!lowerTitle.includes(token) && !lowerText.includes(token)) return null
  }

  const allInTitle = tokens.every((token) => lowerTitle.includes(token))
  if (allInTitle) {
    return { matchIn: 'title', snippet: title.slice(0, 300) }
  }
  const anchor = tokens.find((token) => lowerText.includes(token))
  const at = lowerText.indexOf(anchor)
  return {
    matchIn: 'body',
    snippet: at >= 0 ? buildSnippet(text, at, anchor.length) : title.slice(0, 300),
  }
}

/* ------------------------------------------------------------ 文本缓存 */
/**
 * 解压 + JSON.parse 是搜索的主要开销（1500 条会话约 0.7 秒）。
 * 按 id:rev 缓存抽取后的文本，重复搜索只做字符串匹配（约 50 毫秒）。
 * 容量按字符数限制，超了从最早写入的开始淘汰，避免长期运行吃满内存。
 */
const CACHE = new Map()
let cachedChars = 0
const CACHE_LIMIT = Math.max(1_000_000, Number(config.search.cacheChars) || 24_000_000)

export const cachedSessionText = (key, build) => {
  const hit = CACHE.get(key)
  if (hit !== undefined) {
    // 触碰一次，保持 LRU 顺序
    CACHE.delete(key)
    CACHE.set(key, hit)
    return hit
  }
  let text = ''
  try {
    text = build() || ''
  } catch {
    text = ''
  }
  cachedChars += text.length
  CACHE.set(key, text)
  while (cachedChars > CACHE_LIMIT && CACHE.size > 1) {
    const oldest = CACHE.keys().next().value
    const value = CACHE.get(oldest) ?? ''
    cachedChars -= value.length
    CACHE.delete(oldest)
  }
  return text
}

/** 测试 / 诊断用：当前缓存状态 */
