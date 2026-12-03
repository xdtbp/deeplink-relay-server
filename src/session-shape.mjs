/**
 * 会话消息结构规整。
 *
 * 背景：官方网页记录与客户端副本合并时，出现过两类脏数据：
 *   1. 同一条回答被存成两条 assistant（一条只有 blocks/文字片段被截断，一条是完整 content），
 *      两条 createdAt 完全相同；
 *   2. 合并按 createdAt 排序后，个别会话的「用户提问」时间戳比回答还晚，
 *      顺序变成 [回答, 回答, 提问]，网页端与导出包都跟着错。
 *
 * 这里做纯函数规整：
 *   - 连续 assistant 若时间相同且文本互相包含，合并成一条（保留更长文本，补回搜索/思考块）；
 *   - 若「同刻重复的 assistant 串」后面跟着 user，把这条 user 提到该串之前（还原提问在前）；
 *   - 去掉开头没有提问的孤立 assistant（官方格式不接受首条为 ASSISTANT）；
 *   - 重新编号 m_1..m_n 并串成线性 parent 链。
 */
const textOf = (message) => {
  if (!message) return ''
  if (message.role === 'user') return String(message.content ?? '')
  const blocks = Array.isArray(message.blocks) ? message.blocks : []
  const parts = blocks.filter((block) => block?.type === 'text' && block.text).map((block) => block.text)
  return parts.join('\n') || String(message.content ?? '')
}

const atOf = (message) => Number(message?.createdAt) || 0

// 官方网页与客户端对引用标记的处理不同（[citation:2] / 直接去掉），比对前统一清掉
const cleanText = (text) => text
  .replace(/\[citation:[^\]]*\]/gi, '')
  .replace(/\[\d+\]/g, '')
const head = (text) => cleanText(text).replace(/\s+/g, ' ').trim().slice(0, 120)

const similarText = (a, b) => {
  const ta = head(textOf(a))
  const tb = head(textOf(b))
  if (!ta && !tb) return true
  if (ta === tb) return true
  return (ta && tb && (ta.includes(tb) || tb.includes(ta)))
}

/** 合并两条重复回答：取更长的一条为底，补回另一条独有的辅助块 */
const mergeAssistant = (a, b) => {
  const base = textOf(a).length >= textOf(b).length ? a : b
  const other = base === a ? b : a
  const blocks = Array.isArray(base.blocks) ? base.blocks.filter(Boolean).slice() : []
  const types = new Set(blocks.map((block) => block.type))
  for (const block of other.blocks ?? []) {
    if (!block || block.type === 'text' || types.has(block.type)) continue
    blocks.push(block)
    types.add(block.type)
  }
  // 搜索块放最前面，阅读顺序与网页端一致
  blocks.sort((x, y) => (x.type === 'search' ? -1 : y.type === 'search' ? 1 : 0))
  return {
    ...base,
    content: textOf(base),
    blocks,
    thinking: base.thinking ?? other.thinking ?? null,
    search: Boolean(base.search || other.search),
  }
}

const dedupeAssistants = (list) => {
  const out = []
  for (const message of list.slice().sort((a, b) => atOf(a) - atOf(b))) {
    const prev = out[out.length - 1]
    if (
      prev &&
      Math.abs(atOf(prev) - atOf(message)) <= 2000 &&
      similarText(prev, message)
    ) {
      out[out.length - 1] = mergeAssistant(prev, message)
      continue
    }
    out.push(message)
  }
  return out
}

/** 二分找时间上最近的 user，等距时取更早的那个（提问在回答之前） */
const nearestUser = (users, at) => {
  let lo = 0
  let hi = users.length - 1
  if (!users.length) return -1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (atOf(users[mid]) < at) lo = mid + 1
    else hi = mid
  }
  // lo 是第一个 >= at 的；比较 lo 与 lo-1
  const candidates = [Math.max(0, lo - 1), lo]
  let best = candidates[0]
  let bestGap = Math.abs(atOf(users[best]) - at)
  for (const index of candidates) {
    const gap = Math.abs(atOf(users[index]) - at)
    // 等距（回答时间正好在两次提问中间）归给更早的提问，保持时间顺序
    if (gap < bestGap || (gap === bestGap && index < best)) {
      best = index
      bestGap = gap
    }
  }
  return best
}

/**
 * 以「提问」为中心重组对话：
 *   - 每条回答归给时间上最近的那个提问（同刻等距时归给更早的提问）；
 *   - 输出顺序按提问时间，提问在前、回答在后；
 *   - 同一提问下的重复回答先合并，再按时间排。
 * 这样既能修「回答跑到提问前面」，也不会误伤正常的 [提问, 回答, 提问, 回答]。
 */
export const normalizeMessages = (input) => {
  const messages = (Array.isArray(input) ? input : []).filter(
    (message) => message && (message.role === 'user' || message.role === 'assistant')
  )
  const users = messages.filter((message) => message.role === 'user').sort((a, b) => atOf(a) - atOf(b))
  if (!users.length) return []
  const assistants = messages.filter((message) => message.role === 'assistant')
  const turns = users.map((user) => ({ user, assistants: [] }))
  for (const message of assistants) {
    const index = nearestUser(users, atOf(message))
    if (index >= 0) turns[index].assistants.push(message)
  }

  const out = []
  for (const turn of turns) {
    out.push(turn.user)
    for (const message of dedupeAssistants(turn.assistants)) out.push(message)
  }
  // 官方客户端要求 USER / ASSISTANT 严格交替，连续同角色合并掉
  return enforceAlternation(out).map((message, index) => ({
    ...message,
    id: `m_${index + 1}`,
    parentId: index > 0 ? `m_${index}` : null,
  }))
}

/** 连续两条提问合并成一条（官方格式要求 USER/ASSISTANT 严格交替） */
const mergeUsers = (a, b) => ({
  ...a,
  content: [a.content, b.content].map((text) => String(text ?? '')).filter(Boolean).join('\n\n'),
  files: [...(a.files ?? []), ...(b.files ?? [])],
  createdAt: Math.min(atOf(a) || Infinity, atOf(b) || Infinity) || atOf(a) || atOf(b),
})

/** 连续两条回答合并：文本按顺序拼接，辅助块去重 */
const mergeAssistantsConcat = (a, b) => {
  const blocks = []
  const seen = new Set()
  for (const block of [...(a.blocks ?? []), ...(b.blocks ?? [])]) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text') continue
    const key = `${block.type}|${block.text ?? block.query ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    blocks.push(block)
  }
  const text = [textOf(a), textOf(b)].filter(Boolean).join('\n\n')
  blocks.unshift({ type: 'text', text })
  const thinking = [a.thinking, b.thinking].filter(Boolean).join('\n\n')
  return {
    ...a,
    content: text,
    blocks,
    thinking: thinking || null,
    search: Boolean(a.search || b.search),
    createdAt: atOf(a) || atOf(b) || Date.now(),
  }
}

const enforceAlternation = (list) => {
  const out = []
  for (const message of list) {
    const prev = out[out.length - 1]
    if (prev && prev.role === message.role) {
      out[out.length - 1] = message.role === 'user' ? mergeUsers(prev, message) : mergeAssistantsConcat(prev, message)
      continue
    }
    out.push(message)
  }
  return out
}

/** 判断两条消息文本是否几乎一样，供合并时去重 */
export const sameText = (a, b) => head(textOf(a)) === head(textOf(b))
