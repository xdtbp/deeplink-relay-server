/**
 * DeepSeek 语音能力（实验性）。
 *
 * App 里有、网页版没有的两个通道：
 *   GET  /api/v0/chat/tts/voices   语音列表（网页 userToken 可用，已验证）
 *   WS   /api/v0/asr/ws            语音识别（网页 userToken 可握手，二进制帧格式仍在摸）
 *   WS   /api/v0/chat/tts/?chat_session_id=&message_id=   朗读某条回答（需要真实会话）
 *
 * 说明：ASR 的音频编码/控制帧没有公开文档，当前按「先发一个 config JSON，再发 16k
 * 单声道 PCM 小帧」实现；服务端会返回 partial / final 文本。没有真实语音样本时无法
 * 验证识别结果，因此接口标记为实验性，失败时把服务端原始消息一并返回，方便继续摸。
 */
import { config } from './config.mjs'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'

const headers = (token) => ({
  authorization: `Bearer ${token}`,
  'user-agent': UA,
  origin: 'https://chat.deepseek.com',
})

/** 语音列表：官方返回 voice_id / 名称 / 语言 / 性别 */
export const listVoices = async (token) => {
  const res = await fetch(`${config.dsweb.base}/api/v0/chat/tts/voices`, {
    headers: { ...headers(token), accept: 'application/json' },
    signal: AbortSignal.timeout(config.dsweb.timeoutMs),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || json?.code !== 0 || json?.data?.biz_code !== 0) {
    throw Object.assign(new Error(json?.data?.biz_msg || json?.msg || `HTTP ${res.status}`), {
      status: 400,
      code: 'voice_failed',
    })
  }
  const voices = json?.data?.biz_data?.voices ?? []
  return voices.map((v) => ({
    id: String(v.voice_id ?? ''),
    name: v.name_i18n?.zh || v.name_i18n?.en || String(v.voice_id ?? ''),
    description: v.description_i18n?.zh || v.description_i18n?.en || '',
    gender: String(v.gender ?? ''),
    languages: Array.isArray(v.languages) ? v.languages : [],
  })).filter((v) => v.id)
}

/**
 * 解析上传的音频：支持裸 PCM（16k / 单声道 / s16le）和 WAV 容器。
 * 其它采样率/声道直接报错，不做重采样（避免引入 ffmpeg 依赖）。
 */
export const parsePcm = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 2) {
    throw Object.assign(new Error('音频为空'), { status: 400, code: 'invalid_audio' })
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return { pcm: buffer, rate: 16000 }
  }
  let offset = 12
  let fmt = null
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      fmt = {
        format: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        rate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14),
      }
    }
    if (id === 'data') {
      const pcm = buffer.subarray(body, Math.min(buffer.length, body + size))
      if (!fmt) return { pcm, rate: 16000 }
      if (fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1) {
        throw Object.assign(new Error(`只支持 16 位单声道 PCM，收到 format=${fmt.format} bits=${fmt.bits} ch=${fmt.channels}`), {
          status: 400,
          code: 'unsupported_audio',
        })
      }
      return { pcm, rate: fmt.rate }
    }
    offset = body + size + (size % 2)
  }
  throw Object.assign(new Error('WAV 里没有 data 段'), { status: 400, code: 'invalid_audio' })
}

const pickText = (payload) => {
  if (!payload || typeof payload !== 'object') return ''
  for (const key of ['text', 'transcript', 'result', 'sentence']) {
    if (typeof payload[key] === 'string' && payload[key]) return payload[key]
  }
  if (payload.data && typeof payload.data === 'object') return pickText(payload.data)
  return ''
}

/**
 * 语音识别：把 PCM 分帧发给官方 ASR WebSocket，收集 partial/final 文本。
 * 返回 { text, partial, raw }；raw 是服务端原始消息，失败时用于排查。
 */
export const transcribePcm = async (token, buffer, { rate = 16000, timeoutMs = 20000 } = {}) => {
  const pcm = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
  if (!pcm.length) throw Object.assign(new Error('音频为空'), { status: 400, code: 'invalid_audio' })
  const url = `${config.dsweb.base.replace(/^http/, 'ws')}/api/v0/asr/ws`
  const raw = []
  let finalText = ''
  let partialText = ''
  let settled = false

  const result = await new Promise((resolve) => {
    let ws
    try {
      ws = new WebSocket(url, { headers: headers(token) })
    } catch (error) {
      resolve({ text: '', partial: '', raw: [`connect: ${error.message}`] })
      return
    }
    const done = (patch = {}) => {
      if (settled) return
      settled = true
      try { ws.close() } catch { /* 已关闭 */ }
      resolve({ text: finalText || partialText, partial: partialText, raw, ...patch })
    }
    const timer = setTimeout(() => done({ timeout: true }), timeoutMs)

    ws.addEventListener('open', async () => {
      // 服务端会先发 {type:'start', audio_id}
      await new Promise((r) => setTimeout(r, 200))
      try {
        ws.send(JSON.stringify({ type: 'config', sample_rate: rate, format: 'pcm', channels: 1, lang: 'zh' }))
      } catch { /* 忽略 */ }
      const frame = 6400
      for (let i = 0; i < pcm.length && !settled; i += frame) {
        try {
          ws.send(pcm.subarray(i, i + frame))
        } catch {
          break
        }
        await new Promise((r) => setTimeout(r, 60))
      }
      try { ws.send(JSON.stringify({ type: 'end' })) } catch { /* 忽略 */ }
      // 留一段时间给服务端出结果
      setTimeout(() => done({ timeout: false }), 4000)
    })

    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string') return
      raw.push(event.data.slice(0, 500))
      let payload = null
      try { payload = JSON.parse(event.data) } catch { return }
      const type = String(payload?.type ?? '')
      const text = pickText(payload)
      if (type === 'partial' && text) partialText = text
      if (type === 'final' || type === 'result') {
        if (text) finalText = text
        clearTimeout(timer)
        done({ timeout: false })
      }
      if (type === 'end') {
        if (text) finalText = text
        clearTimeout(timer)
        done({ timeout: false, code: payload.code })
      }
    })
    ws.addEventListener('error', () => {
      clearTimeout(timer)
      done({ timeout: false, error: 'ws_error' })
    })
    ws.addEventListener('close', () => {
      clearTimeout(timer)
      done({ timeout: false })
    })
  })

  return { ...result, experimental: true }
}
