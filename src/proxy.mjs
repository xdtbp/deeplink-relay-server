/**
 * API 转发层。
 *
 *  - 路径白名单：只放行已知上游前缀，避免变成任意转发器；
 *  - 上游可多套（配置 API）：按 x-relay-upstream 选，缺省用默认；
 *  - 鉴权三选一：DSH 账号令牌 / 服务端 API Key / 透传客户端 Key；
 *  - SSE 原样透传并关闭各级缓冲；客户端断开时同步断开上游，避免白烧 token；
 *  - 出站做 SSRF 校验（协议、私网、DNS 解析结果），可用环境变量放宽。
 */
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { config } from './config.mjs'
import { log, fail } from './http.mjs'
import { breakerFor, withRetry, isRetryableUpstreamError } from './resilience.mjs'
import { streamBuffer, encodeFrame, encodeComment } from './stream-buffer.mjs'
import { classifyRequest, extractTokens, extractUnits, UsageTap } from './usage.mjs'
import {
  readCapabilities,
  capabilityOfService,
  capabilityOfPath,
  disabledMessage,
  capabilityLabels,
} from './capabilities.mjs'
import { tokenCapabilities } from './auth.mjs'
import { handleDsWebChat } from './dsweb-proxy.mjs'
import { probeQuota } from './dsweb.mjs'
import { readSetting } from './settings.mjs'
import { SecretBox } from './crypto.mjs'
import { isTranscribable, sessionIdOf, parseRequestMessages, parseReplyDetailed, transcribe } from './transcript.mjs'

const PROXY_PREFIX = '/api/v1/proxy'

/** 官方限额/限流的统一识别：HTTP 429、业务码或文案 */
const QUOTA_RE = /(限额|上限|额度|次数|频率|过于频繁|稍后再试|rate.?limit|too many|quota|exceeded)/i
/** DS 网页额度每天凌晨 1 点重置（本机时区） */
const nextQuotaReset = () => {
  const now = new Date()
  const target = new Date(now)
  target.setHours(1, 0, 0, 0)
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
  return target.getTime()
}

const isQuotaError = (error) =>
  error?.status === 429 || error?.quota === true || QUOTA_RE.test(String(error?.message ?? ''))

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
  'accept-encoding',
  'cookie',
  'origin',
  'referer',
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
])

const isRelayHeader = (key) => key.startsWith('x-relay-')

/**
 * 解析客户端带来的附件归档 id 映射（?files={"3":["f_abc"],...}）。
 * 任何异常都返回 null，绝不因为附件元数据影响正常转发。
 */
const parseAttachmentMap = (req) => {
  try {
    const raw = new URL(String(req.url ?? ''), 'http://relay.local').searchParams.get('files')
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const map = {}
    for (const [key, value] of Object.entries(parsed)) {
      const index = Number(key)
      if (!Number.isInteger(index) || index < 0) continue
      if (!Array.isArray(value)) continue
      map[index] = value.map((id) => (typeof id === 'string' ? id : '')).filter(Boolean)
    }
    return Object.keys(map).length ? map : null
  } catch {
    return null
  }
}

/** 私网 / 元数据地址判断；DNS 解析后再检查一次，降低 DNS rebinding 风险 */
const PRIVATE_V4 = [
  [/^0\./, '0.0.0.0/8'],
  [/^10\./, '10.0.0.0/8'],
  [/^127\./, '127.0.0.0/8'],
  [/^169\.254\./, 'link-local'],
  [/^192\.168\./, '192.168.0.0/16'],
  [/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, 'CGNAT'],
]

