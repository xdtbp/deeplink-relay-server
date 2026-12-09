/**
 * HTTP 基础件：统一响应、CORS、安全头、限速、请求体读取、日志。
 *
 * 安全取舍：
 *  - CORS 默认只允许回环 / 局域网来源，公网域名必须显式配置；
 *  - Cookie 认证的写请求校验 Origin，挡 CSRF；令牌认证不受影响；
 *  - 所有响应带 nosniff / frame-ancestors none；HTML 用 nonce CSP；
 *  - 登录按 IP + 用户名双维度限速，普通 API 按令牌限速。
 */
import { gzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { config, secure } from './config.mjs'

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 }
const threshold = LEVELS[config.logLevel] ?? LEVELS.info

const write = (level, message, meta) => {
  if ((LEVELS[level] ?? 9) > threshold) return
  const line = { t: new Date().toISOString(), level, msg: message, ...(meta ?? {}) }
  const text = JSON.stringify(line)
  if (level === 'error' || level === 'warn') console.error(text)
  else console.log(text)
}

export const log = {
  error: (message, meta) => write('error', message, meta),
  warn: (message, meta) => write('warn', message, meta),
  info: (message, meta) => write('info', message, meta),
  debug: (message, meta) => write('debug', message, meta),
}

export const requestId = (req) => {
  const incoming = String(req.headers['x-request-id'] ?? '')
  if (/^[A-Za-z0-9_-]{8,64}$/.test(incoming)) return incoming
  return randomBytes(9).toString('base64url')
}

export const parseCookies = (header = '') => {
  const out = {}
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=')
    if (index > 0) {
      const key = part.slice(0, index).trim()
      try {
        out[key] = decodeURIComponent(part.slice(index + 1).trim())
      } catch {
        out[key] = part.slice(index + 1).trim()
      }
    }
  }
  return out
}

/** 只有显式信任代理时才读 X-Forwarded-For，否则任何人都能伪造 IP 绕过限速 */
export const clientIp = (req) => {
  if (config.trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '')
      .split(',')[0]
      .trim()
    if (forwarded) return forwarded
  }
  return req.socket?.remoteAddress ?? ''
}

export const isSecureRequest = (req) =>
  secure ||
  String(req.headers['x-forwarded-proto'] ?? '').split(',')[0].trim() === 'https'

const LOOPBACK_OR_LAN = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|::1$)/i

const hostOf = (origin) => {
  try {
    return new URL(origin).hostname
  } catch {
    return ''
  }
}

/** Android WebView 加载本地 assets 时 Origin 固定为这个值，不是普通网页来源 */
const WEBVIEW_ORIGINS = new Set([
  'https://appassets.androidplatform.net',
  'http://appassets.androidplatform.net',
])

/** 判断浏览器来源是否放行；非浏览器请求（无 Origin）直接放行 */
export const originAllowed = (req, origin) => {
  if (!origin) return true
  if (origin === 'null') return config.allowNullOrigin
  if (config.allowWebviewOrigin && WEBVIEW_ORIGINS.has(origin)) return true
  if (config.allowedOrigins.includes('*')) return true
  if (config.allowedOrigins.includes(origin)) return true
  const host = hostOf(origin)
  if (!host) return false
  // 同源：Origin 的 host 与请求 Host 一致
  const reqHost = String(req.headers.host ?? '').split(':')[0]
  if (reqHost && host === reqHost) return true
  if (config.allowLanOrigins && LOOPBACK_OR_LAN.test(host)) return true
  return false
}

export const applySecurityHeaders = (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site')
  if (isSecureRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
}

export const applyCors = (req, res) => {
  const origin = String(req.headers.origin ?? '')
  res.setHeader('Vary', 'Origin, Accept-Encoding')
  if (!origin || !originAllowed(req, origin)) return false
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  res.setHeader(
    'Access-Control-Allow-Headers',
    [
      'authorization',
      'content-type',
      'accept',
      'anthropic-beta',
      'x-api-key',
      'x-dsh-auth-token',
      'x-relay-token',
      'x-relay-device',
      'x-relay-upstream',
      'x-relay-dsh',
      'x-relay-session-id',
      'x-relay-stream-id',
      'last-event-id',
      'x-file-name',
      'x-file-mime',
      'x-request-id',
      'idempotency-key',
    ].join(', ')
  )
  res.setHeader('Access-Control-Expose-Headers', 'x-request-id, retry-after')
  res.setHeader('Access-Control-Max-Age', '86400')
  if (config.allowedOrigins.includes('*')) return true
  // 只有显式白名单的来源才允许带 Cookie；局域网来源只放行令牌请求
  if (config.allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Credentials', 'true')
  }
  return true
}

const wantsGzip = (req) => /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))

export const json = (req, res, status, body, extra = {}) => {
  if (res.writableEnded) return
  const text = JSON.stringify(body)
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extra,
  }
  // SSE / 小响应不压缩；大列表压缩能明显省带宽
  if (text.length > 1024 && wantsGzip(req) && !res.getHeader('content-encoding')) {
    const packed = gzipSync(Buffer.from(text), { level: 5 })
    headers['Content-Encoding'] = 'gzip'
    headers['Content-Length'] = packed.length
    res.writeHead(status, headers)
    res.end(packed)
    return
  }
  headers['Content-Length'] = Buffer.byteLength(text)
  res.writeHead(status, headers)
  res.end(text)
}

