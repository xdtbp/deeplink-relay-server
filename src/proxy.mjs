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
import { refreshAfterCall } from './dsh-balance.mjs'
import { refreshAfterUpstreamCall } from './upstream-balance.mjs'
import { defaultModelOf, modelsOfBlock, canonicalModel, isDefaultModel, upstreamModelName, MODEL_FLASH, MODEL_CHAT } from './upstream-model.mjs'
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
const QUOTA_RE = /(限额|上限|额度|次数|频率|过于频繁|稍后再试|rate.?limit|too many|quota|exceeded|server is busy|usage limit|limit reached|insufficient)/i
/** DS 网页额度每天凌晨 1 点重置（本机时区） */
const nextQuotaReset = () => {
  const now = new Date()
  const target = new Date(now)
  target.setHours(1, 0, 0, 0)
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
  return target.getTime()
}

/** 从上游文案里解析重置时间（`reset on Dec 05, 2026 at 01:00`），解析不到按每天 01:00 */
const parseQuotaReset = (message) => {
  const m = /reset on ([A-Za-z]{3,9} \d{1,2}, \d{4}) at (\d{1,2}):(\d{2})/i.exec(String(message ?? ''))
  if (m) {
    const at = Date.parse(`${m[1]} ${String(Number(m[2])).padStart(2, '0')}:${m[3]}:00`)
    if (Number.isFinite(at) && at > Date.now() - 60_000) return at
  }
  return nextQuotaReset()
}