const isPrivateAddress = (address) => {
  const value = String(address ?? '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!value) return true
  if (value === '::1' || value === '::' || value === 'localhost') return true
  if (value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return true
  if (value.startsWith('::ffff:')) return isPrivateAddress(value.slice(7))
  if (isIP(value) === 4) {
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(value)) return true
    return PRIVATE_V4.some(([pattern]) => pattern.test(value))
  }
  // 不是 IP 就是域名，交给后面的 DNS 解析判断
  return false
}

const dnsCache = new Map()

export const assertSafeUpstream = async (baseUrl) => {
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    throw Object.assign(new Error('上游地址不合法'), { status: 400, code: 'invalid_upstream' })
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Object.assign(new Error('上游只支持 http(s)'), { status: 400, code: 'invalid_upstream' })
  }
  if (url.username || url.password) {
    throw Object.assign(new Error('上游地址不能带账号密码'), { status: 400, code: 'invalid_upstream' })
  }
  if (config.allowPrivateUpstream) return url
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isPrivateAddress(host)) {
    throw Object.assign(new Error('上游指向内网地址，已拒绝（可设置 RELAY_ALLOW_PRIVATE_UPSTREAM=1）'), {
      status: 400,
      code: 'invalid_upstream',
    })
  }
  if (isIP(host)) return url
  const cached = dnsCache.get(host)
  if (cached && Date.now() - cached.at < 60_000) {
    if (cached.private) {
      throw Object.assign(new Error('上游域名解析到内网地址，已拒绝'), { status: 400, code: 'invalid_upstream' })
    }
    return url
  }
  try {
    const records = await lookup(host, { all: true, verbatim: true })
    const privateHit = records.some((record) => isPrivateAddress(record.address))
    dnsCache.set(host, { private: privateHit, at: Date.now() })
    if (privateHit) {
      throw Object.assign(new Error('上游域名解析到内网地址，已拒绝'), { status: 400, code: 'invalid_upstream' })
    }
  } catch (error) {
    if (error.status) throw error
    // 解析失败交给实际请求报错，不在这里伪装成安全结论
  }
  return url
}

