/**
 * 服务端能力开关：管理员可禁用某类接口，客户端据此提示或置灰对应按钮。
 *
 * 分类与 usage.mjs 的服务归类保持一致，便于「禁用语音」同时覆盖 asr / tts。
 * 配置存在 settings 表（`capabilities` 键，JSON），改动即时生效，无需重启。
 */
import { config } from './config.mjs'

/** 可独立开关的能力；默认全开 */
export const CAPABILITY_KEYS = ['chat', 'speech', 'files', 'search', 'tools', 'sync']

const LABELS = {
  chat: '聊天对话',
  speech: '语音服务（ASR / TTS）',
  files: '文件上传与解析',
  search: '联网搜索',
  tools: '服务端工具（抓取 / 图片搜索）',
  sync: '多端数据同步',
}

const DEFAULTS = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, true]))

/** 读取当前能力配置；坏数据或取不到设置都回退为全开，避免把服务锁死 */
export const readCapabilities = (store) => {
  let raw = ''
  try {
    raw = store.getSetting?.('capabilities', '') ?? ''
  } catch {
    return { ...DEFAULTS }
  }
  if (!raw) return { ...DEFAULTS }
  try {
    const parsed = JSON.parse(raw)
    const out = { ...DEFAULTS }
    for (const key of CAPABILITY_KEYS) {
      if (typeof parsed?.[key] === 'boolean') out[key] = parsed[key]
    }
    return out
  } catch {
    return { ...DEFAULTS }
  }
}

export const writeCapabilities = (store, patch) => {
  const next = readCapabilities(store)
  for (const key of CAPABILITY_KEYS) {
    if (typeof patch?.[key] === 'boolean') next[key] = patch[key]
  }
  store.setSetting('capabilities', JSON.stringify(next))
  return next
}

/** service（usage.mjs 的归类）→ 能力键 */
export const capabilityOfService = (service) => {
  const s = String(service ?? '')
  if (s === 'asr' || s === 'tts') return 'speech'
  if (s === 'files-api-ocr' || s === 'files') return 'files'
  if (s === 'server-tool-search') return 'search'
  if (s === 'server-tool-fetch' || s === 'server-tool-image-search') return 'tools'
  return 'chat'
}

/** 路径兜底判断：有些请求还没解析出 service，先按路径挡 */
export const capabilityOfPath = (path) => {
  const p = String(path ?? '')
  if (p.includes('/tools/asr') || p.includes('/tools/tts')) return 'speech'
  if (p.includes('/files')) return 'files'
  if (p.includes('/tools/search') || p.includes('/tools/web_search')) return 'search'
  if (p.includes('/tools/fetch') || p.includes('/tools/image_search') || p.includes('/tools/image-search')) return 'tools'
  return 'chat'
}

/** 给客户端看的说明：为什么这个能力被关掉了 */
export const disabledMessage = (capability) =>
  `${LABELS[capability] ?? capability}已被服务端禁用，请联系管理员在 WebUI「设置 → 能力开关」中开启`

export const capabilityLabels = LABELS

/** 数据保留期可选值（天）；回收站里超过该天数的会话会被清理 */
export const RETENTION_DAYS = [1, 7, 14, 30]

export const readRetention = (store) => {
  const value = Number(store.getSetting('trashRetentionDays', config.sync.trashRetentionDays))
  return RETENTION_DAYS.includes(value) ? value : config.sync.trashRetentionDays
}

export const writeRetention = (store, days) => {
  const value = Number(days)
  if (!RETENTION_DAYS.includes(value)) return readRetention(store)
  store.setSetting('trashRetentionDays', String(value))
  return value
}