/** 把上游英文限额文案转成一句人话（保留原始信息便于排查） */
const quotaMessage = (error) => {
  const until = parseQuotaReset(error?.message)
  const raw = String(error?.message ?? '').replace(/\s+/g, ' ').slice(0, 96)
  return `DS 账号今日额度已用完，预计 ${new Date(until).toLocaleString('zh-CN', { hour12: false })} 恢复${raw ? `（上游：${raw}）` : ''}`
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

// 保留/内网域名后缀：这些名字即使不是 IP 也不允许作为上游
const PRIVATE_SUFFIX = /(^|\.)(localhost|local|localdomain|internal|intranet|corp|home|lan|home\.arpa)$/i
const isPrivateHost = (host) => isPrivateAddress(host) || PRIVATE_SUFFIX.test(String(host ?? ''))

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
  if (isPrivateHost(host)) {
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

/** listAllUpstreams 返回的是原始行，models 还是 JSON 字符串，这里统一成数组 */
const withParsedModels = (row) => {
  if (!row) return row
  if (Array.isArray(row.models)) return row
  let list = []
  try {
    const parsed = JSON.parse(row.models || '[]')
    if (Array.isArray(parsed)) list = parsed.filter((x) => typeof x === 'string' && x.trim())
  } catch {
    list = []
  }
  return { ...row, models: list }
}

/** 某块积木是否承接这个模型：第三方按模型目录匹配，其它按列内绑定/默认模型 */
const blockModelMatches = (block, entry, model) => {
  if (!block) return false
  if (String(block.kind ?? '') === 'thirdparty') {
    return modelsOfBlock(block).some((name) => name === model)
  }
  return canonicalModel(entry?.model || defaultModelOf(block)) === model
}

/** 该用户是否真的配置过来源编排（任何一列或 DS 独立路线） */
const hasRouteConfig = (store, userId) => {
  const routes = store.listUpstreamRoutes(userId)
  const anyLane = ['chat', 'files', 'search', 'speech'].some((cap) => (routes[cap] ?? []).length > 0)
  return anyLane || dsLaneCandidates(store, userId).length > 0
}

/**
 * DS 独立路线的候选账号：顺序完全来自「DS 账号」面板的轨道。
 * 从未配置（null）时按账号优先级；配置过就严格按列表，空列表 = 不启用。
 */
const dsLaneCandidates = (store, userId) => {
  const all = store.listDsWebCandidates(userId)
  const lane = store.getUpstreamDsLane(userId)
  if (!Array.isArray(lane)) return all
  const byId = new Map(all.map((row) => [row.upstream_id, row]))
  return lane.map((entry) => byId.get(entry.id)).filter(Boolean)
}

/** 能力链：当前能力支持哪些上游类型 */
const routeSupports = (kind, capability) => {
  if (capability === 'speech') return kind !== 'dsweb' && kind !== 'thirdparty'
  if (capability === 'files' || capability === 'search') return kind !== 'thirdparty'
  return true
}

/** DS 路线里配置的语音服务来源，按顺序排在语音列最前 */
const dsLaneSpeech = (store, userId) => {
  const lane = store.getUpstreamDsLane(userId)
  if (!Array.isArray(lane)) return []
  const blocks = new Map(
    store.listAllUpstreams(userId).map((row) => [row.source === 'dsh' ? 'dsh:' + row.id : row.id, row])
  )
  return lane
    .filter((entry) => !entry.id.startsWith('dsweb'))
    .filter((entry) => {
      const block = blocks.get(entry.id)
      return Boolean(block) && routeSupports(String(block.kind ?? 'deepseek'), 'speech')
    })
    .map((entry) => ({ id: entry.id, model: '' }))
}

const routeCapability = (path) => {
  const cap = capabilityOfPath(path)
  // 「工具」类（抓取/图片搜索）跟随文字聊天链路
  return cap === 'tools' ? 'chat' : cap
}

/**
 * 按能力链选上游：顺序来自 WebUI 的积木配置，逐项跳过停用/不支持的类型。
 * DS 网页账号不参与四列：它有自己的独立路线（见 handleProxy 的 DS 分支）。
 * 未配置（或全部不可用）时返回 null，继续走「默认上游」兜底。
 */
const modelConfigured = (store, userId, model) => {
  const wanted = canonicalModel(model)
  if (!wanted) return true
  if (wanted === MODEL_CHAT) return dsLaneCandidates(store, userId).length > 0
  const blocks = store.listAllUpstreams(userId)
  const byId = new Map(blocks.map((row) => [row.source === 'dsh' ? 'dsh:' + row.id : row.id, withParsedModels(row)]))
  for (const entry of store.listUpstreamRoutes(userId, 'chat')) {
    const block = byId.get(entry.id) || withParsedModels(store.getUpstream(entry.id))
    if (!block) continue
    if (blockModelMatches(block, entry, wanted)) return true
  }
  return false
}

/** DS 独立路线是否启用（有账号就参与聊天类请求） */
const dsLaneUpstream = (store, userId, { allowDsWeb = true, capability = 'chat' } = {}) => {
  if (!allowDsWeb || capability === 'speech') return null
  const first = dsLaneCandidates(store, userId)[0]
  if (!first) return null
  return store.listAllUpstreams(userId).find((row) => row.id === first.upstream_id) ?? null
}

/**
 * 按能力链选上游。
 * DS 网页账号固定为该能力的第一优先（语音列不参与），其余按列内顺序。
 * 语音列额外把 DS 路线里配置的语音服务来源排在最前。
 */
const resolveRoutedUpstream = (store, auth, capability, wantedModel = '', { allowDsWeb = true, path = '' } = {}) => {
  if (!auth?.user?.id) return null
  const userId = auth.user.id
  const column = store.listUpstreamRoutes(userId, capability)
  const lane = capability === 'speech' ? [...dsLaneSpeech(store, userId), ...column] : column
  const blocks = store.listAllUpstreams(userId)
  const byId = new Map(blocks.map((row) => [row.source === 'dsh' ? 'dsh:' + row.id : row.id, withParsedModels(row)]))
  const dsRow = dsLaneUpstream(store, userId, { allowDsWeb, capability })
  // 「默认」不是未知模型：它表示按列顺序走第一块，不参与严格校验
  const model = isDefaultModel(wantedModel) ? '' : canonicalModel(wantedModel)

  if (model === MODEL_CHAT) return dsRow ? { row: dsRow, dsh: null } : null

  if (model) {
    for (const entry of lane) {
      const block = byId.get(entry.id) || withParsedModels(store.getUpstream(entry.id))
      if (!block) continue
      if (!blockModelMatches(block, entry, model)) continue
      return toRoutedEntry(store, auth, entry, block, capability, path)
    }
    // 「未知模型报错」现在是固定行为：没有积木配置这个模型就直接报错
    return { strictMiss: true, model }
  }

  if (dsRow) return { row: dsRow, dsh: null }

  for (const entry of lane) {
    const block = byId.get(entry.id) || withParsedModels(store.getUpstream(entry.id))
    if (!block) continue
    const routed = toRoutedEntry(store, auth, entry, block, capability, path)
    if (routed) {
      if (entry.model) routed.model = entry.model
      return routed
    }
  }
  return null
}

/** DS 独立路线是否真的可用（有启用的账号才能提供 DeepSeek-Chat） */
export const dsLaneEnabled = (store, userId) => dsLaneCandidates(store, userId).length > 0

/**
 * 客户端 /client/chat 的候选上游：按聊天列顺序给出可依次尝试的 { row, dsh, model }。
 * 与代理层共用同一套路由规则（模型匹配、DSH 账号、第三方协议），
 * 但排除 DS 网页账号——客户端里的 DS 账号是独立 source，不走 API 源。
 */
export const clientChatCandidates = (store, auth, wantedModel = '') => {
  const userId = auth?.user?.id
  const result = { candidates: [], strictMiss: '' }
  if (!userId) return result
  const list = result.candidates
  const seen = new Set()
  const push = (routed) => {
    if (!routed?.row) return
    const key = routed.dsh ? `dsh:${routed.dsh.row.id}` : String(routed.row.id || routed.row.base_url || '')
    if (!key || seen.has(key)) return
    seen.add(key)
    list.push(routed)
  }
  try {
    const routed = resolveRoutedUpstream(store, auth, 'chat', wantedModel, { allowDsWeb: false, path: '/chat/completions' })
    if (routed?.strictMiss) {
      result.strictMiss = routed.model
      return result
    }
    if (routed) push(routed)
  } catch { /* 路由失败时继续按列兜底 */ }
  const blocks = store.listAllUpstreams(userId)
  const byId = new Map(blocks.map((row) => [row.source === 'dsh' ? 'dsh:' + row.id : row.id, withParsedModels(row)]))
  for (const entry of store.listUpstreamRoutes(userId, 'chat')) {
    const block = byId.get(entry.id) || withParsedModels(store.getUpstream(entry.id))
    if (!block) continue
    const routed = toRoutedEntry(store, auth, entry, block, 'chat', '/chat/completions')
    if (!routed) continue
    if (entry.model) routed.model = entry.model
    push(routed)
  }
  // 完全没编排过：退回第一个启用的非 DS 网页上游，保持老行为
  if (!list.length) {
    const fallbackRow = store.listUpstreams().find((row) => row.enabled && row.kind !== 'dsweb')
    const row = fallbackRow ? store.getUpstream(fallbackRow.id) : null
    if (row) push({ row, dsh: null, model: '' })
  }
  return result
}

const requestProtocol = (path) => (/\/messages$/.test(String(path ?? '')) ? 'anthropic' : 'openai')

const toRoutedEntry = (store, auth, entry, block, capability, path = '') => {  if (entry.id.startsWith('dsh:')) {
    const row = store.getDsh(auth.user.id, entry.id.slice(4))
    if (!row || row.disabled || row.status !== 'ok') return null
    const token = store.decryptDshToken(row)
    if (!token) return null
    return {
      row: { id: '', name: row.name, kind: 'deepseek', base_url: config.upstream, api_key_enc: '', enabled: 1, models: entry.model ? [entry.model] : [] },
      dsh: { row, token },
      model: entry.model || '',
    }
  }
  const row = withParsedModels(store.getUpstream(entry.id))
  if (!row || !row.enabled) return null
  if (!routeSupports(String(row.kind ?? 'deepseek'), capability)) return null
  // 第三方网关：请求协议必须和它配置的协议一致，否则直接跳过（避免把 OpenAI 请求发给 Anthropic 网关）
  if (String(row.kind ?? '') === 'thirdparty' &&
      String(row.protocol || 'openai') !== requestProtocol(path)) return null
  return { row, dsh: null, model: entry.model || '' }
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
  if (row.disabled) {
    throw Object.assign(new Error('DSH 账号已停用'), { status: 400, code: 'dsh_disabled' })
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

const buildHeaders = (req, { key, dshToken, upstream, bodyLength, protocol }) => {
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
  // Anthropic 协议网关通常要求 anthropic-version；客户端没带时补一个通用版本
  if (String(protocol || '') === 'anthropic' && !headers['anthropic-version']) {
    headers['anthropic-version'] = '2023-06-01'
  }
  // 保留长度：multipart / 语音上传对 chunked 的兼容性参差不齐。
  // 改写请求体（模型名）后长度会变，必须用实际 body 长度覆盖，否则上游会等超时。
  const length = bodyLength ?? req.headers['content-length']
  if (length !== undefined && length !== null && Number(length) > 0 && req.method !== 'GET' && req.method !== 'HEAD') {
    headers['content-length'] = String(length)
  }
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
  let buffer = Buffer.concat(chunks)
  return {
    make: () => Readable.from([buffer]),
    // 改写模型名后长度会变：size/text 必须跟着 buffer 走，
    // 否则沿用旧的 content-length 会让上游一直等剩下的字节（表现为挂住超时）
    replace: (next) => { buffer = next },
    get size() { return buffer.length },
    get replayable() { return buffer.length <= config.breaker.replayBodyMax },
    // 供用量归类读取 model 字段；只对足够小的 JSON 请求体做，避免占内存
    get text() { return buffer.length <= 256 * 1024 ? buffer.toString('utf8') : '' },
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
  // DS 账号走独立路线：顺序来自「DS 账号」面板的轨道（没配置过则按账号优先级）
  const dsCandidates = dsLaneCandidates(store, auth.user.id)
  const dsWebWanted = Boolean(
    accountHeader ||
    wanted === 'dsweb' ||
    dsCandidates.some((row) => row.upstream_id === wanted)
  )
  if (chatPath) {
    // 没指定上游时，按「来源编排」的能力链选第一条（DS 账号在列表里的位置决定优先级）
    // 客户端「账号」模式固定带 x-relay-dsh: default，但账号实际指的就是 DS 网页账号；
    // 只有在显式指定了某个 DSH 账号 id 时才让位给 DSH 链路
    const dshHeader = String(req.headers['x-relay-dsh'] ?? '')
    const explicitDsh = Boolean(dshHeader && dshHeader !== 'default')
    const routedChat = !wanted && !accountHeader && !explicitDsh
      ? resolveRoutedUpstream(store, auth, 'chat', '', { path })
      : null
    const defaultRow = routedChat ? routedChat.row : null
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
      const rawModel = String(body.model || '').trim()
      const wantedCanonical = isDefaultModel(rawModel) ? '' : canonicalModel(rawModel)
      if (wantedCanonical && wantedCanonical !== MODEL_CHAT &&
          !modelConfigured(store, auth.user.id, wantedCanonical)) {
        return fail(req, res, 400, 'model_not_found', `没有积木配置模型「${wantedCanonical}」，请到「已配置的上游」添加或切换`)
      }
      // DS 网页账号只有 Flash 档，统一按规范名记账与回包
      body.model = MODEL_CHAT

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

      log.info('proxy.route', {
        user: auth.user.id,
        path,
        via: dshHeader && !explicitDsh ? 'dsweb_over_dsh_default' : 'dsweb',
        model: String(body.model || ''),
        accounts: usable.length,
        headers: {
          dsh: Boolean(req.headers['x-relay-dsh']),
          upstream: Boolean(req.headers['x-relay-upstream']),
          account: Boolean(accountHeader),
        },
      })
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
        const startedAt = Date.now()
        try {
          await handleDsWebChat({
            req, res, store, userId: auth.user.id, token, path, body,
            accountId: row.account_id, accountName: row.name,
            origin: auth.tokenRow?.id ?? '',
          })
          // DS 网页账号的调用也要进调用日志，否则用量图表里看不到 DeepSeek-Flash
          try {
            store.recordCall(auth.user.id, {
              method: req.method,
              path,
              profile: row.name || 'DS 网页账号',
              status: 200,
              ms: Date.now() - startedAt,
              stream: Boolean(body?.stream),
              dshId: '',
              bytes: 0,
              service: MODEL_CHAT,
              model: MODEL_CHAT,
              tokensIn: 0,
              tokensOut: 0,
              units: 1,
              unitKind: '',
            })
          } catch (error) {
            log.debug('proxy.dsweb_record_failed', { message: error?.message ?? String(error) })
          }
          // 对话完顺手探一次限额，对应「刷新页面就能看到」
          void probeQuota(token).then((probe) => {
            if (probe?.limited) {
              store.markDsWebLimited(row.account_id, quotaUntil, probe.reason || '今日额度用完')
            }
          }).catch(() => {})
          return
        } catch (error) {
          lastError = error
          // 代码层面的错误（不是上游返回的）要单独记 error，否则会伪装成「上游失败」静默掉
          if (/is not defined|Cannot read|TypeError|ReferenceError/.test(String(error?.message ?? ''))) {
            log.error('proxy.dsweb_bug', {
              message: String(error?.message ?? ''),
              stack: String(error?.stack ?? '').split('\n').slice(0, 4).join(' | '),
            })
          }
          // 已经写出响应头就没法换账号了，只能把错误交给流
          if (res.headersSent) return
          // 请求本身有问题时换账号也没用，直接返回（不要 throw 到外层变 500）
          if (error?.status === 400 || error?.status === 413) {
            return fail(req, res, error.status, error.code || 'upstream_rejected', error.message)
          }
          const tokenBroken = error?.status === 401 || error?.status === 403 || /令牌|token|未登录|登录/i.test(String(error?.message ?? ''))
          if (isQuotaError(error) || tokenBroken) {
            const reason = String(error.message || (tokenBroken ? '令牌失效' : '今日额度用完')).slice(0, 200)
            // 限额按天重置；令牌问题给 1 小时后重试的机会
            const until = tokenBroken && !isQuotaError(error) ? Date.now() + 3600_000 : parseQuotaReset(error.message)
            store.markDsWebLimited(row.account_id, until, reason)
            log.warn('proxy.dsweb_switch', { account: row.account_id, reason })
          }
          // 其它错误（网络/网关/协议）也继续试下一个账号
          continue
        }
      }
      const quota = Boolean(lastError && (isQuotaError(lastError) || lastError.status === 429))
      return fail(req, res, quota ? 429 : 502, quota ? 'dsweb_limited' : 'dsweb_failed',
        quota ? quotaMessage(lastError) : (lastError?.message || 'DS 网页账号都不可用'))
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

  // 先读请求体：客户端用 model 指定走哪块积木（默认 / DeepSeek-Flash / DeepSeek-Pro / 第三方模型）
  let wantedModel = ''
  try {
    const parsed = prepared.text ? JSON.parse(prepared.text) : null
    wantedModel = String(parsed?.model ?? '').trim()
  } catch {
    wantedModel = ''
  }

  let upstreamRow = null
  let routedDsh = null
  let routedModel = ''
  const explicitUpstream = String(req.headers['x-relay-upstream'] ?? '').trim()
  try {
    if (!explicitUpstream) {
      const routed = resolveRoutedUpstream(store, auth, routeCapability(path), wantedModel, {
        allowDsWeb: !req.headers['x-relay-dsh'],
        path,
      })
      if (routed?.strictMiss) {
        return fail(req, res, 400, 'model_not_found', `没有积木配置模型「${routed.model}」，请到「已配置的上游」添加或切换`)
      }
      if (routed) {
        upstreamRow = routed.row
        routedDsh = routed.dsh
        routedModel = routed.model || ''
      }
    }
    if (!upstreamRow) {
      // 只给「完全没配置过」的用户保留默认上游兜底；
      // 已经编排过就严格按列表走，避免静默走回开放平台这类未知通路。
      if (!explicitUpstream && hasRouteConfig(store, auth.user.id)) {
        return fail(req, res, 400, 'no_available_upstream',
          '「来源编排」里没有可用的积木承接这个请求：请到「上游接口 → 已配置的上游」添加来源或调整顺序')
      }
      upstreamRow = resolveUpstream(req, store)
    }
  } catch (error) {
    return fail(req, res, error.status ?? 400, error.code ?? 'upstream_error', error.message)
  }
  if (chatPath) {
    log.info('proxy.chat_route', {
      user: auth.user.id,
      path,
      upstream: upstreamRow.name,
      kind: upstreamRow.kind,
      model: wantedModel || '(空)',
      dsAccounts: store.listDsWebAccounts(auth.user.id).length,
      headers: {
        dsh: Boolean(req.headers['x-relay-dsh']),
        upstream: Boolean(req.headers['x-relay-upstream']),
        account: Boolean(req.headers['x-relay-account']),
      },
    })
  }
  if (upstreamRow?.kind === 'dsweb') {
    const explicit = String(req.headers['x-relay-upstream'] ?? '').trim()
    // 显式指定 DS 网页上游却调用非聊天接口：明确拒绝，不偷偷换
    if (explicit) {
      return fail(req, res, 400, 'dsweb_chat_only', 'DS 网页上游只提供聊天（文件解析与网页搜索随聊天一起），不能单独调用该路径')
    }
    // DS 网页账号接不了这些接口：先按该能力链重新选一个非 DS 来源，实在没有才落到任意 API 上游
    const capability = routeCapability(path)
    const alt = resolveRoutedUpstream(store, auth, capability, wantedModel, { allowDsWeb: false, path })
    if (alt?.strictMiss) {
      return fail(req, res, 400, 'model_not_found', `没有积木配置模型「${alt.model}」，请到「已配置的上游」添加或切换`)
    }
    if (alt) {
      upstreamRow = alt.row
      routedDsh = alt.dsh
      routedModel = alt.model || ''
    } else {
      // 兼容完全没编排过的用户：给一条启用的非 DS 上游兜底。
      // 必须用 getUpstream 取完整行，listUpstreams 不带 api_key_enc（否则会把密钥丢掉）。
      const fallbackRow = store.listUpstreams().find((row) => row.enabled && row.kind !== 'dsweb')
      const fallback = fallbackRow ? store.getUpstream(fallbackRow.id) : null
      if (!fallback) {
        return fail(req, res, 400, 'dsweb_chat_only', capability === 'speech'
          ? '语音服务还没有可用来源：把 DSH 账号或 API 积木拖进「语音服务」列即可'
          : '当前只有 DS 网页上游；该接口需要再配置一个 API 上游')
      }
      upstreamRow = fallback
      routedModel = ''
    }
  }
  if (upstreamRow.kind === 'thirdparty' && !(Array.isArray(upstreamRow.models) && upstreamRow.models.length) &&
      (!wantedModel || wantedModel === '默认' || wantedModel === 'default')) {
    return fail(req, res, 400, 'model_not_configured', '这个第三方 API 还没配置模型目录，请到「上游接口 → 第三方 API」补上')
  }
  // 统一模型出口：
  //  - 官方上游（DS 网页 / DSH / DS API）一律改写为规范名对应的真实模型名（deepseek-flash / deepseek-v4-pro）
  //  - 第三方上游只在「默认/空」时补上它配置的第一个模型，显式模型原样透传
  const isThirdParty = String(upstreamRow.kind ?? '') === 'thirdparty'
  const dsViaWeb = upstreamRow.kind === 'dsweb'
  const effectiveModel = dsViaWeb
    ? MODEL_CHAT
    : routedModel || (Array.isArray(upstreamRow.models) && upstreamRow.models[0]) || MODEL_FLASH
  if (prepared.text) {
    try {
      const parsed = JSON.parse(prepared.text)
      if (parsed && typeof parsed === 'object' && 'model' in parsed) {
        const next = isThirdParty
          ? (isDefaultModel(wantedModel) ? effectiveModel : String(parsed.model ?? ''))
          : upstreamModelName(effectiveModel, upstreamRow.kind)
        if (next && next !== parsed.model) {
          parsed.model = next
          prepared.replace(Buffer.from(JSON.stringify(parsed)))
        }
      }
    } catch {
      /* 非 JSON 请求体不动 */
    }
  }
  let baseUrl
  try {
    baseUrl = await assertSafeUpstream(upstreamRow.base_url)
  } catch (error) {
    return fail(req, res, error.status ?? 400, 'invalid_upstream', error.message)
  }

  const profileKey = store.decryptUpstreamKey(upstreamRow)
  const client = clientCredentials(req)
  const dshHeader = String(req.headers['x-relay-dsh'] ?? '').trim()
  const deepSeekTarget = isDeepSeekUpstream(upstreamRow)
  // DSH 令牌只对 DeepSeek 上游有效：发给第三方网关会把它的 Authorization 顶掉
  if (!deepSeekTarget && dshHeader) {
    return fail(req, res, 400, 'dsh_not_supported',
      `「${upstreamRow.name || '该上游'}」不是 DeepSeek 上游，不能使用 DSH 账号令牌；请改用该上游自己的 API Key`)
  }
  let dsh = routedDsh || (deepSeekTarget ? resolveDsh(req, store, auth) : null)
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
  // 响应结束后按需刷新余额（默认关闭，节流 60 秒）
  res.on('close', () => {
    if (dsh?.row?.id) {
      refreshAfterCall(store, auth.user.id, dsh.row.id)
      return
    }
    if (upstreamRow.id) refreshAfterUpstreamCall(store, upstreamRow.id)
  })
  const serverKey = dsh ? '' : profileKey || config.upstreamKey
  const target = `${upstreamRow.base_url.replace(/\/+$/, '')}${path}${url.search}`

  const headers = buildHeaders(req, {
    key: serverKey,
    dshToken: dsh?.token,
    upstream: target,
    bodyLength: prepared.size,
    protocol: upstreamRow.kind === 'thirdparty' ? upstreamRow.protocol : '',
  })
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
      const cause = error?.cause?.message ? `${error.cause.message} · ` : ''
      const message = aborted ? '上游连接超时或已取消' : `上游请求失败：${cause}${error.message}`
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
