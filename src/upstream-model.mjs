/**
 * 统一的模型命名层。
 *
 * 对外（客户端 / WebUI / 调用日志 / 回包）只用两个规范名：
 *   DeepSeek-Flash  /  DeepSeek-Pro
 * 发往官方上游时再映射成它当前实际接受的名字（见 UPSTREAM_OFFICIAL），
 * 上游改名或加新模型时只改这一张表，其余代码不用动。
 * 第三方 API 的模型名原样透传，不做任何映射。
 */
export const DEFAULT_MODEL = '默认'
export const MODEL_FLASH = 'DeepSeek-Flash'
export const MODEL_PRO = 'DeepSeek-Pro'
/** DS 网页账号专用模型名（网页接口本身不区分，仅用于客户端展示与路由） */
export const MODEL_CHAT = 'DeepSeek-Chat'
export const OFFICIAL_MODELS = [MODEL_FLASH, MODEL_PRO]

/** 规范名 → 官方上游真实模型名 */
const UPSTREAM_OFFICIAL = {
  [MODEL_FLASH]: 'deepseek-flash',
  [MODEL_PRO]: 'deepseek-v4-pro',
}

/** 客户端 / 历史配置里可能出现的别名 → 规范名（键为小写） */
const ALIASES = new Map([
  ['deepseek-flash', MODEL_FLASH],
  ['deepseek-v4-flash', MODEL_FLASH],
  ['deepseek-v4.1-flash', MODEL_FLASH],
  ['deepseek-v4.1', MODEL_FLASH],
  ['deepseek-chat', MODEL_CHAT],
  ['deepseek-chat-v3', MODEL_FLASH],
  ['deepseek-pro', MODEL_PRO],
  ['deepseek-v4-pro', MODEL_PRO],
  ['deepseek-v4.1-pro', MODEL_PRO],
  ['deepseek-reasoner', MODEL_PRO],
  ['deepseek-r1', MODEL_PRO],
])

/** 是否是「默认 / 空」这类选择 */
export const isDefaultModel = (name) => {
  const value = String(name ?? '').trim()
  return !value || value === DEFAULT_MODEL || value.toLowerCase() === 'default'
}

/** 任意写法 → 规范名；认不出来的（多为第三方模型）原样返回 */
export const canonicalModel = (name) => {
  const value = String(name ?? '').trim()
  if (!value) return ''
  return ALIASES.get(value.toLowerCase()) ?? value
}

/** 规范名 → 真正发给上游的名字；第三方原样透传 */
export const upstreamModelName = (name, kind) => {
  const value = canonicalModel(name)
  if (!value) return value
  if (String(kind ?? '') === 'thirdparty') return value
  return UPSTREAM_OFFICIAL[value] ?? value
}

/** 一块积木可用的模型列表（第一个为默认） */
export const modelsOfBlock = (block) => {
  if (!block) return []
  if (block.kind === 'dsweb') return [MODEL_CHAT]
  // 存储层可能给的是 JSON 字符串（原始行），这里统一解析
  let list = block.models
  if (typeof list === 'string') {
    try { list = JSON.parse(list || '[]') } catch { list = [] }
  }
  const raw = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()) : []
  if (String(block.kind ?? '') === 'thirdparty') return raw.map((x) => x.trim())
  const dedup = []
  for (const name of raw) {
    const value = canonicalModel(name)
    if (value && !dedup.includes(value)) dedup.push(value)
  }
  return dedup.length ? dedup : OFFICIAL_MODELS.slice()
}

export const defaultModelOf = (block) => modelsOfBlock(block)[0] || ''

/** 某用户「文字聊天」列可见的模型列表（去重，首项固定为「默认」） */
export const chatModelList = (blocks, chatRoutes, { dsEnabled = false } = {}) => {
  const map = new Map(blocks.map((block) => [block.source === 'dsh' ? 'dsh:' + block.id : block.id, block]))
  const names = []
  const push = (name) => {
    const value = canonicalModel(name)
    if (value && value !== DEFAULT_MODEL && !names.includes(value)) names.push(value)
  }
  for (const entry of chatRoutes ?? []) {
    const id = typeof entry === 'string' ? entry : entry?.id
    const block = map.get(id)
    if (!block) continue
    // 第三方模型名不做规范化，按配置原样展示
    if (String(block.kind ?? '') === 'thirdparty') {
      for (const name of modelsOfBlock(block)) {
        if (name && !names.includes(name)) names.push(name)
      }
      continue
    }
    push((typeof entry === 'string' ? '' : entry.model) || defaultModelOf(block))
  }
  // DS 网页账号已从四列编排里独立出来，只有存在可用账号时才提供 DeepSeek-Chat
  if (dsEnabled) push(MODEL_CHAT)
  return [DEFAULT_MODEL, ...names]
}