/**
 * 统一错误结构：
 *  - 默认 { error: "文案", code }（兼容旧客户端）
 *  - /messages（Anthropic 协议）返回 { type:"error", error:{type,message,code} }，
 *    否则 SDK 解析失败，客户端只会显示笼统的「服务器繁忙」
 */
export const fail = (req, res, status, code, message, details) => {
  const target = String(req?.url ?? '')
  const anthropic = /\/messages(\?|$)/.test(target)
  const body = anthropic
    ? {
        type: 'error',
        error: {
          type: status === 429 ? 'rate_limit_error' : status >= 500 ? 'overloaded_error' : 'invalid_request_error',
          message,
          code,
        },
        // 顶层也留一份，方便只读 code 的调用方
        code,
      }
    : { error: message, code }
  if (details !== undefined) body.details = details
  json(req, res, status, body)
}

export const noContent = (res) => {
  if (res.writableEnded) return
  res.writeHead(204)
  res.end()
}

export const sendHtml = (req, res, status, html, nonce) => {
  if (res.writableEnded) return
  const csp = [
    "default-src 'self'",
    nonce ? `script-src 'nonce-${nonce}'` : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ')
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': csp,
    'Cache-Control': 'no-store',
  })
  res.end(html)
}

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

/** 读取请求体并强制上限；超限立刻断开，避免把内存吃满 */
export const readBody = (req, limit) => {
  // 客户端声明了长度且超限：先给 413，别把内存与连接都耗掉
  const declared = Number(req.headers['content-length'] ?? 0)
  if (Number.isFinite(declared) && declared > limit) {
    req.resume()
    return Promise.reject(new HttpError(413, 'payload_too_large', `请求体超过上限（${limit} 字节）`))
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    const settle = (fn, value) => {
      if (done) return
      done = true
      fn(value)
    }
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        req.destroy()
        settle(reject, new HttpError(413, 'payload_too_large', `请求体超过上限（${limit} 字节）`))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => settle(resolve, Buffer.concat(chunks)))
    req.on('error', (error) => settle(reject, error))
    req.on('aborted', () => settle(reject, new HttpError(400, 'request_aborted', '请求已中断')))
  })
}

export const readJson = async (req, limit = config.maxBody.json) => {
  const buffer = await readBody(req, limit)
  if (buffer.length === 0) return {}
  try {
    return JSON.parse(buffer.toString('utf8'))
  } catch {
    throw new HttpError(400, 'invalid_json', '请求体不是合法 JSON')
  }
}

/** 滑动窗口限速；key 粒度由调用方决定（IP / 用户名 / 令牌） */
export class RateLimiter {
  #hits = new Map()

  /** 只读检查，不消耗额度：用于「先判断是否已封禁，失败才计数」 */
  check(key, limit) {
    const at = Date.now()
    const item = this.#hits.get(key)
    if (!item || at >= item.resetAt) {
      return { ok: true, remaining: limit, retryAfter: 0 }
    }
    if (item.count >= limit) {
      return { ok: false, remaining: 0, retryAfter: Math.ceil((item.resetAt - at) / 1000) }
    }
    return { ok: true, remaining: limit - item.count, retryAfter: 0 }
  }

  take(key, limit, windowMs) {
    const at = Date.now()
    const item = this.#hits.get(key)
    if (!item || at >= item.resetAt) {
      this.#hits.set(key, { count: 1, resetAt: at + windowMs })
      return { ok: true, remaining: limit - 1, retryAfter: 0 }
    }
    if (item.count >= limit) {
      return { ok: false, remaining: 0, retryAfter: Math.ceil((item.resetAt - at) / 1000) }
    }
    item.count += 1
    return { ok: true, remaining: limit - item.count, retryAfter: 0 }
  }

  reset(key) {
    this.#hits.delete(key)
  }

  sweep() {
    const at = Date.now()
    for (const [key, item] of this.#hits) {
      if (at >= item.resetAt) this.#hits.delete(key)
    }
  }
}

/** 带过期时间的键值表，用于 OAuth 登录会话与结果暂存 */
export class TtlMap {
  #map = new Map()
  constructor(ttlMs) {
    this.ttlMs = ttlMs
  }
  set(key, value) {
    this.#map.set(key, { value, at: Date.now() })
  }
  get(key) {
    const item = this.#map.get(key)
    if (!item) return null
    if (Date.now() - item.at > this.ttlMs) {
      this.#map.delete(key)
      return null
    }
    return item.value
  }
  delete(key) {
    this.#map.delete(key)
  }
  sweep() {
    const at = Date.now()
    for (const [key, item] of this.#map) {
      if (at - item.at > this.ttlMs) this.#map.delete(key)
    }
  }
  get size() {
    return this.#map.size
  }
}

/** 简单并发闸门：限制同时进行的上游请求，防止单机被拖垮 */
export class Semaphore {
  constructor(limit) {
    this.limit = Math.max(1, limit)
    this.active = 0
    this.queue = []
  }
  async run(fn) {
    if (this.active >= this.limit) {
      await new Promise((resolve) => this.queue.push(resolve))
    }
    this.active += 1
    try {
      return await fn()
    } finally {
      this.active -= 1
      const next = this.queue.shift()
      if (next) next()
    }
  }
}