export const pathAllowed = (path) => {
  if (!path.startsWith('/') || path.includes('\0') || path.includes('..')) return false
  return config.proxyPrefixes.some((prefix) =>
    prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`)
  )
}

const envUpstream = () => ({
  id: '',
  name: 'env',
  base_url: config.upstream,
  api_key_enc: '',
  enabled: 1,
  is_default: 1,
})

/** 选上游：请求头指定 > 数据库默认 > 环境变量 */
export const resolveUpstream = (req, store) => {
  const wanted = String(req.headers['x-relay-upstream'] ?? '').trim()
  if (wanted) {
    const row = store.getUpstream(wanted)
    if (!row || !row.enabled) {
      throw Object.assign(new Error(`上游 ${wanted} 不存在或已停用`), { status: 400, code: 'upstream_not_found' })
    }
    return row
  }
  return store.defaultUpstream() ?? envUpstream()
}

/** 选 DSH 账号：x-relay-dsh 可为账号 id 或 default */
const resolveDsh = (req, store, auth) => {
  const wanted = String(req.headers['x-relay-dsh'] ?? '').trim()
  if (!wanted) return null
  const row =
    wanted === 'default'
      ? store.defaultDsh(auth.user.id)
      : store.getDsh(auth.user.id, wanted)
  if (!row) {
    throw Object.assign(new Error('DSH 账号不存在'), { status: 400, code: 'dsh_not_found' })
  }
  if (row.status !== 'ok') {
    throw Object.assign(new Error('DSH 账号状态异常，请先重新授权'), { status: 400, code: 'dsh_unavailable' })
  }
  const token = store.decryptDshToken(row)
  if (!token) {
    throw Object.assign(new Error('DSH 令牌解密失败，请重新授权'), { status: 400, code: 'dsh_token_invalid' })
  }
  return { row, token }
}

const headerValue = (req, name) => String(req.headers[name] ?? '').trim()
/** Authorization 里可能是中继自己的 shr_ 令牌，不能当上游 Key 透传出去 */
const isRelayBearer = (value) => /^Bearer\s+shr_/i.test(value)

/** 客户端自己是否带了上游凭据（Key 或 DSH 令牌） */
const clientCredentials = (req) => {
  const authz = headerValue(req, 'authorization')
  const apiKey = headerValue(req, 'x-api-key')
  const dshToken = headerValue(req, 'x-dsh-auth-token')
  // 只有 "Bearer" 没有值时视为没带凭据，交给默认 DSH 兜底
  const key = Boolean((authz && !/^Bearer$/i.test(authz) && !isRelayBearer(authz)) || apiKey)
  const dsh = Boolean(dshToken)
  return { key, dsh, hasAny: key || dsh }
}

/** 只有当上游确实是 DeepSeek 时才自动注入 DSH，避免把令牌发给第三方网关 */
const isDeepSeekUpstream = (row) => {
  if (!row?.id) return true
  if (String(row.kind ?? '') === 'deepseek') return true
  try {
    return /(^|\.)deepseek\.com$/i.test(new URL(row.base_url).hostname)
  } catch {
    return false
  }
}

/** 没有任何 Key 时，自动使用该用户默认的 DSH 账号 */
const autoDsh = (store, auth) => {
  const row = store.defaultDsh(auth.user.id)
  if (!row || row.status !== 'ok') return null
  const token = store.decryptDshToken(row)
  if (!token) return null
  return { row, token }
}

const buildHeaders = (req, { key, dshToken, upstream }) => {
  const headers = {}
  for (const [rawKey, value] of Object.entries(req.headers)) {
    const keyName = rawKey.toLowerCase()
    if (HOP_BY_HOP.has(keyName) || isRelayHeader(keyName) || value === undefined) continue
    headers[keyName] = Array.isArray(value) ? value.join(', ') : value
  }
  if (headers.authorization && isRelayBearer(headers.authorization)) delete headers.authorization
  if (dshToken) {
    headers['x-dsh-auth-token'] = dshToken
    delete headers.authorization
    delete headers['x-api-key']
  } else if (key) {
    headers.authorization = `Bearer ${key}`
    headers['x-api-key'] = key
    delete headers['x-dsh-auth-token']
  }
  // 保留原始长度：multipart / 语音上传对 chunked 的兼容性参差不齐
  const length = req.headers['content-length']
  if (length && req.method !== 'GET' && req.method !== 'HEAD') headers['content-length'] = length
  headers.host = new URL(upstream).host
  return headers
}

/**
 * 读取请求体并强制上限。
 * 小请求（对话 JSON，通常几 KB）缓冲到内存，使熔断重试可以重放；
 * 大请求（文件上传）保持流式以控制内存，代价是不参与重试。
 */
const prepareBody = async (req, max, onLimit) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return { make: () => undefined, replayable: true, size: 0 }
  }
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) {
      onLimit()
      throw Object.assign(new Error('请求体超过上限'), { status: 413, code: 'payload_too_large' })
    }
    chunks.push(chunk)
  }
  const buffer = Buffer.concat(chunks)
  return {
    make: () => Readable.from([buffer]),
    replayable: size <= config.breaker.replayBodyMax,
    size,
    // 供用量归类读取 model 字段；只对足够小的 JSON 请求体做，避免占内存
    text: size <= 256 * 1024 ? buffer.toString('utf8') : '',
  }
}


const pickResponseHeaders = (upstream) => {
  const headers = {}
  for (const [key, value] of upstream.headers) {
    const name = key.toLowerCase()
    if (
      ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie'].includes(
        name
      )
    ) {
      continue
    }
    headers[key] = value
  }
  return headers
}

/** SSE 帧解析：把字节流切成 {event, data}，逐帧写入缓冲 */
const parseSseFrames = (source) => {
  const decoder = new TextDecoder()
  let buffer = ''
  return new ReadableStream({
    async start(controller) {
      const emit = (block) => {
        const event = /^event:\s*(.*)$/m.exec(block)?.[1] ?? 'message'
        const data = block
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).replace(/^ /, ''))
          .join('\n')
        if (data) controller.enqueue({ event, data })
      }
      try {
        for await (const chunk of source) {
          buffer += decoder.decode(chunk, { stream: true })
          let split
          while ((split = buffer.indexOf('\n\n')) !== -1) {
            const block = buffer.slice(0, split)
            buffer = buffer.slice(split + 2)
            emit(block)
          }
        }
        if (buffer.trim()) emit(buffer)
        // 上游关闭时 buffer 可能残留最后一帧（如 message_stop）
        buffer = ''
      } catch {
        /* 上游中断由调用方处理 */
      } finally {
        controller.close()
      }
    },
  })
}

/** 只读续推：把缓冲里 cursor 之后的帧写给浏览器，不碰上游 */
const attachTail = async (req, res, { streamId, userId, cursor, meta, headersSent = false }) => {
  if (!headersSent) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'close',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': streamId,
      'X-Content-Type-Options': 'nosniff',
    })
    res.flushHeaders?.()
  }
  const initialState = streamBuffer.getState(streamId, userId)
  const truncated = Boolean(initialState && cursor < initialState.firstId - 1)
  if (!headersSent) {
    res.write(encodeFrame({
      event: 'relay_meta',
      data: JSON.stringify({
        requestId: streamId,
        cursor,
        resumed: cursor > 0,
        firstId: initialState?.firstId ?? 1,
        truncated,
        ...meta,
      }),
    }))
  }

  let aborted = false
  const onClose = () => {
    aborted = true
  }
  req.on('close', onClose)
  res.on('error', onClose)

  const heartbeat = setInterval(() => {
    if (!aborted) res.write(encodeComment('hb'))
  }, config.stream.heartbeatMs)
  heartbeat.unref()

  let next = cursor
  try {
    for (;;) {
      const state = streamBuffer.getState(streamId, userId)
      if (!state) break
      const chunk = streamBuffer.read(streamId, next, 500)
      if (chunk) {
        for (const frame of chunk.items) {
          if (aborted) break
          res.write(encodeFrame({ id: frame.id, event: frame.event, data: frame.data }))
          next = frame.id
        }
      }
      if (aborted) break
      if (next >= state.lastId && state.status !== 'inflight') {
        res.write(encodeFrame({
          event: 'relay_end',
          data: JSON.stringify({
            requestId: streamId,
            status: state.status,
            finishReason: state.finishReason || null,
            code: state.errorCode || null,
          }),
        }))
        break
      }
      await streamBuffer.waitAppend(streamId, config.stream.tailPollMs)
    }
  } finally {
    clearInterval(heartbeat)
    req.removeListener('close', onClose)
    res.removeListener('error', onClose)
    try {
      res.end()
    } catch {
      /* ignore */
    }
  }
}

export async function handleProxy(req, res, url, auth, store, deps) {
  const rawPath = url.pathname.slice(PROXY_PREFIX.length) || '/'
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  if (!pathAllowed(path)) {
    return fail(req, res, 403, 'path_not_allowed', `该路径不允许经中继转发：${path}`)
  }

  // DS 网页账号：作为特殊上游，只承载聊天（文件解析与网页搜索随聊天一起走）
  const chatPath = /\/chat\/completions$/.test(path) || /\/messages$/.test(path)
  const wanted = String(req.headers['x-relay-upstream'] ?? '').trim()
  const accountHeader = String(req.headers['x-relay-dsweb-account'] ?? '').trim()
  const dsCandidates = store.listDsWebCandidates(auth.user.id)
  const dsWebWanted = Boolean(
    accountHeader ||
    wanted === 'dsweb' ||
    dsCandidates.some((row) => row.upstream_id === wanted)
  )
  if (chatPath) {
    // 没指定上游时，走「已配置的上游」里的第一条（默认上游）
    const defaultRow = !wanted && !accountHeader && !req.headers['x-relay-dsh']
      ? (store.defaultUpstream() ?? envUpstream())
      : null
    const defaultIsWeb = defaultRow?.kind === 'dsweb'
    if (dsWebWanted || (defaultIsWeb && dsCandidates.length)) {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > config.maxBody.proxy) return fail(req, res, 413, 'payload_too_large', '请求体超过上限')
        chunks.push(chunk)
      }
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return fail(req, res, 400, 'invalid_json', '请求体不是合法 JSON')
      }

      // 从指定账号开始，按优先级依次尝试；限额的跳过
      let start = 0
      if (accountHeader) {
        const idx = dsCandidates.findIndex((row) => row.account_id === accountHeader)
        start = idx >= 0 ? idx : 0
      } else if (wanted && wanted !== 'dsweb') {
        const idx = dsCandidates.findIndex((row) => row.upstream_id === wanted)
        start = idx >= 0 ? idx : 0
      } else if (defaultIsWeb && defaultRow) {
        const idx = dsCandidates.findIndex((row) => row.upstream_id === defaultRow.id)
        start = idx >= 0 ? idx : 0
      }
      const now = Date.now()
      const usable = dsCandidates.slice(start).filter((row) => !Number(row.limited_until) || Number(row.limited_until) <= now)
      if (!usable.length) {
        const until = dsCandidates.slice(start).reduce((min, row) => {
          const t = Number(row.limited_until) || 0
          return t && (!min || t < min) ? t : min
        }, 0)
        return fail(req, res, 429, 'dsweb_limited',
          until ? `DS 网页账号都在限额中，最早 ${new Date(until).toLocaleString()} 恢复` : '没有可用的 DS 网页账号')
      }

      const quotaUntil = nextQuotaReset()
      let lastError = null
      for (const row of usable) {
        let token = ''
        try {
          token = SecretBox.open(row.token_enc, `dsweb:${auth.user.id}`)
        } catch {
          token = ''
        }
        if (!token) continue
        try {
          await handleDsWebChat({
            req, res, store, userId: auth.user.id, token, path, body,
            accountId: row.account_id, accountName: row.name,
          })
          // 对话完顺手探一次限额，对应「刷新页面就能看到」
          void probeQuota(token).then((probe) => {
            if (probe?.limited) {
              store.markDsWebLimited(row.account_id, quotaUntil, probe.reason || '今日额度用完')
            }
          }).catch(() => {})
          return
        } catch (error) {
          lastError = error
          // 已经写出响应头就没法换账号了，只能把错误交给流
          if (res.headersSent) return
          // 请求本身有问题时换账号也没用
          if (error?.status === 400 || error?.status === 413) throw error
          const tokenBroken = error?.status === 401 || error?.status === 403 || /令牌|token|未登录|登录/i.test(String(error?.message ?? ''))
          if (isQuotaError(error) || tokenBroken) {
            const reason = String(error.message || (tokenBroken ? '令牌失效' : '今日额度用完')).slice(0, 200)
            // 限额按天重置；令牌问题给 1 小时后重试的机会
            store.markDsWebLimited(row.account_id, tokenBroken && !isQuotaError(error) ? Date.now() + 3600_000 : quotaUntil, reason)
            log.warn('proxy.dsweb_switch', { account: row.account_id, reason })
          }
          // 其它错误（网络/网关/协议）也继续试下一个账号
          continue
        }
      }
      const quota = lastError && (isQuotaError(lastError) || lastError.status === 429)
      return fail(req, res, quota ? 429 : 502, quota ? 'dsweb_limited' : 'dsweb_failed',
        lastError?.message || 'DS 网页账号都不可用')
    }
  } else if (dsWebWanted) {
    // 聊天、文件解析、网页搜索必须一起用：不允许把 DS 网页上游拆开单独调
    return fail(req, res, 400, 'dsweb_chat_only', 'DS 网页上游只提供聊天（文件解析与网页搜索随聊天一起），不能单独调用该路径')
  }

  // 续推快路径：断线重连时不碰上游，直接从帧缓冲接回，避免重复计费。
  const streamId = String(req.headers['x-relay-stream-id'] ?? '').trim()
  const resumeCursor = String(req.headers['last-event-id'] ?? '').trim()
  const resumable = config.stream.enabled && /^[A-Za-z0-9_-]{8,64}$/.test(streamId)
  if (resumable && resumeCursor) {
    const state = streamBuffer.getState(streamId, auth.user.id)
    if (state) {
      const cursor = /^\d{1,15}$/.test(resumeCursor) ? Number(resumeCursor) : 0
      log.info('proxy.resume', { user: auth.user.id, streamId, cursor, status: state.status })
      return attachTail(req, res, { streamId, userId: auth.user.id, cursor, meta: { resumed: true } })
    }
    return fail(req, res, 410, 'stream_expired', '续推会话已过期，请重新发起请求')
  }

  // 同一个 streamId 只允许存在一个生产者：客户端没带 Last-Event-ID 又重复发起时，
  // 直接接到已有缓冲上，而不是再打一向上游把两路帧写进同一个流。
  if (resumable) {
    const existing = streamBuffer.getState(streamId, auth.user.id)
    if (existing) {
      log.info('proxy.stream_reused', { user: auth.user.id, streamId, status: existing.status })
      return attachTail(req, res, {
        streamId,
        userId: auth.user.id,
        cursor: 0,
        meta: { resumed: false, duplicate: true },
      })
    }
  }

  let upstreamRow = resolveUpstream(req, store)
  if (upstreamRow?.kind === 'dsweb') {
    const explicit = String(req.headers['x-relay-upstream'] ?? '').trim()
    // 显式指定 DS 网页上游却调用非聊天接口：明确拒绝，不偷偷换
    if (explicit) {
      return fail(req, res, 400, 'dsweb_chat_only', 'DS 网页上游只提供聊天（文件解析与网页搜索随聊天一起），不能单独调用该路径')
    }
    // 默认上游是 DS 网页账号：这类接口它接不了，自动落到下一个 API 上游
    const fallback = store.listUpstreams().find((row) => row.enabled && row.kind !== 'dsweb')
    if (!fallback) {
      return fail(req, res, 400, 'dsweb_chat_only', '当前只有 DS 网页上游；该接口需要再配置一个 API 上游')
    }
    upstreamRow = fallback
  }
  let baseUrl
  try {
    baseUrl = await assertSafeUpstream(upstreamRow.base_url)
  } catch (error) {
    return fail(req, res, error.status ?? 400, 'invalid_upstream', error.message)
  }

  const profileKey = store.decryptUpstreamKey(upstreamRow)
  const client = clientCredentials(req)
  let dsh = resolveDsh(req, store, auth)
  if (
    !dsh &&
    !client.hasAny &&
    !profileKey &&
    !config.upstreamKey &&
    config.autoDshDefault &&
    isDeepSeekUpstream(upstreamRow)
  ) {
    dsh = autoDsh(store, auth)
    if (dsh) log.debug('proxy.auto_dsh', { user: auth.user.id, account: dsh.row.id })
  }
  const serverKey = dsh ? '' : profileKey || config.upstreamKey
  const target = `${upstreamRow.base_url.replace(/\/+$/, '')}${path}${url.search}`

  const headers = buildHeaders(req, { key: serverKey, dshToken: dsh?.token, upstream: target })
  const started = Date.now()
  const stream = String(req.headers.accept ?? '').includes('text/event-stream') || path.includes('/messages')

  const controller = new AbortController()
  const headerTimer = setTimeout(() => controller.abort(new Error('upstream headers timeout')), 120_000)
  // 续推模式下客户端断开只影响消费者；生产者必须继续把上游流读完，否则重连无可回放的帧。
  if (!resumable) {
    res.on('close', () => {
      if (!res.writableEnded) controller.abort(new Error('client closed'))
    })
  }

  let upstream
  let bodyTooLarge = false
  let prepared
  try {
    prepared = await prepareBody(req, config.maxBody.proxy, () => {
      bodyTooLarge = true
    })
  } catch (error) {
    if (!res.headersSent) fail(req, res, error.status ?? 400, error.code ?? 'bad_request', error.message)
    return
  }

  // 能力开关：管理员禁用某类接口后，在打上游之前就拒绝，避免白烧额度。
  // 令牌级白名单与账号级开关取交集：任一不允许就拒。
  const meta = classifyRequest(path, prepared.text)
  const capability = capabilityOfService(meta.service) || capabilityOfPath(path)
  const caps = readCapabilities(store)
  const allowedByToken = tokenCapabilities(auth)
  const tokenBlocked = allowedByToken !== null && capability && !allowedByToken.includes(capability)
  if (caps[capability] === false || tokenBlocked) {
    log.info('proxy.capability_disabled', {
      user: auth.user.id,
      path,
      capability,
      scope: tokenBlocked ? 'token' : 'account',
    })
    if (!res.headersSent) {
      fail(
        req,
        res,
        403,
        'capability_disabled',
        tokenBlocked
          ? `该令牌未开启「${capabilityLabels[capability] ?? capability}」能力，请在令牌管理中调整`
          : disabledMessage(capability)
      )
    }
    return
  }

  const breaker = breakerFor(upstreamRow.id || upstreamRow.base_url)
  if (!breaker.allow()) {
    log.warn('proxy.breaker_open', { user: auth.user.id, path, profile: upstreamRow.name })
    if (!res.headersSent) {
      fail(req, res, 503, 'upstream_unavailable', '上游暂时不可用，请稍后重试')
    }
    return
  }

  // 通过所有校验后再占住 streamId；若校验与上游请求之间有人抢了同一个 id，
  // 就接已有流，绝不再发第二路上游请求。
  if (resumable) {
    const created = streamBuffer.create(streamId, auth.user.id)
    if (created.existing) {
      return attachTail(req, res, {
        streamId,
        userId: auth.user.id,
        cursor: 0,
        meta: { resumed: false, duplicate: true },
      })
    }
  }

  const attemptFetch = () =>
    fetch(target, {
      method: req.method,
      headers,
      body: prepared.make(),
      duplex: 'half',
      redirect: 'manual',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3600_000)]),
    })

  await deps.proxyGate.run(async () => {
    try {
      if (prepared.replayable) {
        upstream = await withRetry(attemptFetch, {
          shouldAbort: () => controller.signal.aborted,
          onRetry: (attempt, delay) =>
            log.warn('proxy.retry', { user: auth.user.id, path, attempt, delay, profile: upstreamRow.name }),
        })
      } else {
        upstream = await attemptFetch()
      }
      breaker.recordSuccess()
    } catch (error) {
      clearTimeout(headerTimer)
      if (isRetryableUpstreamError(error)) breaker.recordFailure(error)
      if (resumable) streamBuffer.finish(streamId, 'error', { errorCode: 'upstream_error' })
      const aborted = controller.signal.aborted
      const message = aborted ? '上游连接超时或已取消' : `上游请求失败：${error.message}`
      log.warn('proxy.error', { user: auth.user.id, path, profile: upstreamRow.name, message })
      if (!res.headersSent) fail(req, res, 502, 'upstream_error', message)
      return
    }
  })

  clearTimeout(headerTimer)
  if (!upstream) return

  const responseHeaders = pickResponseHeaders(upstream)
  const contentType = String(upstream.headers.get('content-type') ?? '')
  const isStream = contentType.includes('text/event-stream')
  const upstreamOk = upstream.status >= 200 && upstream.status < 300
  // 前面已为 resumable 请求占了坑；这里确定不会进入续推时要把坑填成 error，避免留下 inflight 孤儿。
  if (resumable && (!isStream || !upstreamOk)) {
    streamBuffer.finish(streamId, 'error', { errorCode: upstreamOk ? 'not_stream' : `http_${upstream.status}` })
  }

  if (isStream) {
    responseHeaders['cache-control'] = 'no-cache, no-transform'
    responseHeaders['x-accel-buffering'] = 'no'
  }

  // 用量归类在上方已完成（meta），此处只建采样器
  const tap = new UsageTap()
  let recorded = false
  const record = () => {
    if (recorded) return
    recorded = true
    try {
      const tokens = tap.tokens()
      const unitInfo = extractUnits(meta.service, tap.text(), prepared.text)
      store.recordCall(auth.user.id, {
        method: req.method,
        path,
        profile: upstreamRow.name,
        status: upstream.status,
        ms: Date.now() - started,
        stream: isStream || stream,
        dshId: dsh?.row.id ?? '',
        bytes: Number(upstream.headers.get('content-length') ?? 0),
        service: meta.service,
        model: meta.model,
        tokensIn: tokens?.input ?? 0,
        tokensOut: tokens?.output ?? 0,
        units: unitInfo.units,
        unitKind: unitInfo.kind || meta.unitKind,
      })
      if (dsh) store.touchDsh(auth.user.id, dsh.row.id)

      // 自动抄写：走中继的对话由服务端自己存档，客户端无需手动上传
      if (isTranscribable(req, meta.service) && caps.sync !== false) {
        try {
          // 客户端把附件归档 id 放在 ?files=（JSON：{消息下标:[storageId…]}），
          // 抄写时回填到 files[].id，WebUI 才能凭 id 取原件
          const attachmentMap = parseAttachmentMap(req)
          const messages = parseRequestMessages(prepared.text, attachmentMap)
          const { text: reply, thinking } = parseReplyDetailed(tap.text())
          const title = String(req.headers['x-relay-session-title'] ?? '').slice(0, 255)
          log.debug('transcribe.tap', {
            service: meta.service,
            tapLen: tap.text().length,
            replyLen: reply.length,
            thinkingLen: thinking.length,
            msgs: messages.length,
          })
          if (messages.length) {
            transcribe(store, {
              userId: auth.user.id,
              sessionId: sessionIdOf(req),
              messages,
              reply,
              thinking,
              title,
              startedAt: started,
              // 发起这次对话的设备：抄写落库后只通知其他设备，不通知它自己
              origin: auth.tokenRow?.id,
            })
          }
        } catch (error) {
          log.warn('proxy.transcribe_failed', { message: error?.message ?? String(error) })
        }
      }
    } catch (error) {
      log.warn('proxy.record_failed', { message: error?.message ?? String(error) })
    }
  }

  if (!upstream.body) {
    res.writeHead(upstream.status, responseHeaders)
    res.end()
    record()
    log.info('proxy', {
      user: auth.user.id,
      method: req.method,
      path,
      status: upstream.status,
      ms: Date.now() - started,
      profile: upstreamRow.name,
    })
    return
  }

  // 可续推流：生产者独立把上游帧写入缓冲；浏览器断开不影响生产，重连按游标接回。
  // 只有上游确实成功且是 SSE 才进入续推；上游 4xx/5xx 即使错用了 event-stream，
  // 也要按真实状态码透传给客户端，不能包一层 200 让调用方误以为成功。
  if (resumable && isStream && upstreamOk) {
    // 先写 200 + SSE 头给首次请求（后续由 attachTail 负责）
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'close',
      'X-Accel-Buffering': 'no',
      'X-Request-Id': streamId,
      'X-Content-Type-Options': 'nosniff',
    })
    res.flushHeaders?.()
    res.write(encodeFrame({
      event: 'relay_meta',
      data: JSON.stringify({ requestId: streamId, cursor: 0, resumed: false }),
    }))

    const produce = async () => {
      try {
        const frames = parseSseFrames(Readable.fromWeb(upstream.body))
        for await (const frame of frames) {
          streamBuffer.append(streamId, frame)
          // 全部帧都喂给采样器：正文/思考要用于抄写，usage 帧用于计费。
          // 只推 usage 帧会让自动抄写只剩用户消息、丢掉助手回复。
          // 必须带换行分隔——裸 JSON 直接拼接会连成一行，逐帧解析全部失败。
          if (frame.data) tap.push(frame.data + '\n')
        }
        streamBuffer.finish(streamId, 'done')
      } catch (error) {
        streamBuffer.finish(streamId, 'error', { errorCode: 'upstream_error' })
        log.warn('proxy.producer_failed', { streamId, message: error?.message ?? String(error) })
      } finally {
        // 生产者结束时才记流水：此时 tokens 已完整
        record()
      }
    }

    // 首请求也走 tail，保证客户端拿到带 id 的帧；生产者并行跑
    void produce()
    try {
      await attachTail(req, res, { streamId, userId: auth.user.id, cursor: 0, meta: { resumed: false }, headersSent: true })
    } catch (error) {
      log.debug('proxy.tail_closed', { streamId, message: error?.message ?? String(error) })
    }
    return
  }

  res.writeHead(upstream.status, responseHeaders)
  try {
    // 非续推：边转发边采样，不阻塞客户端
    const source = Readable.fromWeb(upstream.body)
    source.on('data', (chunk) => tap.push(chunk))
    await pipeline(source, res)
  } catch (error) {
    if (res.headersSent) res.destroy()
    log.debug('proxy.stream_closed', { path, message: error?.message ?? String(error) })
  } finally {
    record()
    log.info('proxy', {
      user: auth.user.id,
      method: req.method,
      path,
      status: upstream.status,
      ms: Date.now() - started,
      stream: isStream,
      profile: upstreamRow.name,
      dsh: dsh?.row.id ?? '',
      service: meta.service,
      tokens: tap.tokens(),
    })
  }
}
