/**
 * 用量归类与计量：把一次代理请求映射成「服务 + 模型 + tokens + 计费单位」。
 *
 * 三类数据来源：
 *  - service/model：路径前缀 + 请求体里的 model 字段；
 *  - tokens：优先取上游响应里的 usage 对象（Anthropic / OpenAI 两种格式）；
 *  - 计费单位：ASR 计时长（秒）、TTS 计字数、OCR 计页数，来自响应体或请求体。
 */

/** 路径 → 服务。顺序敏感：更具体的放前面 */
const SERVICE_RULES = [
  { service: 'asr', test: (p) => p.includes('/tools/asr') },
  { service: 'tts', test: (p) => p.includes('/tools/tts') },
  { service: 'files-api-ocr', test: (p) => p.includes('/files') },
  { service: 'server-tool-search', test: (p) => p.includes('/tools/search') || p.includes('/tools/web_search') },
  { service: 'server-tool-fetch', test: (p) => p.includes('/tools/fetch') },
  { service: 'server-tool-image-search', test: (p) => p.includes('/tools/image_search') || p.includes('/tools/image-search') },
]

import { MODEL_FLASH, MODEL_PRO } from './upstream-model.mjs'

/**
 * 对话模型归一化：把上游返回的具体模型名收敛到看板上的两类。
 * 未命中就原样保留，保证新模型也能出现在图表里，不会凭空消失。
 */
export const normalizeModel = (raw) => {
  const name = String(raw ?? '').trim().toLowerCase()
  if (!name) return ''
  if (/flash|chat|v3/.test(name)) return MODEL_FLASH
  if (/pro|reasoner|v4/.test(name)) return MODEL_PRO
  return name.slice(0, 64)
}

export const classifyRequest = (path, bodyText) => {
  const p = String(path ?? '')
  const hit = SERVICE_RULES.find((rule) => rule.test(p))
  if (hit) {
    return { service: hit.service, model: hit.service, unitKind: unitKindOf(hit.service) }
  }
  let model = ''
  if (bodyText) {
    try {
      const body = JSON.parse(bodyText)
      model = normalizeModel(body?.model)
    } catch {
      /* 非 JSON 请求体，忽略 */
    }
  }
  return { service: model || 'chat', model, unitKind: 'token' }
}

const unitKindOf = (service) => {
  switch (service) {
    case 'asr':
      return 'second'
    case 'tts':
      return 'char'
    case 'files-api-ocr':
      return 'page'
    default:
      return 'request'
  }
}

/**
 * 从响应文本里汇总 usage。
 *
 * Anthropic 分两次上报：message_start 带 input_tokens，message_delta 带 output_tokens，
 * 两者的另一个字段可能缺省或为 0。因此对每个字段取全文最大值，而不是只看最后一个 usage 对象，
 * 否则会丢掉其中一半（这是之前 token 统计偏差的主要来源）。
 */
export const extractTokens = (text) => {
  if (!text || text.indexOf('_tokens') === -1) return null
  const maxOf = (keys) => {
    let max = 0
    for (const key of keys) {
      const re = new RegExp(`"${key}"\\s*:\\s*(\\d+)`, 'g')
      let m
      while ((m = re.exec(text)) !== null) {
        const value = Number(m[1])
        if (value > max) max = value
      }
    }
    return max
  }
  const input = maxOf(['input_tokens', 'prompt_tokens'])
  const output = maxOf(['output_tokens', 'completion_tokens'])
  if (!input && !output) return null
  return { input, output }
}

/** 计费单位：时长秒 / 字数 / 页数 */
export const extractUnits = (service, text, requestBody) => {
  if (service === 'tts') {
    if (requestBody) {
      try {
        const body = JSON.parse(requestBody)
        if (typeof body?.text === 'string') return { units: body.text.length, kind: 'char' }
      } catch {
        /* ignore */
      }
    }
    return { units: 0, kind: 'char' }
  }
  if (!text) return { units: 0, kind: unitKindOf(service) }
  const pick = (keys) => {
    for (const key of keys) {
      const m = new RegExp(`"${key}"\\s*:\\s*(\\d+(?:\\.\\d+)?)`).exec(text)
      if (m) return Number(m[1])
    }
    return 0
  }
  if (service === 'asr') {
    const seconds = pick(['duration', 'duration_seconds', 'audio_duration'])
    return { units: Math.round(seconds), kind: 'second' }
  }
  if (service === 'files-api-ocr') {
    // 不同上游对页数的字段命名不一致，且可能出现在 usage 里或顶层
    const pages = pick([
      'pages', 'page_count', 'num_pages', 'page', 'total_pages', 'pageCount', 'pageNum',
    ])
    // 请求体里也可能带页数（有些接口把页码放在入参）
    if (!pages && requestBody) {
      try {
        const body = JSON.parse(requestBody)
        const fromBody = Number(
          body?.pages ?? body?.page_count ?? body?.num_pages ?? body?.page ?? 0
        )
        if (Number.isFinite(fromBody) && fromBody > 0) {
          return { units: Math.round(fromBody), kind: 'page' }
        }
      } catch {
        /* 非 JSON 请求体，忽略 */
      }
    }
    // 兜底：一次 OCR 调用至少处理 1 页。上游不返回页数时记 0 会让统计始终为空，
    // 记 1 页至少保证调用次数与页数一致（多数场景就是一页一份）。
    return { units: pages > 0 ? Math.round(pages) : 1, kind: 'page' }
  }
  return { units: 0, kind: unitKindOf(service) }
}

/**
 * 流式响应旁路采样：持续累积，流结束时取最后一次 usage。
 *
 * 注意：Anthropic 的 usage 分两次上报——message_start 带输入，message_delta 带输出。
 * 若见到 usage 就停止采样，输出 tokens 会全部丢失（之前统计偏小一半以上就是这个原因）。
 * 因此必须全程累积，只保留尾部以控制内存。
 */
export class UsageTap {
  /**
   * tail 用于扫 usage（只需最后几帧），full 用于抄写正文。
   * 两者分开：此前只有 64KB 尾部缓冲，长回答会被截断，
   * 且截断点落在 SSE 行中间时整段解析都会失败。
   */
  constructor(limit = 64 * 1024, fullLimit = 2 * 1024 * 1024) {
    this.limit = limit
    this.fullLimit = fullLimit
    this.tail = ''
    this.full = ''
    this.truncated = false
  }

  push(chunk) {
    const text = chunk.toString('utf8')
    this.tail += text
    if (this.tail.length > this.limit) this.tail = this.tail.slice(-this.limit)
    if (this.full.length + text.length <= this.fullLimit) this.full += text
    else this.truncated = true
  }

  tokens() {
    if (!this.tail || this.tail.indexOf('"usage"') === -1) return null
    return extractTokens(this.tail)
  }

  /** 完整响应文本（尽力而为，超过 fullLimit 会截断并置 truncated） */
  text() {
    return this.full || this.tail
  }
}
