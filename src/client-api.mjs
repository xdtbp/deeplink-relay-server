/**
 * 客户端接口 v3（App 专用 facade）。
 *
 * 设计：docs/CLIENT-API-v3.md + docs/client-api-v3.json
 *  - source 维度：local / relay / ds:<accountId>，三套历史互不干涉；
 *  - 统一信封 { ok, data, error, meta }；
 *  - 统一 Job：transfer / import / export / pull / compress，进度/提示/取消一套协议。
 *
 * 这个模块只做「App 需要的那 16+4 个接口」，旧的 /web/*、/sync/*、/dsweb/* 保持不变给 WebUI 用。
 */
import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { config } from './config.mjs'
import { fail, json, log, readJson } from './http.mjs'
import { readIdentitySettings, writeIdentitySettings, resolveIdentity } from './identity.mjs'
import { chatModelList, canonicalModel, isDefaultModel, upstreamModelName, MODEL_CHAT, MODEL_FLASH } from './upstream-model.mjs'
import { clientChatCandidates, assertSafeUpstream } from './proxy.mjs'
import { extractTokens } from './usage.mjs'
import { searchHistoryBlocks, transcribe } from './transcript.mjs'
import { checkUpstreamBalance, refreshAfterUpstreamCall } from './upstream-balance.mjs'
import { refreshUserDsh, refreshAfterCall } from './dsh-balance.mjs'
import { listRemoteSessions, listAllRemoteSessions, fetchRemoteConversation, downloadRemoteFile, conversationToPayload, mergePayloads } from './dsweb.mjs'
import { normalizeMessages } from './session-shape.mjs'
import { buildPrompt, createDsSession, streamDsCompletion, regenerateDsCompletion, uploadDsFile } from './dsweb-proxy.mjs'
import { openZipBuffer, importArchive } from './archive-import.mjs'
import { buildDeepSeekSession } from './export-deepseek.mjs'
import { ZipWriter } from './zip-writer.mjs'
import { startCompress, compressJob, cancelCompress } from './blob-compress.mjs'
import { SecretBox } from './crypto.mjs'

const API_VERSION = 3
const JOBS = new Map() // jobId -> 运行期定时器等
let JOB_RUNNERS = new Map()
const SSE_CLIENTS = new Set()

/* ------------------------------------------------------------ 基础件 */

const now = () => Date.now()

const ok = (req, res, data, extra = {}) => {
  json(req, res, 200, { ok: true, data, error: null, meta: meta(req), ...extra })
}

const meta = (req) => ({
  api: API_VERSION,
  server: { name: config.name, version: config.version, time: now(), requestId: req.__reqId || '' },
})

const failClient = (req, res, status, code, message, extra = {}) => {
  json(req, res, status, {
    ok: false,
    data: null,
    error: { code, message, retryable: false, ...extra },
    meta: meta(req),
  })
}

const sourceLabelOf = (ctx, userId, source) => {
  if (source === 'local') return '本地'
  if (source === 'relay') return ctx.store.getSetting('relayName', config.name) || '中继'
  const id = String(source).slice(3)
  const row = ctx.store.getDsWebAccount(userId, id)
  return row ? (row.label || row.account || 'DS 账号') : 'DS 账号'
}

/** 列表里用的小标签：本地 / API / 账号名（比 relayName 短，避免撑坏一行） */
const sourceTagOf = (ctx, userId, source) => {
  if (source === 'relay') return 'API'
  return sourceLabelOf(ctx, userId, source)
}

const dsToken = (ctx, userId, accountId) => {
  const row = ctx.store.getDsWebAccount(userId, accountId)
  if (!row?.token_enc) return ''
  try {
    return SecretBox.open(row.token_enc, `dsweb:${userId}`)
  } catch {
    return ''
  }
}

const dsAccounts = (ctx, userId) => ctx.store.listDsWebAccountRows(userId).filter((row) => Number(row.enabled ?? 1) !== 0)

const sourceKind = (source) => (source === 'local' ? 'local' : source === 'relay' ? 'relay' : 'ds')

const fileUrl = (ctx, userId, fileId) => {
  try {
    const ticket = ctx.files.sign(userId, fileId, 'i')
    return `/api/v1/files/content?file_id=${encodeURIComponent(fileId)}&p=${ticket.p}&t=${ticket.t}&ty=${ticket.ty}`
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------ 身份 / 头像 */

const initials = (name) => {
  const text = String(name || '?').trim()
  const first = [...text][0] || '?'
  return first.toUpperCase()
}

const svgAvatar = (name, seed = '') => {
  const palettes = ['#4c8bf5', '#7c5cff', '#e06666', '#2ea043', '#f2994a', '#00a3a3']
  const code = [...String(seed || name || 'x')].reduce((sum, ch) => sum + ch.charCodeAt(0), 0)
  const bg = palettes[code % palettes.length]
  const ch = initials(name)
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">` +
      `<rect width="128" height="128" rx="64" fill="${bg}"/>` +
      `<text x="64" y="82" font-family="-apple-system,Segoe UI,Noto Sans SC,sans-serif" font-size="56" font-weight="600" fill="#fff" text-anchor="middle">${ch}</text>` +
      `</svg>`
  )
}

const AVATAR_TTL = 6 * 3600 * 1000

/** 取 DS 官方头像（/api/v0/users/current 的 id_profile.picture）并缓存字节 */
const dsAvatar = async (ctx, userId, accountId) => {
  const key = `avatar:ds:${accountId}`
  const cached = ctx.store.getClientCache(key)
  if (cached) {
    try {
      const parsed = JSON.parse(cached.value)
      if (now() - Number(parsed.fetchedAt || 0) < AVATAR_TTL) return { bytes: Buffer.from(parsed.b64, 'base64'), mime: parsed.mime || 'image/png', name: parsed.name || '' }
    } catch { /* 缓存坏了重新拉 */ }
  }
  const token = dsToken(ctx, userId, accountId)
  if (!token) return null
  try {
    const res = await fetch(`${config.dsweb.base}/api/v0/users/current`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/131' },
      signal: AbortSignal.timeout(10000),
    })
    const payload = await res.json().catch(() => null)
    const profile = payload?.data?.biz_data?.id_profile ?? payload?.data?.biz_data?.id_profiles?.[0] ?? {}
    const name = String(profile?.name ?? '')
    const picture = String(profile?.picture ?? '')
    if (!picture) return { bytes: null, mime: '', name }
    try { await assertSafeUpstream(picture) } catch { return { bytes: null, mime: '', name } }
    const img = await fetch(picture, { signal: AbortSignal.timeout(15000) })
    if (!img.ok) return { bytes: null, mime: '', name }
    const buf = Buffer.from(await img.arrayBuffer())
    const sniffed = buf.length > 3 && buf[0] === 0x89 && buf[1] === 0x50
      ? 'image/png'
      : buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8
        ? 'image/jpeg'
        : buf.subarray(0, 4).toString('latin1') === 'RIFF'
          ? 'image/webp'
          : String(img.headers.get('content-type') || 'image/png').split(';')[0]
    const mime = sniffed || 'image/png'
    if (buf.length && buf.length < 4 * 1024 * 1024) {
      ctx.store.setClientCache(key, JSON.stringify({ b64: buf.toString('base64'), mime, name, fetchedAt: now() }))
      return { bytes: buf, mime, name }
    }
    return { bytes: null, mime, name }
  } catch {
    return null
  }
}

/** 把相对 avatarUrl 补成绝对地址，客户端可直接当 img src */
const absolutize = (req, data) => {
  const host = String(req?.headers?.host || '')
  if (!host) return data
  const proto = req.headers['x-forwarded-proto'] || (req.socket && req.socket.encrypted ? 'https' : 'http')
  const origin = `${proto}://${host}`
  const walk = (value) => {
    if (typeof value === 'string') return value.startsWith('/api/v1/client/avatar') ? origin + value : value
    if (Array.isArray(value)) return value.map(walk)
    if (value && typeof value === 'object') {
      const out = {}
      for (const key of Object.keys(value)) out[key] = walk(value[key])
      return out
    }
    return value
  }
  return walk(data)
}

const avatarUrl = (source) => `/api/v1/client/avatar?source=${encodeURIComponent(source)}&v=${Math.floor(now() / 3600000)}`

const decodeDataImage = (value) => {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(value || ''))
  if (!match) return null
  try {
    return { data: Buffer.from(match[2], 'base64'), mime: match[1] }
  } catch {
    return null
  }
}

const fetchImage = async (url) => {
  try {
    if (!/^https?:/i.test(String(url || ''))) return null
    // 头像地址来自账号资料，可能是任意 URL：做一次出站安全校验，避免被拿来打内网
    await assertSafeUpstream(url)
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    const mime = String(res.headers.get('content-type') || '').split(';')[0]
    if (!/^image\//i.test(mime)) return null
    const data = Buffer.from(await res.arrayBuffer())
    return data.length && data.length < 4 * 1024 * 1024 ? { data, mime } : null
  } catch {
    return null
  }
}

/**
 * 头像来源解析：
 *  - local / relay：当前身份配置（可能是 DSH 账号）的昵称与头像
 *  - dsh:<id>：DSH 账号 profile.avatar
 *  - ds:<id>：DS 网页账号官方头像
 *  - dsweb:<id>：DS 网页账号（官方无头像，用首字母占位）
 */
const resolveAvatarImage = async (ctx, userId, source) => {
  if (source === 'local') {
    // 本地账号用本机设置里的名称/头像，不跟随「身份来源」
    const settings = readIdentitySettings(ctx.store)
    const name = settings.name || ctx.store.getSetting('relayName', config.name)
    const inline = decodeDataImage(settings.avatar)
    if (inline) return { ...inline, name }
    const remote = await fetchImage(settings.avatar)
    if (remote) return { ...remote, name }
    return { data: null, mime: '', name }
  }
  const identity = resolveIdentity(ctx.store, userId)
  if (source === 'relay') {
    // API 账号跟随当前身份来源（如 DSH 账号）的昵称与头像
    const inline = decodeDataImage(identity.avatar)
    if (inline) return { ...inline, name: identity.name }
    const remote = await fetchImage(identity.avatar)
    if (remote) return { ...remote, name: identity.name }
    return { data: null, mime: '', name: identity.name }
  }
  if (source.startsWith('dsh:')) {
    const row = ctx.store.getDsh(userId, source.slice(4))
    if (!row) return { data: null, mime: '', name: '' }
    let profile = {}
    try { profile = JSON.parse(row.profile || '{}') } catch { profile = {} }
    const name = profile.name || row.name || ''
    const inline = decodeDataImage(profile.avatar)
    if (inline) return { ...inline, name }
    const remote = await fetchImage(profile.avatar)
    if (remote) return { ...remote, name }
    return { data: null, mime: '', name }
  }
  if (source.startsWith('dsweb:')) {
    const accountId = source.slice(6)
    // 身份来源是 DS 网页账号时也要出官方头像，而不是占位图
    const got = await dsAvatar(ctx, userId, accountId).catch(() => null)
    if (got?.bytes) return { data: got.bytes, mime: got.mime || 'image/png', name: got.name || '' }
    const row = ctx.store.getDsWebAccount(userId, accountId)
    return { data: null, mime: '', name: row?.label || row?.account || 'DS' }
  }
  if (source.startsWith('ds:')) {
    const accountId = source.slice(3)
    const got = await dsAvatar(ctx, userId, accountId).catch(() => null)
    if (got?.bytes) return { data: got.bytes, mime: got.mime || 'image/png', name: got.name || '' }
    const row = ctx.store.getDsWebAccount(userId, accountId)
    return { data: null, mime: '', name: row?.label || row?.account || 'DS' }
  }
  return { data: null, mime: '', name: '' }
}

const identityView = async (ctx, userId) => {
  const identity = resolveIdentity(ctx.store, userId)
  const settings = readIdentitySettings(ctx.store)
  const local = {
    username: ctx.store.listUsers().find((u) => u.id === userId)?.username || 'admin',
    displayName: identity.name || '本地',
    avatarUrl: avatarUrl('local'),
  }
  // API（relay）跟随「身份」里当前配置的头像来源：身份选了 DSH 账号时，
  // 客户端切到 API 账号拿到的就是该 DSH 账号的昵称与头像。
  const relay = { name: identity.name || ctx.store.getSetting('relayName', config.name), avatarUrl: avatarUrl('relay') }
  const rows = dsAccounts(ctx, userId)
  const list = []
  for (const row of rows) {
    const fetched = await dsAvatar(ctx, userId, row.id).catch(() => null)
    const picture = fetched?.bytes ? `data:${fetched.mime || 'image/jpeg'};base64,${fetched.bytes.toString('base64')}` : ''
    list.push({
      accountId: row.id,
      label: row.label || row.account || 'DS 账号',
      avatarUrl: avatarUrl(`ds:${row.id}`),
      avatar: picture,
      available: Boolean(fetched?.bytes) || Boolean(dsToken(ctx, userId, row.id)),
      name: fetched?.name || row.label || '',
    })
  }
  return {
    effective: {
      displayName: identity.name,
      // dsweb:<id> 与 ds:<id> 是同一个 DS 网页账号：头像统一走官方头像接口
      avatarUrl: avatarUrl(identity.source?.startsWith('dsweb:') ? `ds:${identity.source.slice(6)}` : (identity.source || 'local')),
      origin: identity.source || 'local',
    },
    localUser: local,
    relay,
    dsAccounts: list,
    options: ['local', 'relay', ...rows.map((row) => `ds:${row.id}`)],
    settings: { source: settings.source || 'local' },
  }
}

/* ------------------------------------------------------------ 源列表 */

const sourcesView = (ctx, userId) => {
  const relayName = ctx.store.getSetting('relayName', config.name) || '中继'
  // API 账号展示当前配置的身份（昵称/头像来源），与 identity.effective 保持一致
  const identity = resolveIdentity(ctx.store, userId)
  const dsRows = dsAccounts(ctx, userId)
  const sources = [
    {
      id: 'local',
      kind: 'local',
      label: '本地',
      shortLabel: '本地',
      order: 0,
      enabled: true,
      group: 'local',
      groupLabel: '本地 / API',
      groupOrder: 0,
      includes: ['local', 'relay'],
      avatarUrl: avatarUrl('local'),
      capabilities: {
        listSessions: true, readSession: true, sendMessages: true, stream: true, copyMode: true,
        attachments: true, models: true, balance: true, refreshList: 'auto',
        transferIn: ['upload', 'download', 'replay'], transferOut: ['download', 'upload'],
      },
      status: { state: 'ready', message: '', lastError: '' },
      sessionCount: ctx.store.countSessionsBySource(userId, 'local'),
      lastSyncAt: 0,
    },
  ]
  for (const row of dsRows) {
    sources.push({
      id: `ds:${row.id}`,
      kind: 'ds',
      label: row.label || row.account || 'DS 账号',
      shortLabel: shortLabelOf(row.label || row.account || 'DS'),
      order: 2 + sources.length,
      enabled: true,
      group: 'ds',
      groupLabel: row.label || row.account || 'DS 账号',
      groupOrder: 1 + sources.length,
      avatarUrl: avatarUrl(`ds:${row.id}`),
      capabilities: {
        listSessions: true, readSession: true, sendMessages: true, stream: true, copyMode: true,
        attachments: true, models: true, balance: false, refreshList: 'auto',
        transferIn: ['download', 'upload', 'replay'], transferOut: ['download'],
      },
      status: { state: dsToken(ctx, userId, row.id) ? 'ready' : 'expired', message: '', lastError: '' },
      // 列表是官方实时拉取，只有刚拉过才有数字；本地不再保存 DS 会话
      sessionCount: dsLiveCount(ctx, userId, row.id),
      sessionCountSource: 'live',
      lastSyncAt: Number(row.last_sync_at) || 0,
    })
  }
  const apiState = apiSourceState(ctx, userId)
  sources.splice(1, 0, {
    id: 'relay',
    kind: 'relay',
    // 昵称跟随身份配置：客户端切到 API 账号时看到的就是当前头像来源（如 DSH 账号）的昵称
    label: identity.name || relayName,
    name: identity.name || relayName,
    displayName: identity.name || relayName,
    shortLabel: 'API',
    order: 1,
    enabled: true,
    // 与「本地」并成一类：本地库里既有本机记录，也有经 API 发出的对话
    group: 'local',
    groupLabel: '本地 / API',
    groupOrder: 0,
    mergedInto: 'local',
    avatarUrl: avatarUrl('relay'),
    capabilities: {
      listSessions: true, readSession: true, sendMessages: true, stream: true, copyMode: false,
      attachments: true, models: true, balance: true, refreshList: 'auto',
      transferIn: ['upload', 'download', 'replay'], transferOut: ['download', 'upload'],
    },
    status: { state: apiState.available ? 'ready' : 'error', message: apiState.message, lastError: '' },
    sessionCount: ctx.store.countSessionsBySource(userId, 'local') + ctx.store.countSessionsBySource(userId, 'relay'),
    lastSyncAt: 0,
  })
  const disabled = ctx.store.listDsWebAccountRows(userId).filter((row) => Number(row.enabled ?? 1) === 0).length
  // 分组视图：本地 + API 归为一类，DS 账号各自一类。客户端可以直接按 groups 渲染标签，
  // 不必再自己判断 relay 该不该并进本地。
  const groups = [
    {
      id: 'local',
      kind: 'local',
      label: '本地 / API',
      order: 0,
      sources: ['local', 'relay'],
      primary: 'local',
      sessionCount: ctx.store.countSessionsBySource(userId, 'local'),
      isolated: false,
    },
    ...dsRows.map((row, index) => ({
      id: `ds:${row.id}`,
      kind: 'ds',
      label: row.label || row.account || 'DS 账号',
      order: 1 + index,
      sources: [`ds:${row.id}`],
      primary: `ds:${row.id}`,
      sessionCount: ctx.store.countSessionsBySource(userId, `ds:${row.id}`),
      isolated: true,
    })),
  ]
  return { sources, groups, disabledCount: disabled, updatedAt: now() }
}

const shortLabelOf = (name) => {
  const text = String(name || 'DS')
  return [...text].length > 6 ? [...text].slice(0, 5).join('') + '…' : text
}

/** API 是否可用：只要求「服务调度里配置了积木」，不查余额/连通性 */
const apiSourceState = (ctx, userId) => {
  let blocks = []
  try { blocks = (ctx.store.listAllUpstreams(userId) || []).filter((row) => String(row.kind || '') !== 'dsweb') } catch { blocks = [] }
  const dsh = (() => { try { return ctx.store.listDsh(userId) || [] } catch { return [] } })()
  const total = blocks.length + dsh.length
  return { available: total > 0, blocks: total, message: total > 0 ? '' : '还没有配置 API / DSH 积木' }
}

const relayUpstreamRows = (ctx, userId) =>
  (ctx.store.listAllUpstreams(userId) || []).filter((row) => row.enabled && row.kind !== 'dsweb' && row.base_url && /^https?:/i.test(String(row.base_url)))

const transferMatrix = () => ({
  matrix: [
    { from: 'local', to: 'relay', mode: 'upload', supported: true, clientWork: true },
    { from: 'relay', to: 'local', mode: 'download', supported: true, clientWork: true },
    { from: 'ds', to: 'local', mode: 'download', supported: true, clientWork: true },
    { from: 'ds', to: 'relay', mode: 'download', supported: true, clientWork: true },
    { from: 'relay', to: 'ds', mode: 'replay', supported: true, clientWork: false, warnings: ['重放会消耗 DS 额度', '生成内容可能与原回复有出入'] },
    { from: 'ds', to: 'ds', mode: 'replay', supported: true, clientWork: false, note: '跨账号才有效；同账号不支持', warnings: ['需要逐条重发，耗时较长', '会消耗额度'] },
    { from: 'local', to: 'ds', mode: 'replay', supported: true, clientWork: false, experimental: true, warnings: ['无法逆向上传官方历史，只能逐条重发用户内容', '助手回复会重新生成，可能与原内容不同', '会消耗额度'] },
    { from: 'local', to: 'local', supported: false },
    { from: 'relay', to: 'relay', supported: false },
  ],
})

/* ------------------------------------------------------------ 会话 */

const sessionView = (row, source) => ({
  id: row.id,
  title: row.title || '(无标题)',
  source,
  sourceKind: sourceKind(source),
  // 实际落库来源：本地组里可能混着 API（relay）对话，客户端可用它做行内标记
  storageSource: String(row.source || source),
  sourceLabel: row.__label || '',
  createdAt: Number(row.created_at) || 0,
  updatedAt: Number(row.updated_at) || 0,
  size: Number(row.size) || 0,
  messageCount: row.message_count ?? null,
  attachmentCount: row.attachment_count ?? null,
  pinned: Boolean(row.pinned),
  imported: String(row.origin || '') === 'import',
  link: row.link_source ? { source: row.link_source, remoteId: row.link_remote_id || '' } : null,
  // 搜索命中摘要（DS 全文搜索会带）
  snippet: row.snippet || '',
  snippetThink: Boolean(row.snippet_think),
  matchCount: Number(row.match_count) || 0,
  // 三种来源都支持读取详情；附件在读取 DS 详情时按需归档
  attachmentsEnabled: true,
  capabilities: { read: true, transfer: true, delete: true, rename: true, attachments: true },
})

const payloadOf = (ctx, userId, id) => {
  const row = ctx.store.getSession(userId, id)
  if (!row) return null
  return ctx.store.sessionPayload(row)?.payload ?? null
}

const countSessionFiles = (payload) => {
  let files = 0
  let bytes = 0
  for (const message of payload?.messages ?? []) {
    for (const file of message?.files ?? []) {
      files += 1
      bytes += Number(file?.size) || 0
    }
  }
  return { files, bytes }
}

/** 把官方附件补进本地归档（返回写回后的 payload） */
const ensureArchived = async (ctx, userId, accountId, token, payload) => {
  if (!payload?.messages) return payload
  const archive = ctx.files
  for (const message of payload.messages) {
    for (const file of message.files ?? []) {
      const remoteId = String(file.remoteId || file.id || '')
      if (!remoteId.startsWith('file-')) continue
      if (file.archived && String(file.id || '').startsWith('file_')) continue
      const known = ctx.store.getAppFileByRemote(userId, remoteId)
      if (known) {
        file.id = known.id
        file.size = known.size || file.size
        file.mime = known.mime || file.mime
        file.name = known.name || file.name
        file.kind = known.is_image ? 'image' : 'file'
        file.archived = true
        delete file.signedPath
        continue
      }
      if (!archive) continue
      try {
        const got = await downloadRemoteFile(token, remoteId, {
          isImage: file.kind === 'image' || /^image\//i.test(String(file.mime || '')),
          name: file.name,
          entry: file.signedPath ? { id: remoteId, signed_path: file.signedPath, file_name: file.name } : null,
        })
        const saved = archive.saveSync(userId, got.data, { name: got.name || file.name || 'attachment', mime: got.mime || file.mime || '', remoteId })
        file.id = saved.id
        file.name = saved.name || file.name
        file.mime = saved.mime || file.mime
        file.size = saved.size
        file.kind = saved.is_image ? 'image' : 'file'
        file.archived = true
      } catch (error) {
        file.archived = false
        log.warn('client.file_failed', { remoteId, message: error?.message ?? String(error) })
      } finally {
        delete file.signedPath
      }
    }
  }
  return payload
}

const upsertDsSession = (ctx, userId, accountId, payload, origin = 'pull') => {
  const source = `ds:${accountId}`
  if (!payload || !String(payload.id || '').trim()) return null
  ctx.store.upsertSessionFromServer(userId, payload.id, payload)
  ctx.store.setSessionSource(userId, payload.id, source, { origin })
  return payload
}

/** 官方回答是否已落库出正文（刚生成时可能先出现空壳消息） */
const hasAnswerText = (message) => {
  if (String(message?.content ?? '').trim()) return true
  const blocks = Array.isArray(message?.blocks) ? message.blocks : []
  return blocks.some((block) => {
    if (block?.type === 'text') return String(block.text ?? '').trim() !== ''
    if (block?.type === 'thinking') return String(block.text ?? block.thinking ?? '').trim() !== ''
    return false
  })
}

/**
 * 客户端要求每条消息都有字符串 id 与 parentId，时间戳是整数；
 * 缺 id / 浮点时间戳都可能让严格类型的客户端判整条会话加载失败（空白页）。
 * 只有真的有问题时才规整，正常数据原样返回，避免多余的重排。
 */
const ensureMessageIds = (list) => {
  const messages = Array.isArray(list) ? list : []
  if (!messages.length) return messages
  let dirty = false
  let shapeBroken = false
  const fixed = messages.map((message) => {
    if (!message || typeof message !== 'object') { dirty = true; shapeBroken = true; return message }
    if (typeof message.id !== 'string' || !message.id || !('parentId' in message)) { dirty = true; shapeBroken = true }
    const at = Number(message.createdAt)
    if (Number.isFinite(at) && !Number.isInteger(at)) {
      dirty = true
      return { ...message, createdAt: Math.round(at) }
    }
    return message
  })
  if (!dirty) return messages
  return shapeBroken ? normalizeMessages(fixed) : fixed
}

/**
 * DS 会话正文回源。
 * 列表刷新只写 stub（messages: []），点开时必须去官方取正文并写回本地，
 * 否则「新会话点开全空白、早期会话却有内容」——因为早期是完整拉取过的。
 */
const hydrateDsPayload = async (ctx, userId, source, id, current = null, { force = false } = {}) => {
  const accountId = source.slice(3)
  const token = dsToken(ctx, userId, accountId)
  if (!token) throw Object.assign(new Error('DS 账号令牌失效，请重新登录'), { status: 409, code: 'source_unavailable' })
  const remote = await fetchRemoteConversation(token, id)
  if (!String(remote?.id || '').trim()) remote.id = id
  // DS 账号是官方的实时映射：正文、版本分支都只认官方返回。
  // 本地归档只用于官方读取失败时兜底，不能反过来覆盖官方的版本表（否则会出现幽灵重新生成）。
  remote.id = id
  remote.messages = ensureMessageIds(remote.messages)
  return remote
}

const refreshDsList = async (ctx, userId, accountId, { pages = 3 } = {}) => {
  const token = dsToken(ctx, userId, accountId)
  if (!token) throw Object.assign(new Error('DS 账号令牌已失效'), { status: 409, code: 'source_unavailable' })
  let cursor = ''
  let count = 0
  for (let page = 0; page < Math.max(1, pages); page += 1) {
    const pageData = await listRemoteSessions(token, cursor)
    for (const item of pageData.sessions ?? []) {
      if (!item?.id) continue
      const existing = ctx.store.getSession(userId, item.id)
      // 用户删过的会话（含官方删除失败的情况）不允许被下一次列表刷新复活
      if (existing && existing.deleted) continue
      const payload = {
        id: item.id,
        title: item.title || '',
        pinned: Boolean(item.pinned),
        createdAt: Number(item.createdAt) || now(),
        updatedAt: Number(item.updatedAt) || now(),
        messages: [],
        source: 'deepseek-web',
      }
      if (!existing) {
        ctx.store.upsertSessionFromServer(userId, item.id, payload)
        ctx.store.setSessionSource(userId, item.id, `ds:${accountId}`, { origin: 'pull' })
      } else if (String(existing.source || 'local').startsWith('ds:')) {
        const current = ctx.store.sessionPayload(existing)?.payload
        if (!current || !(current.messages ?? []).length) ctx.store.upsertSessionFromServer(userId, item.id, payload)
        ctx.store.setSessionSource(userId, item.id, `ds:${accountId}`, { origin: 'pull' })
      }
      // 已经作为本地会话存在的同 id 记录不抢归属：避免把真实本地历史挪到 DS 源
      count += 1
    }
    if (!pageData.hasMore || !pageData.cursor) break
    cursor = String(pageData.cursor)
  }
  return count
}

/**
 * DS 全文搜索：官方网页的搜索接口是 `POST /api/v0/index/query`（SSE）。
 * 它按消息返回命中项（正文与思考都会命中），这里按会话聚合，给列表页用。
 * 结果缓存 2 分钟，避免客户端分页/重复输入把官方接口打满。
 */
const DS_SEARCH_TTL = 2 * 60_000
const DS_SEARCH_CACHE = new Map()
const dsSearchKey = (userId, accountId, q) => `${userId}:${accountId}:${q}`

/** 官方搜索结果里的富文本结构 {parts:[{text,highlight}],is_begin,is_end} → 纯文本 */
const partsText = (value) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  const parts = Array.isArray(value?.parts) ? value.parts : Array.isArray(value) ? value : []
  return parts.map((part) => (typeof part === 'string' ? part : String(part?.text ?? ''))).join('')
}

const searchDsSessions = async (ctx, userId, accountId, q) => {
  const needle = String(q || '').trim().slice(0, 120)
  if (!needle) return { items: [], at: now() }
  const cacheKey = dsSearchKey(userId, accountId, needle)
  const cached = DS_SEARCH_CACHE.get(cacheKey)
  if (cached && now() - cached.at < DS_SEARCH_TTL) return cached
  const token = dsToken(ctx, userId, accountId)
  if (!token) throw Object.assign(new Error('DS 账号令牌已失效，请重新登录'), { status: 409, code: 'source_unavailable' })

  const response = await fetch(`${config.dsweb.base}/api/v0/index/query`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'text/event-stream',
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131',
    },
    body: JSON.stringify({ query: needle }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    throw Object.assign(new Error(`官方搜索 HTTP ${response.status}`), { status: 502, code: 'ds_search_failed' })
  }

  const sessions = new Map()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let event = ''
  let items = 0
  let done = false
  while (!done) {
    const chunk = await reader.read()
    if (chunk.done) break
    buffer += decoder.decode(chunk.value, { stream: true })
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (line.startsWith('event:')) {
        event = line.slice(6).trim()
        continue
      }
      if (!line.startsWith('data:')) continue
      const raw = line.slice(5).trim()
      if (!raw) continue
      if (event === 'close') { done = true; break }
      if (event !== 'item') continue
      let item
      try { item = JSON.parse(raw) } catch { continue }
      const id = String(item?.chat_session_id ?? '')
      if (!id) continue
      const title = partsText(item.chat_session_title)
      const text = partsText(item.content).replace(/\s+/g, ' ').trim().slice(0, 240)
      const at = Math.round((Number(item.timestamp) || 0) * 1000)
      const rec = sessions.get(id) || {
        id,
        title: title || '',
        createdAt: at,
        updatedAt: at,
        pinned: false,
        snippet: '',
        snippetThink: false,
        matchCount: 0,
      }
      if (!rec.title && title) rec.title = title
      if (at && at > rec.updatedAt) rec.updatedAt = at
      if (at && (!rec.createdAt || at < rec.createdAt)) rec.createdAt = at
      rec.matchCount += 1
      // 优先用正文命中做摘要；只有思考命中时也保留，并标注 think
      const isThink = Boolean(item.is_think)
      if (text && (!rec.snippet || (rec.snippetThink && !isThink))) {
        rec.snippet = text
        rec.snippetThink = isThink
      }
      sessions.set(id, rec)
      items += 1
      // 单个账号命中过多时截断，避免一次搜索拉太久
      if (items >= 800) { done = true; break }
    }
  }
  reader.cancel().catch(() => {})
  const list = [...sessions.values()]
    .map((item) => ({
      id: item.id,
      title: item.title,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      pinned: item.pinned,
      snippet: item.snippet,
      snippetThink: item.snippetThink,
      matchCount: item.matchCount,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const result = { items: list, at: now() }
  DS_SEARCH_CACHE.set(cacheKey, result)
  // 控制内存：只保留最近 80 个查询
  if (DS_SEARCH_CACHE.size > 80) {
    const oldest = [...DS_SEARCH_CACHE.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, DS_SEARCH_CACHE.size - 80)
    for (const [key] of oldest) DS_SEARCH_CACHE.delete(key)
  }
  return result
}

/**
 * DS 账号 = 官方网页的实时映射：列表直接从官方取，**不落库、也不读本地会话表**。
 * 只保留 60 秒的内存缓存，避免切标签时反复翻官方分页。
 * 官方失败时退回上一次的内存快照（stale=true），没有快照才报错。
 */
const DS_LIVE = new Map() // `${userId}:${accountId}` -> { at, items, pending }
/** 列表快照有效期：默认 60 分钟。只有手动刷新或定时同步才回官方翻页，日常浏览不请求官方 */
const DS_LIVE_TTL = 60 * 60_000
const dsSnapshotKey = (userId, accountId) => `dslive:v1:${userId}:${accountId}`

/** 落盘的「只有标题/时间/置顶」快照（不是聊天数据，重启后也不用立刻重翻官方） */
const readDsSnapshot = (ctx, userId, accountId) => {
  try {
    const row = ctx.store.getClientCache(dsSnapshotKey(userId, accountId))
    if (!row?.value) return null
    const items = JSON.parse(row.value)
    if (!Array.isArray(items) || !items.length) return null
    return { items, at: Number(row.updated_at) || 0 }
  } catch {
    return null
  }
}

/** 后台全量刷新（首次没有快照或增量失败时兜底）：只更新快照，不阻塞列表请求 */
const DS_FULLING = new Set()
const backgroundFullDs = (ctx, userId, accountId) => {
  const key = `${userId}:${accountId}`
  if (DS_FULLING.has(key)) return
  DS_FULLING.add(key)
  void (async () => {
    try {
      const token = dsToken(ctx, userId, accountId)
      if (!token) return
      const items = await listAllRemoteSessions(token, { maxPages: 120, paceMs: 120 })
      ctx.store.setClientCache(dsSnapshotKey(userId, accountId), JSON.stringify(items), now())
      DS_LIVE.set(key, { at: now(), items })
    } catch (error) {
      log.warn('client.ds_full_refresh_failed', { accountId, message: String(error?.message ?? error) })
    } finally {
      DS_FULLING.delete(key)
    }
  })()
}

/**
 * DS 账号 = 官方网页的实时映射：列表只读快照，**不阻塞客户端等待官方翻页**。
 *  - 有快照：立即返回；到期/force 时在后台全量刷新（全量保证删除、置顶、排序都正确）。
 *  - 没有快照：先同步拉前几页给首屏，剩余历史后台补齐。
 * 这样既不会因为增量合并产生重复/归属问题，也不用让客户端等几十页。
 */
export const dsLiveList = async (ctx, userId, accountId, { force = false } = {}) => {
  const key = `${userId}:${accountId}`
  const hit = DS_LIVE.get(key)
  const snap = hit?.items?.length ? { items: hit.items, at: Number(hit.at) || 0 } : readDsSnapshot(ctx, userId, accountId)
  // 手动下拉（force）必须让用户看到新列表：同步回官方拉前几页再返回，后台继续补全；
  // 自动切换标签仍走 TTL/60 秒去抖，避免把官方接口打满。
  if (snap && force) {
    const token = dsToken(ctx, userId, accountId)
    if (!token) throw Object.assign(new Error('DS 账号令牌已失效，请重新登录'), { status: 409, code: 'source_unavailable' })
    const items = await listAllRemoteSessions(token, { maxPages: 8, paceMs: 120 })
    const at = now()
    ctx.store.setClientCache(dsSnapshotKey(userId, accountId), JSON.stringify(items), at)
    DS_LIVE.set(key, { at, items })
    backgroundFullDs(ctx, userId, accountId)
    return { items, at, stale: false, cached: false, partial: true, refreshing: true }
  }
  const minAge = DS_LIVE_TTL
  if (snap) {
    const due = now() - snap.at >= minAge
    if (due) backgroundFullDs(ctx, userId, accountId)
    return { items: snap.items, at: snap.at, stale: due, cached: true, refreshing: due }
  }
  const token = dsToken(ctx, userId, accountId)
  if (!token) throw Object.assign(new Error('DS 账号令牌已失效，请重新登录'), { status: 409, code: 'source_unavailable' })
  // 首次没有快照：先拉前几页让列表马上能用，剩余页由后台全量补齐
  const items = await listAllRemoteSessions(token, { maxPages: 8, paceMs: 120 })
  ctx.store.setClientCache(dsSnapshotKey(userId, accountId), JSON.stringify(items), now())
  const rec = { at: now(), items }
  DS_LIVE.set(key, rec)
  backgroundFullDs(ctx, userId, accountId)
  return { items, at: rec.at, stale: false, cached: false, partial: true, refreshing: true }
}

/** 列表接口只读快照，不发请求 */
const dsLiveCount = (ctx, userId, accountId) => {
  const hit = DS_LIVE.get(`${userId}:${accountId}`)
  if (Array.isArray(hit?.items)) return hit.items.length
  return readDsSnapshot(ctx, userId, accountId)?.items.length ?? 0
}

/** 从快照里取置顶状态（官方详情接口不带这个字段） */
const dsLivePinned = (ctx, userId, accountId, id) => {
  const hit = DS_LIVE.get(`${userId}:${accountId}`)
  const items = Array.isArray(hit?.items) ? hit.items : readDsSnapshot(ctx, userId, accountId)?.items
  const found = Array.isArray(items) ? items.find((item) => item.id === id) : null
  return found ? Boolean(found.pinned) : false
}

/* ------------------------------------------------------------ Job 框架 */

const jobView = (ctx, row) => {
  const parse = (text, fallback) => {
    try {
      return text ? JSON.parse(text) : fallback
    } catch {
      return fallback
    }
  }
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    phase: parse(row.progress, {}).phase || '',
    spec: parse(row.payload, {}),
    plan: parse(row.plan, null),
    progress: parse(row.progress, { total: 0, done: 0, unit: 'session', percent: 0, etaSec: null }),
    prompts: parse(row.prompts, []),
    result: parse(row.result, null),
    events: parse(row.events, []),
    actions: {
      confirm: row.status === 'awaiting_input',
      cancel: row.status === 'running' || row.status === 'queued' || row.status === 'awaiting_input',
      pause: false,
      download: row.kind === 'export' && row.status === 'done',
    },
    createdAt: Number(row.created_at) || 0,
    startedAt: Number(row.created_at) || 0,
    finishedAt: Number(row.finished_at) || 0,
  }
}

const saveJob = (ctx, jobId, patch = {}) => {
  const current = ctx.store.getClientJob(jobId)
  if (!current) return null
  const next = { ...current, ...patch }
  ctx.store.saveClientJob(next)
  JOB_RUNNERS.set(jobId, next)
  broadcast('job.progress', { jobId, status: next.status, percent: (() => { try { return JSON.parse(next.progress || '{}').percent ?? 0 } catch { return 0 } })() })
  return next
}

const jobEvent = (ctx, jobId, level, code, message, data = {}) => {
  const row = ctx.store.getClientJob(jobId)
  if (!row) return
  let events = []
  try { events = JSON.parse(row.events || '[]') } catch { events = [] }
  const seq = (events[events.length - 1]?.seq ?? 0) + 1
  events.push({ seq, at: now(), level, code, message, data })
  if (events.length > 200) events = events.slice(-200)
  ctx.store.saveClientJob({ ...row, events: JSON.stringify(events) })
}

const setProgress = (ctx, jobId, progress) => {
  const row = ctx.store.getClientJob(jobId)
  if (!row) return
  let prev = {}
  try { prev = JSON.parse(row.progress || '{}') } catch { prev = {} }
  const next = { percent: 0, etaSec: null, ...prev, ...progress }
  if (next.total > 0) next.percent = Math.min(100, Math.round((next.done / next.total) * 100))
  ctx.store.saveClientJob({ ...row, progress: JSON.stringify(next) })
  broadcast('job.progress', { jobId, status: row.status, percent: next.percent })
}

const broadcast = (event, data) => {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  for (const res of SSE_CLIENTS) {
    try { res.write(payload) } catch { SSE_CLIENTS.delete(res) }
  }
}

const finishJob = (ctx, jobId, status, result, error = '') => {
  saveJob(ctx, jobId, { status, result: JSON.stringify(result ?? null), finished_at: now() })
  if (error) jobEvent(ctx, jobId, 'error', 'job_error', error)
  log.info('client.job_done', { job: jobId, status, error })
  broadcast('job.progress', { jobId, status, percent: status === 'done' ? 100 : 0 })
}

/* ------------------------------------------------------------ 迁移执行 */

const collectSourceSessions = (ctx, userId, source, sessionIds) => {
  if (Array.isArray(sessionIds) && sessionIds.length) {
    return sessionIds.map((id) => ctx.store.getSession(userId, String(id))).filter(Boolean)
  }
  return ctx.store.listSessionsBySource(userId, { source, limit: 50000, offset: 0 }).rows
}

const findConflict = (ctx, userId, targetSource, payload) => {
  const title = String(payload?.title ?? '').trim()
  if (!title) return null
  const { rows } = ctx.store.listSessionsBySource(userId, { source: targetSource, q: title, limit: 20 })
  return rows.find((row) => String(row.title || '').trim() === title) || null
}

const copySession = async (ctx, userId, fromSource, toSource, row, payload, { origin = 'transfer' } = {}) => {
  const target = ctx.store.getSession(userId, row.id)
  // 同一个 id 在库中只能有一条：跨源复制必须换新 id，否则会把源会话「搬走」而不是复制
  const id = target ? `${row.id}_c${randomUUID().slice(0, 4)}` : row.id
  const body = { ...payload, id, updatedAt: Number(payload.updatedAt) || now() }
  ctx.store.upsertSessionFromServer(userId, id, body)
  ctx.store.setSessionSource(userId, id, toSource, { origin, linkSource: fromSource, linkRemoteId: row.id })
  return id
}

const replayToDs = async (ctx, userId, jobId, fromSource, targetAccountId, rows) => {
  const targetToken = dsToken(ctx, userId, targetAccountId)
  if (!targetToken) throw new Error('目标 DS 账号令牌失效')
  let total = 0
  for (const row of rows) {
    let payload = payloadOf(ctx, userId, row.id)
    if (!payload) payload = { id: row.id, title: row.title, messages: [] }
    total += (payload.messages ?? []).filter((m) => m?.role === 'user').length
  }
  setProgress(ctx, jobId, { total, done: 0, unit: 'message', percent: 0, phase: 'transferring' })
  let done = 0
  const result = { created: 0, updated: 0, skipped: 0, failed: 0, messages: 0, sessionIdMap: {}, errors: [] }
  for (const row of rows) {
    if (String(ctx.store.getClientJob(jobId)?.status || '') === 'cancelled') { jobEvent(ctx, jobId, 'warn', 'cancelled', '用户取消了任务'); break }
    let payload = payloadOf(ctx, userId, row.id)
    if (fromSource.startsWith('ds:') && (!payload || !(payload.messages ?? []).length)) {
      try {
        const token = dsToken(ctx, userId, fromSource.slice(3))
        const remote = await fetchRemoteConversation(token, row.id)
        payload = remote
        await ensureArchived(ctx, userId, fromSource.slice(3), token, payload)
      } catch (error) {
        jobEvent(ctx, jobId, 'warn', 'replay_fetch_failed', '读取源会话失败：' + (row.title || row.id), { error: String(error?.message ?? error) })
      }
    }
    payload = payload || { id: row.id, title: row.title, messages: [] }
    const userMessages = (payload.messages ?? []).filter((m) => m?.role === 'user')
    if (!userMessages.length) { result.skipped += 1; continue }
    let officialId = ''
    try {
      officialId = await createDsSession(targetToken)
      for (const message of userMessages) {
        const attachments = []
        for (const file of message.files ?? []) {
          const fileId = String(file.id || '')
          if (!fileId.startsWith('file_')) continue
          try {
            const meta = ctx.store.getAppFile(userId, fileId)
            const bytes = meta ? readFileSync(ctx.files.blobPath(meta.storage_key)) : null
            if (bytes?.length) attachments.push(await uploadDsFile(targetToken, bytes, meta.mime || file.mime || 'application/octet-stream', meta.name || file.name || 'file'))
          } catch (error) {
            jobEvent(ctx, jobId, 'warn', 'attachment_skip', `附件上传失败：${file.name || fileId}`, { error: String(error?.message ?? error) })
          }
        }
        const prompt = String(message.content ?? '')
        if (!prompt.trim() && !attachments.length) { done += 1; continue }
        await streamDsCompletion(targetToken, officialId, prompt, attachments, { thinking: false, search: false }, {
          onDelta: () => {},
          createdAt: now(),
        })
        done += 1
        result.messages += 1
        setProgress(ctx, jobId, { total, done, unit: 'message', percent: Math.round((done / total) * 100) })
        jobEvent(ctx, jobId, 'info', 'transfer.message', `已重放 ${done}/${total} 条消息`)
      }
      result.created += 1
      result.sessionIdMap[row.id] = officialId
      // 把官方新会话拉回本地归档（ds 源）
      try {
        const remote = await fetchRemoteConversation(targetToken, officialId)
        const mapped = remote
        await ensureArchived(ctx, userId, targetAccountId, targetToken, mapped)
        upsertDsSession(ctx, userId, targetAccountId, mapped, 'transfer')
      } catch { /* 拉回失败不影响迁移结果 */ }
    } catch (error) {
      result.failed += 1
      if (result.errors.length < 20) result.errors.push(`${row.title || row.id}: ${error?.message ?? String(error)}`)
      jobEvent(ctx, jobId, 'error', 'transfer.session_failed', `${row.title || row.id} 迁移失败`, { error: String(error?.message ?? error) })
    }
  }
  return result
}

const transferDecision = (ctx, jobId) => {
  const row = ctx.store.getClientJob(jobId)
  let decisions = {}
  try { decisions = JSON.parse(row?.result || '{}').decisions || {} } catch { decisions = {} }
  return decisions
}

const runTransfer = async (ctx, userId, jobId, spec) => {
  const from = String(spec.from?.source || '')
  const to = String(spec.to?.source || '')
  const fromKind = sourceKind(from)
  const toKind = sourceKind(to)
  if (fromKind === toKind && from === to) throw new Error('源和目标相同')
  const rows = collectSourceSessions(ctx, userId, from, spec.from?.sessionIds)
  if (!rows.length) throw Object.assign(new Error('没有可迁移的会话'), { code: 'not_found' })
  const policy = spec.policy || {}
  const onConflict = policy.onConflict || 'ask'

  // 规划：冲突（仅本地/中继目标可按标题匹配；DS 目标在重放时另算）
  const conflicts = []
  if (toKind !== 'ds' && onConflict === 'ask') {
    for (const row of rows) {
      const payload = payloadOf(ctx, userId, row.id)
      const hit = findConflict(ctx, userId, to, payload)
      if (hit && hit.id !== row.id) conflicts.push({ row, hit })
    }
  }
  const plan = {
    from: { source: from, label: sourceLabelOf(ctx, userId, from) },
    to: { source: to, label: sourceLabelOf(ctx, userId, to) },
    mode: fromKind === 'ds' && toKind !== 'ds' ? 'download' : toKind === 'ds' ? 'replay' : 'upload',
    estimated: { sessions: rows.length, messages: 0, bytes: rows.reduce((sum, row) => sum + (Number(row.size) || 0), 0), seconds: 0 },
    sessions: rows.slice(0, 200).map((row) => {
      const conflict = conflicts.find((c) => c.row.id === row.id)
      return { id: row.id, title: row.title || '', action: conflict ? 'ask' : 'create', conflict: conflict ? { by: 'title', targetSessionId: conflict.hit.id } : null }
    }),
  }
  saveJob(ctx, jobId, { plan: JSON.stringify(plan) })
  if (conflicts.length) {
    const prompts = conflicts.slice(0, 20).map((c, index) => ({
      id: `p${index + 1}`,
      code: 'target_exists',
      level: 'warning',
      title: '目标已存在同名会话',
      message: `「${c.row.title || c.row.id}」在 ${sourceLabelOf(ctx, userId, to)} 下已存在，如何处理？`,
      options: [
        { id: 'overwrite', label: '覆盖目标', style: 'danger' },
        { id: 'new', label: '新建副本', style: 'primary' },
        { id: 'skip', label: '跳过此会话', style: 'ghost' },
      ],
      defaultOption: 'new',
      requiresInput: true,
      blocking: true,
      timeoutSec: 0,
      data: { sessionId: c.row.id, targetSessionId: c.hit.id },
    }))
    saveJob(ctx, jobId, { status: 'awaiting_input', prompts: JSON.stringify(prompts) })
    jobEvent(ctx, jobId, 'warn', 'conflict', `发现 ${conflicts.length} 个同名会话，等待用户选择`)
    return { awaiting: true }
  }

  saveJob(ctx, jobId, { status: 'running', prompts: '[]' })
  setProgress(ctx, jobId, { total: rows.length, done: 0, unit: 'session', phase: 'transferring' })
  const result = { created: 0, updated: 0, skipped: 0, failed: 0, errors: [], sessionIdMap: {}, decisions: transferDecision(ctx, jobId) }
  if (toKind === 'ds') {
    const replaced = await replayToDs(ctx, userId, jobId, from, to.slice(3), rows)
    Object.assign(result, replaced)
  } else {
    const decisions = result.decisions || {}
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]
      const decision = decisions[row.id] || onConflict
      try {
        if (decision === 'skip') { result.skipped += 1 } else {
          let payload = payloadOf(ctx, userId, row.id)
          if (!payload) {
            // ds 源的空壳：按需从官方拉
            if (fromKind === 'ds') {
              const token = dsToken(ctx, userId, from.slice(3))
              const remote = await fetchRemoteConversation(token, row.id)
              payload = remote
              await ensureArchived(ctx, userId, from.slice(3), token, payload)
            } else {
              payload = { id: row.id, title: row.title, messages: [] }
            }
          } else if (fromKind === 'ds') {
            // 迁移前先回官方重新拉一次：迁走的是「当前最新」的会话，而不是本地旧快照。
            // 官方失败时退回本地已有内容，不阻塞迁移。
            try {
              const token = dsToken(ctx, userId, from.slice(3))
              const remote = await fetchRemoteConversation(token, row.id)
              payload = mergePayloads(payload, remote)
              await ensureArchived(ctx, userId, from.slice(3), token, payload)
              jobEvent(ctx, jobId, 'info', 'transfer.refresh', `已重新拉取最新内容：${row.title || row.id}`)
            } catch (error) {
              jobEvent(ctx, jobId, 'warn', 'transfer_refresh_failed', `重新拉取失败，改用本地副本：${row.title || row.id}`, { error: String(error?.message ?? error) })
            }
          }
          if (decision === 'overwrite' && toKind !== 'ds') {
            const hit = findConflict(ctx, userId, to, payload)
            if (hit) ctx.store.setSessionSource(userId, hit.id, `${to}__trash_${randomUUID().slice(0, 4)}`, { origin: 'transfer' })
          }
          const newId = await copySession(ctx, userId, from, to, row, payload)
          result.created += 1
          result.sessionIdMap[row.id] = newId
        }
      } catch (error) {
        result.failed += 1
        if (result.errors.length < 20) result.errors.push(`${row.title || row.id}: ${error?.message ?? String(error)}`)
      }
      setProgress(ctx, jobId, { total: rows.length, done: index + 1, unit: 'session', percent: Math.round(((index + 1) / rows.length) * 100) })
    }
  }
  finishJob(ctx, jobId, 'done', result)
}

/* ------------------------------------------------------------ 导入 / 导出 / 拉取 / 压缩 */

const runImport = async (ctx, userId, jobId, spec) => {
  const job = ctx.store.getClientJob(jobId)
  const uploadPath = path.join(config.dataDir, 'tmp', `import-${jobId}.zip`)
  if (!existsSync(uploadPath)) throw new Error('没有收到导入文件')
  const archive = openZipBuffer(readFileSync(uploadPath))
  // 先快照现有 DS 源的会话 id，导入后可精确打标（id 优先于标题）
  const dsIdToSource = new Map()
  for (const account of dsAccounts(ctx, userId)) {
    const rows = ctx.store.listSessionsBySource(userId, { source: `ds:${account.id}`, limit: 50000, offset: 0 }).rows
    for (const row of rows) dsIdToSource.set(row.id, `ds:${account.id}`)
  }
  saveJob(ctx, jobId, { status: 'running' })
  const progress = { total: 0, done: 0, unit: 'session', phase: 'transferring' }
  setProgress(ctx, jobId, progress)
  const imported = await importArchive(archive, {
    store: ctx.store,
    files: ctx.files,
    userId,
    includeImages: true,
    overwrite: false,
    onProgress: (p) => setProgress(ctx, jobId, { total: p.total || 0, done: p.done || 0, unit: 'session', phase: 'transferring' }),
  })
  // 导入一律归「本地 / API」：导入包是本机的历史归档，
  // 不能因为标题和某个 DS 会话相同就被打上 ds 源（那会让它在 199皓 里串台）。
  for (const item of imported.sessions || []) {
    const id = String(item?.id || '')
    if (!id) continue
    ctx.store.setSessionSource(userId, id, 'local', { origin: 'import' })
  }
  const result = { imported: imported.imported, skipped: imported.skipped, failed: imported.failed, images: imported.images, matchedDs: 0 }
  finishJob(ctx, jobId, 'done', result)
}

const runExport = async (ctx, userId, jobId, spec) => {
  // 按需求：导出只针对本地历史
  const source = 'local'
  const { rows } = ctx.store.listSessionsBySource(userId, { source, limit: 50000, offset: 0 })
  const filter = Array.isArray(spec.scope?.sessionIds) && spec.scope.sessionIds.length ? new Set(spec.scope.sessionIds.map(String)) : null
  const list = filter ? rows.filter((row) => filter.has(row.id)) : rows
  const dir = path.join(config.dataDir, 'tmp')
  mkdirSync(dir, { recursive: true })
  const outPath = path.join(dir, `export-${jobId}.zip`)
  const stream = createWriteStream(outPath)
  const zip = new ZipWriter(stream)
  setProgress(ctx, jobId, { total: list.length, done: 0, unit: 'session', phase: 'finalizing' })
  const indexRows = []
  let sessions = 0
  let files = 0
  await zip.addBuffer('manifest.json', JSON.stringify({ export_format_version: 3 }))
  for (let index = 0; index < list.length; index += 1) {
    const row = list[index]
    const payload = payloadOf(ctx, userId, row.id)
    if (payload) {
      if (!payload.id) payload.id = row.id
      if (!payload.title) payload.title = row.title
      const ids = new Set()
      for (const message of payload.messages ?? []) for (const file of message.files ?? []) if (String(file?.id || '').startsWith('file_')) ids.add(file.id)
      const metaById = ids.size ? new Map(ctx.store.appFilesByIds(userId, [...ids]).map((m) => [m.id, m])) : new Map()
      const built = buildDeepSeekSession(payload, metaById)
      await zip.addBuffer(`chat_sessions/${String(payload.id).replace(/[^\w.-]/g, '_')}.json`, JSON.stringify(built.session))
      for (const asset of built.assets) {
        const meta = metaById.get(asset.meta?.id) || asset.meta
        const blob = meta?.storage_key ? ctx.files.blobPath(meta.storage_key) : ''
        if (blob && existsSync(blob)) {
          await zip.addStream(asset.path, createReadStream(blob), { mtime: new Date(Number(meta.created_at) || Date.now()) })
          files += 1
        }
      }
      indexRows.push({ id: payload.id, title: built.session.title, pinned: built.session.pinned, message_count: built.session.messages.length, inserted_at: built.session.inserted_at, updated_at: built.session.updated_at })
      sessions += 1
    }
    setProgress(ctx, jobId, { total: list.length, done: index + 1, unit: 'session', phase: 'finalizing' })
  }
  await zip.addBuffer('chat_session_index.json', JSON.stringify(indexRows))
  await zip.end()
  stream.end()
  finishJob(ctx, jobId, 'done', { sessions, files, bytes: statSync(outPath).size, downloadUrl: `/api/v1/client/jobs/${jobId}/download` })
}

const runPull = async (ctx, userId, jobId, spec) => {
  const source = String(spec.source || '')
  if (sourceKind(source) !== 'ds') throw new Error('pull 只支持 DS 账号源')
  const accountId = source.slice(3)
  saveJob(ctx, jobId, { status: 'running' })
  setProgress(ctx, jobId, { total: 1, done: 0, unit: 'session', phase: 'downloading' })
  const count = await refreshDsList(ctx, userId, accountId, { pages: 200 })
  const scope = String(spec.scope || 'list')
  let missing = 0
  let archived = 0
  if (scope !== 'list') {
    const { rows } = ctx.store.listSessionsBySource(userId, { source, limit: 50000, offset: 0 })
    const targets = []
    for (const row of rows) {
      const payload = payloadOf(ctx, userId, row.id)
      const pending = (payload?.messages ?? []).some((m) => (m.files ?? []).some((f) => !(f.archived === true || String(f.id || '').startsWith('file_')) && String(f.remoteId || f.id || '').startsWith('file-')))
      if (pending) targets.push(row.id)
    }
    missing = targets.length
    setProgress(ctx, jobId, { total: Math.max(1, targets.length), done: 0, unit: 'session', phase: 'downloading' })
    const token = dsToken(ctx, userId, accountId)
    for (let index = 0; index < targets.length; index += 1) {
      try {
        const remote = await fetchRemoteConversation(token, targets[index])
        const payload = remote
        const before = countSessionFiles(payload).files
        await ensureArchived(ctx, userId, accountId, token, payload)
        upsertDsSession(ctx, userId, accountId, payload, 'pull')
        archived += before
      } catch (error) {
        jobEvent(ctx, jobId, 'warn', 'pull.session_failed', `补齐失败：${targets[index]}`, { error: String(error?.message ?? error) })
      }
      setProgress(ctx, jobId, { total: Math.max(1, targets.length), done: index + 1, unit: 'session', phase: 'downloading' })
    }
  }
  finishJob(ctx, jobId, 'done', { listed: count, pendingSessions: missing, archived })
}

const runCompress = async (ctx, userId, jobId, spec) => {
  saveJob(ctx, jobId, { status: 'running' })
  const view = startCompress(ctx, { mode: spec.preset || 'balanced', speed: spec.speed || 'normal', format: 'webp' })
  const compressId = view.id
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 800))
    const status = compressJob(compressId)
    if (!status) break
    setProgress(ctx, jobId, { total: status.total, done: status.done, unit: 'file', phase: 'transferring' })
    if (status.status !== 'running') {
      finishJob(ctx, jobId, status.status === 'error' ? 'error' : 'done', status, status.error || '')
      return
    }
  }
  finishJob(ctx, jobId, 'done', {})
}

const executeJob = async (ctx, userId, jobId) => {
  const row = ctx.store.getClientJob(jobId)
  if (!row) return
  const spec = (() => { try { return JSON.parse(row.payload || '{}') } catch { return {} } })()
  try {
    switch (row.kind) {
      case 'transfer': { const r = await runTransfer(ctx, userId, jobId, spec); if (r?.awaiting) return; break }
      case 'import': await runImport(ctx, userId, jobId, spec); break
      case 'export': await runExport(ctx, userId, jobId, spec); break
      case 'pull': await runPull(ctx, userId, jobId, spec); break
      case 'compress': await runCompress(ctx, userId, jobId, spec); break
      default: throw new Error('未知任务类型')
    }
  } catch (error) {
    const msg = error?.message ?? String(error)
    saveJob(ctx, jobId, { status: 'error', result: JSON.stringify({ error: msg }), finished_at: now() })
    jobEvent(ctx, jobId, 'error', error?.code || 'job_failed', msg)
    log.warn('client.job_failed', { job: jobId, message: msg })
  }
}

/* ------------------------------------------------------------ 存储分析 */

const dirSize = (dir) => {
  let bytes = 0
  let files = 0
  const walk = (current) => {
    let entries = []
    try { entries = readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else {
        try { bytes += statSync(full).size; files += 1 } catch { /* 忽略 */ }
      }
    }
  }
  walk(dir)
  return { bytes, files }
}

const storageView = (ctx) => {
  const dataDir = config.dataDir
  const categories = [
    { key: 'db', label: '数据库', paths: ['relay.db', 'relay.db-wal', 'relay.db-shm'] },
    { key: 'attachments', label: '附件原件', paths: ['files/blobs'] },
    { key: 'thumbs', label: '附件缩略图', paths: ['files/thumbs'] },
    { key: 'backups', label: '备份副本', paths: ['backups'] },
    { key: 'logs', label: '运行日志', paths: ['logs', 'server.out.log', 'server.err.log', 'start-hidden.log'] },
    { key: 'tmp', label: '临时文件', paths: ['tmp'] },
  ]
  const breakdown = []
  const known = new Set()
  for (const cat of categories) {
    let bytes = 0
    let files = 0
    for (const rel of cat.paths) {
      const full = path.join(dataDir, rel)
      known.add(rel.split('/')[0])
      try {
        const stat = statSync(full)
        if (stat.isDirectory()) {
          const size = dirSize(full)
          bytes += size.bytes
          files += size.files
        } else {
          bytes += stat.size
          files += 1
        }
      } catch { /* 不存在 */ }
    }
    if (bytes) breakdown.push({ key: cat.key, label: cat.label, bytes, files })
  }
  // sessions 行数据体量按 DB 中 payload 字节估算
  const chat = ctx.store.chatStorageStats ? ctx.store.chatStorageStats(null) : null
  if (chat) breakdown.push({ key: 'sessions', label: '聊天正文', bytes: Number(chat.payloadBytes) || 0, files: Number(chat.sessions) || 0 })
  const unknown = []
  let entries = []
  try { entries = readdirSync(dataDir, { withFileTypes: true }) } catch { entries = [] }
  let total = breakdown.reduce((sum, item) => sum + item.bytes, 0)
  for (const entry of entries) {
    if (known.has(entry.name)) continue
    const full = path.join(dataDir, entry.name)
    try {
      const stat = statSync(full)
      const size = stat.isDirectory() ? dirSize(full) : { bytes: stat.size, files: 1 }
      if (size.bytes > 0) {
        unknown.push({ path: entry.name, bytes: size.bytes, files: size.files, hint: '未归类的文件/目录' })
        total += size.bytes
      }
    } catch { /* 忽略 */ }
  }
  return {
    total,
    breakdown,
    unknown,
    reclaimable: {
      bytes: breakdown.filter((b) => b.key === 'tmp' || b.key === 'logs').reduce((sum, b) => sum + b.bytes, 0),
      items: breakdown.filter((b) => b.key === 'tmp' || b.key === 'logs').map((b) => b.label),
    },
    scannedAt: now(),
  }
}

/* ------------------------------------------------------------ 聊天 */

const sseOpen = (res, req) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  res.write(': connected\n\n')
}

const sseSend = (res, event, data) => {
  res.write(`event: ${event}\ndata: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`)
}

const readMultipart = async (req, limit = config.files.maxBytes) => {
  const type = String(req.headers['content-type'] || '')
  const match = /boundary=([^;]+)/i.exec(type)
  if (!match) return null
  const boundary = `--${match[1]}`
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('文件超过上限'), { status: 413, code: 'payload_too_large' })
    chunks.push(chunk)
  }
  const body = Buffer.concat(chunks)
  const parts = body.toString('latin1').split(boundary)
  for (const part of parts) {
    if (!part.includes('name="file"')) continue
    const idx = part.indexOf('\r\n\r\n')
    if (idx < 0) continue
    let data = Buffer.from(part.slice(idx + 4).replace(/\r\n$/, ''), 'latin1')
    // 文件名
    const nameMatch = /filename="([^"]*)"/i.exec(part)
    const mimeMatch = /content-type:\s*([^\r\n]+)/i.exec(part)
    const starMatch = /filename\*=UTF-8''([^;\r\n]+)/i.exec(part)
    const rawName = starMatch ? decodeURIComponent(starMatch[1]) : (nameMatch ? nameMatch[1] : 'file')
    const decodeFileName = (raw) => {
      if (!raw) return 'file'
      // multipart 头里是 UTF-8 原始字节：先按 latin1 取出，再按 UTF-8 还原
      try {
        const utf8 = Buffer.from(raw, 'latin1').toString('utf8')
        if (utf8 && !utf8.includes('\uFFFD')) return utf8
      } catch { /* 继续尝试 */ }
      try { return decodeURIComponent(raw) } catch { return raw }
    }
    return {
      data,
      name: decodeFileName(rawName),
      mime: mimeMatch ? mimeMatch[1].trim() : 'application/octet-stream',
    }
  }
  return null
}

/** 取官方会话最后一条消息的 message_id（续聊挂载点） */
const lastOfficialMessageId = async (token, sessionId) => {
  try {
    const res = await fetch(`${config.dsweb.base}/api/v0/chat/history_messages?chat_session_id=${encodeURIComponent(sessionId)}&cache_version=0`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'Mozilla/5.0 Chrome/131' },
      signal: AbortSignal.timeout(10000),
    })
    const json = await res.json().catch(() => null)
    const messages = json?.data?.biz_data?.chat_messages || []
    const last = messages[messages.length - 1]
    return last?.message_id ?? null
  } catch {
    return null
  }
}

const searchesFromPayload = (payload) => {
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  const assistant = [...messages].reverse().find((message) => message?.role === 'assistant')
  const blocks = Array.isArray(assistant?.blocks) ? assistant.blocks : []
  return blocks
    .filter((block) => block?.type === 'search' || block?.type === 'image_search')
    .filter((block) => Array.isArray(block.results) && block.results.length)
    .map((block) => ({
      type: block.type,
      query: String(block.query ?? ''),
      results: block.results.slice(0, 20).map((item) => ({
        title: String(item?.title ?? '').slice(0, 160),
        url: String(item?.url ?? '').slice(0, 600),
        snippet: String(item?.snippet ?? '').slice(0, 240),
      })),
    }))
}

const chatDs = async (req, res, ctx, userId, body, source) => {
  const accountId = source.slice(3)
  const token = dsToken(ctx, userId, accountId)
  if (!token) return failClient(req, res, 409, 'source_unavailable', 'DS 账号令牌已失效，请重新登录')
  const messages = Array.isArray(body.messages) ? body.messages : []
  const userMessage = messages.filter((m) => m?.role === 'user').pop() || messages[messages.length - 1]
  const prompt = buildPrompt([{ role: 'user', content: userMessage?.content ?? '' }])
  const attachments = []
  for (const attId of userMessage?.attachments ?? []) {
    try {
      const meta = ctx.store.getAppFile(userId, String(attId))
      if (!meta) continue
      const bytes = readFileSync(ctx.files.blobPath(meta.storage_key))
      if (bytes.length) attachments.push(await uploadDsFile(token, bytes, meta.mime || 'application/octet-stream', meta.name || 'file'))
    } catch (error) {
      log.warn('client.chat_attach_failed', { message: String(error?.message ?? error) })
    }
  }
  let sessionId = String(body.sessionId || '')
  const startedAt = Date.now()
  // 联网搜索：客户端可能用 search / webSearch / web_search / search_enabled / tools 任一字段开启
  const searchFlag = (value) => value === true || value === 'true' ||
    (value && typeof value === 'object' && value.enabled !== false)
  const search = Boolean(
    searchFlag(body.search) ||
    searchFlag(body.webSearch) ||
    searchFlag(body.web_search) ||
    searchFlag(body.search_enabled) ||
    body.web_search_options ||
    (Array.isArray(body.tools) && body.tools.some((tool) => /search/i.test(String(tool?.type ?? tool?.name ?? ''))))
  )
  const thinking = body.thinking === true || body.thinking?.type === 'enabled'
  try {
    let parentMessageId = null
    if (sessionId) {
      if (body.parentMessageId) {
        // 分支切换后继续：把客户端选中的消息映射回官方 message_id
        const currentPayload = payloadOf(ctx, userId, sessionId)
        const picked = (currentPayload?.messages ?? []).find((message) => String(message?.id || '') === String(body.parentMessageId))
        parentMessageId = picked?.officialId || String(body.parentMessageId)
      } else {
        parentMessageId = await lastOfficialMessageId(token, sessionId)
      }
    } else sessionId = await createDsSession(token)
    if (!body.stream) {
      const result = await streamDsCompletion(token, sessionId, prompt, attachments, { thinking, search, parentMessageId }, { onDelta: () => {}, createdAt: now() })
      let searches = result.searches || []
      // 流式片段偶尔不会带搜索 results；从官方详情补一次（官方落库可能稍慢）
      if (search && !searches.length) {
        for (let attempt = 0; attempt < 3 && !searches.length; attempt += 1) {
          if (attempt) await new Promise((resolve) => setTimeout(resolve, 500))
          try {
            const remote = await fetchRemoteConversation(token, sessionId)
            searches = searchesFromPayload(remote)
          } catch { /* 继续重试 */ }
        }
      }
      recordDsChatCall(ctx, userId, { accountId, status: 200, startedAt, streamed: false, usage: result.usage })
      if (search) log.info('client.ds_search', { sessionId, streamed: false, count: searches.length })
      if (body.copyMode !== 'off') void mirrorDsSession(ctx, userId, accountId, token, sessionId)
      return ok(req, res, {
        sessionId,
        messageId: '',
        content: result.text,
        thinking: result.thinking,
        searches,
        title: '',
        contextPolicy: 'none',
      })
    }
    sseOpen(res, req)
    sseSend(res, 'meta', { sessionId, source, model: 'ds-chat', search, thinking, createdAt: now() })
    const result = await streamDsCompletion(token, sessionId, prompt, attachments, { thinking, search, parentMessageId }, {
      onDelta: (type, text) => sseSend(res, type === 'thinking' ? 'thinking' : 'delta', { text }),
      // 联网搜索块单独下发，支持 search/image_search/tool_open 三种
      onSearch: (block) => sseSend(res, 'search', block),
      createdAt: now(),
    })
    let searches = result.searches || []
    if (search && !searches.length) {
      for (let attempt = 0; attempt < 3 && !searches.length; attempt += 1) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 500))
        try {
          const remote = await fetchRemoteConversation(token, sessionId)
          searches = searchesFromPayload(remote)
        } catch { /* 继续重试 */ }
      }
      for (const block of searches) sseSend(res, 'search', block)
    }
    recordDsChatCall(ctx, userId, { accountId, status: 200, startedAt, streamed: true, usage: result.usage })
    if (search) log.info('client.ds_search', { sessionId, streamed: true, count: searches.length })
    sseSend(res, 'done', {
      sessionId,
      messageId: '',
      title: '',
      contextPolicy: 'none',
      search,
      searches,
      usage: result.usage || null,
    })
    res.end()
    if (body.copyMode !== 'off') void mirrorDsSession(ctx, userId, accountId, token, sessionId)
    return true
  } catch (error) {
    const message = error?.message ?? String(error)
    if (!res.headersSent) return failClient(req, res, 502, 'ds_chat_failed', message, { retryable: true })
    sseSend(res, 'error', { code: 'ds_chat_failed', message, retryable: true, retryAfterMs: 3000 })
    res.end()
    return true
  }
}

const mirrorDsSession = async (ctx, userId, accountId, token, sessionId) => {
  try {
    // 官方落库比流结束稍慢：拿不到最后一条助手消息时重试几次
    let payload = null
    let ready = false
    for (let attempt = 0; attempt < 10; attempt += 1) {
      payload = await fetchRemoteConversation(token, sessionId)
      const last = (payload.messages ?? [])[payload.messages.length - 1]
      if (last && String(last.role || '') !== 'user' && hasAnswerText(last)) {
        ready = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 700))
    }
    // 官方还在落库时先不镜像空壳，避免 WebUI/离线副本出现空白回答
    if (!payload || !ready) return
    // DS 账号只做官方的镜像索引：正文与版本都直接采用官方快照，不混入旧归档
    upsertDsSession(ctx, userId, accountId, payload, 'pull')
  } catch { /* 抄写失败不影响聊天 */ }
}
const contentToText = (content) => {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('')
}

const payloadMessages = (payload) => {
  const list = []
  for (const message of payload?.messages ?? []) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue
    const text = message.role === 'assistant'
      ? (Array.isArray(message.blocks) ? message.blocks.filter((b) => b?.type === 'text').map((b) => b.text ?? '').join('') : contentToText(message.content))
      : contentToText(message.content)
    list.push({ role: message.role, text, files: Array.isArray(message.files) ? message.files : [] })
  }
  return list
}

/** 客户端 relay 对话的抄写：只在 sessionId 合法时做，失败不影响回复 */
const transcribeRelayChat = (ctx, userId, body, { reply, thinking, startedAt, history, searches = [] }) => {
  try {
    if (String(body.copyMode || '') === 'off') return
    const sessionId = String(body.sessionId || '')
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(sessionId)) return
    const messages = [...history]
    for (const message of Array.isArray(body.messages) ? body.messages : []) {
      const role = message?.role === 'assistant' ? 'assistant' : message?.role === 'user' ? 'user' : ''
      if (!role) continue
      const text = contentToText(message.content)
      const files = (Array.isArray(message.attachments) ? message.attachments : [])
        .filter((id) => typeof id === 'string' && id)
        .map((id) => ({ id, kind: 'file', name: '附件', mime: '', size: 0 }))
      if (!text.trim() && !files.length) continue
      messages.push({ role, text, files })
    }
    if (!messages.length) return
    transcribe(ctx.store, {
      userId,
      sessionId,
      messages,
      reply,
      thinking,
      searches,
      title: String(body.title || ''),
      startedAt,
      origin: '',
    })
  } catch (error) {
    log.warn('client.chat_transcribe_failed', { message: String(error?.message ?? error) })
  }
}

const recordRelayCall = (ctx, userId, { row, dsh, modelName, status, startedAt, streamed, usage, tapText }) => {  try {
    const tokens = usage
      ? {
        input: Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0,
        output: Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0,
      }
      : (tapText ? extractTokens(tapText) : null)
    const canonical = canonicalModel(modelName) || modelName || 'chat'
    ctx.store.recordCall(userId, {
      method: 'POST',
      path: '/v1/chat/completions',
      profile: row.name || dsh?.row?.name || 'API 上游',
      status,
      ms: Date.now() - startedAt,
      stream: streamed,
      dshId: dsh?.row?.id ?? '',
      bytes: 0,
      service: canonical,
      model: canonical,
      tokensIn: tokens?.input ?? 0,
      tokensOut: tokens?.output ?? 0,
      units: 0,
      unitKind: 'token',
    })
    if (dsh?.row?.id) {
      ctx.store.touchDsh(userId, dsh.row.id)
      refreshAfterCall(ctx.store, userId, dsh.row.id)
    } else if (row.id) {
      refreshAfterUpstreamCall(ctx.store, row.id)
    }
  } catch (error) {
    log.warn('client.chat_record_failed', { message: String(error?.message ?? error) })
  }
}

/** DS 账号对话也进调用日志，否则用量图表里看不到这部分 */
const recordDsChatCall = (ctx, userId, { accountId, status, startedAt, streamed, usage }) => {
  try {
    ctx.store.recordCall(userId, {
      method: 'POST',
      path: '/v1/chat/completions',
      profile: 'DS 网页账号',
      status,
      ms: Date.now() - startedAt,
      stream: streamed,
      dshId: '',
      bytes: 0,
      service: MODEL_CHAT,
      model: MODEL_CHAT,
      tokensIn: Number(usage?.prompt_tokens ?? usage?.input_tokens ?? 0) || 0,
      tokensOut: Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0) || 0,
      units: 1,
      unitKind: '',
    })
  } catch (error) {
    log.warn('client.chat_record_failed', { message: String(error?.message ?? error) })
  }
}

const chatRelay = async (req, res, ctx, userId, body, options = {}) => {
  const rawModel = String(body.model || '').trim()
  const canonical = isDefaultModel(rawModel) ? '' : canonicalModel(rawModel)
  // 客户端历史里常见的 deepseek-chat 在 API 源按「默认」处理，真正发给上游时再映射成官方模型名
  const wanted = canonical === MODEL_CHAT ? '' : canonical
  const routed = clientChatCandidates(ctx.store, { user: { id: userId } }, wanted)
  if (routed.strictMiss) {
    return failClient(req, res, 400, 'model_not_found', `没有积木配置模型「${routed.strictMiss}」，请到「已配置的上游」添加或切换`)
  }
  const candidates = routed.candidates
  if (!candidates.length) {
    return failClient(req, res, 409, 'source_unavailable', 'API 账号还没有可用的 API / DSH 上游，请到「上游接口」添加或登录 DSH 账号')
  }

  const history = []
  if (!options.contextMessages && body.sessionId) history.push(...payloadMessages(payloadOf(ctx, userId, String(body.sessionId))))
  const messages = options.contextMessages
    ? options.contextMessages.map((message) => ({ role: message.role, content: contentToText(message.content) }))
    : history.map((m) => ({ role: m.role, content: m.text }))
  if (!options.contextMessages) {
    for (const message of Array.isArray(body.messages) ? body.messages : []) {
      messages.push({ role: message?.role === 'assistant' ? 'assistant' : 'user', content: contentToText(message?.content) })
    }
  }

  const streamed = Boolean(body.stream)
  const startedAt = Date.now()
  const failures = []

  for (const candidate of candidates) {
    const row = candidate.row
    const dsh = candidate.dsh
    const key = dsh ? '' : (ctx.store.decryptUpstreamKey(row) || config.upstreamKey || '')
    if (!dsh && !key) {
      failures.push(`${row.name || '上游'}：没有配置 API Key`)
      continue
    }

    let modelName = candidate.model || (Array.isArray(row.models) && row.models[0]) || MODEL_FLASH
    if (String(row.kind) === 'thirdparty') {
      modelName = !isDefaultModel(rawModel) && canonical !== MODEL_CHAT ? rawModel : modelName
    } else {
      modelName = upstreamModelName(modelName, row.kind) || modelName
    }

    const target = `${String(row.base_url || config.upstream).replace(/\/+$/, '')}/chat/completions`
    const headers = { 'content-type': 'application/json', accept: streamed ? 'text/event-stream' : 'application/json' }
    if (dsh) headers['x-dsh-auth-token'] = dsh.token
    else {
      headers.authorization = `Bearer ${key}`
      headers['x-api-key'] = key
    }
    const payload = { model: modelName, messages, stream: streamed }
    // 官方/DSH 上游要求显式开启用量回传，否则流式响应里拿不到 token
    if (streamed && (dsh || String(row.kind || '') === 'deepseek')) {
      payload.stream_options = { include_usage: true }
    }
    // API 源的联网搜索/思考开关：和本地 API 请求使用同一组 DeepSeek 工具定义；
    // 第三方网关不保证支持这些内置工具，不强行注入。
    if (dsh || String(row.kind || '') === 'deepseek') {
      const searchOn = Boolean(
        body.search === true || body.webSearch === true || body.web_search === true ||
        body.search_enabled === true ||
        (Array.isArray(body.tools) && body.tools.some((tool) => /search/i.test(String(tool?.type ?? tool?.name ?? ''))))
      )
      const thinkingOn = body.thinking === true || body.thinking?.type === 'enabled'
      payload.thinking = { type: thinkingOn ? 'enabled' : 'disabled' }
      const tools = [{ type: 'deepseek_read_url', name: 'deepseek_read_url' }]
      if (searchOn) tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
      payload.tools = tools
    }

    let upstream
    try {
      upstream = await fetch(target, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(300000),
      })
    } catch (error) {
      const reason = error?.cause?.message || error?.message || '网络异常'
      failures.push(`${row.name || '上游'}：${reason}`)
      log.warn('client.chat_upstream_network', { upstream: row.id || dsh?.row?.id, message: reason })
      continue
    }

    if (!upstream.ok) {
      const text = await upstream.text().catch(() => '')
      failures.push(`${row.name || '上游'}：HTTP ${upstream.status} ${text.slice(0, 120)}`.trim())
      continue
    }

    if (!streamed) {
      const result = await upstream.json().catch(() => null)
      const message = result?.choices?.[0]?.message ?? {}
      const content = String(message.content ?? '')
      const thinking = String(message.reasoning_content ?? '')
      let extra = {}
      if (typeof options.onComplete === 'function') {
        try {
          extra = (await options.onComplete({ content, thinking, usage: result?.usage ?? null })) || {}
        } catch (error) {
          log.warn('client.chat_on_complete_failed', { message: String(error?.message ?? error) })
        }
      }
      recordRelayCall(ctx, userId, { row, dsh, modelName, status: 200, startedAt, streamed: false, usage: result?.usage ?? null })
      if (!options.onComplete) transcribeRelayChat(ctx, userId, body, { reply: content, thinking, startedAt, history })
      return ok(req, res, {
        sessionId: body.sessionId || '',
        messageId: '',
        content,
        thinking,
        title: '',
        contextPolicy: 'session',
        usage: result?.usage ?? null,
        ...extra,
      })
    }

    // 流式：上游已成功，才向客户端打开 SSE；此前任何失败都可以继续换下一个上游
    sseOpen(res, req)
    sseSend(res, 'meta', { sessionId: body.sessionId || '', source: 'relay', model: modelName, createdAt: now() })
    const reader = upstream.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let tail = ''
    let content = ''
    let thinking = ''
    let usage = null
    let streamError = ''
    const toolQueries = new Map()
    const toolKinds = new Map()
    const toolSearchSeen = new Set()
    const searches = []
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = decoder.decode(value, { stream: true })
        tail = (tail + chunk).slice(-64 * 1024)
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, '')
          buffer = buffer.slice(index + 1)
          if (!line.startsWith('data:')) continue
          const raw = line.slice(5).trim()
          if (!raw || raw === '[DONE]') continue
          try {
            const parsed = JSON.parse(raw)
            if (parsed?.usage) usage = parsed.usage
            const delta = parsed?.choices?.[0]?.delta
            if (typeof delta?.content === 'string' && delta.content) {
              content += delta.content
              sseSend(res, 'delta', { text: delta.content })
            }
            if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) {
              thinking += delta.reasoning_content
              sseSend(res, 'thinking', { text: delta.reasoning_content })
            }
            // 上游内置联网搜索：call_started 记查询，call_completed 带 sources 时下发统一 search 事件
            const toolEvent = parsed?.choices?.[0]?.server_tool_event
            const call = toolEvent?.call ?? {}
            if (toolEvent?.type === 'call_started') {
              if (call.id) {
                toolQueries.set(call.id, Array.isArray(call.action?.queries) ? call.action.queries : [])
                toolKinds.set(call.id, String(call.type || call.kind || ''))
              }
            } else if (toolEvent?.type === 'call_completed') {
              const toolName = String(toolKinds.get(call.id) || call.type || call.kind || '')
              const results = (!toolName || /search/i.test(toolName)) && Array.isArray(call.sources)
                ? call.sources
                  .filter((item) => item && typeof item.url === 'string' && item.url)
                  .map((item) => ({
                    title: String(item.title ?? '').slice(0, 160),
                    url: item.url.slice(0, 600),
                    snippet: String(item.snippet ?? '').slice(0, 240),
                    site_name: String(item.site_name ?? ''),
                    site_icon: String(item.site_icon ?? ''),
                    published_at: String(item.published_at ?? ''),
                  }))
                : []
              if (results.length) {
                const key = String(call.id || '') || `url:${results[0].url}`
                if (!toolSearchSeen.has(key)) {
                  toolSearchSeen.add(key)
                  const queries = toolQueries.get(call.id) ?? []
                  const block = { type: /image/i.test(toolName) ? 'image_search' : 'search', id: key, queries, results }
                  searches.push(block)
                  sseSend(res, 'search', block)
                }
              }
            }
          } catch { /* 忽略非 JSON 帧 */ }
        }
      }
    } catch (error) {
      streamError = error?.message || '上游流中断'
    }

    if (streamError) {
      recordRelayCall(ctx, userId, { row, dsh, modelName, status: 502, startedAt, streamed: true, usage, tapText: tail })
      try {
        sseSend(res, 'error', { code: 'relay_stream_failed', message: `上游流中断：${streamError}`, retryable: true })
        res.end()
      } catch { /* 客户端可能已断开 */ }
      return true
    }

    let extra = {}
    if (typeof options.onComplete === 'function') {
      try {
        extra = (await options.onComplete({ content, thinking, usage, searches })) || {}
      } catch (error) {
        log.warn('client.chat_on_complete_failed', { message: String(error?.message ?? error) })
      }
    }
    sseSend(res, 'done', {
      sessionId: body.sessionId || '',
      messageId: '',
      title: '',
      contextPolicy: 'session',
      usage: usage || null,
      searches,
      ...extra,
    })
    res.end()
    recordRelayCall(ctx, userId, { row, dsh, modelName, status: 200, startedAt, streamed: true, usage, tapText: tail })
    if (!options.onComplete) transcribeRelayChat(ctx, userId, body, { reply: content, thinking, startedAt, history, searches })
    return true
  }

  const message = failures.length
    ? `所有 API / DSH 上游都不可用：${failures.slice(0, 3).join('；')}`
    : '没有可用的上游'
  log.warn('client.chat_all_failed', { user: userId, failures: failures.slice(0, 5) })
  return failClient(req, res, 502, 'relay_chat_failed', message, { retryable: true })
}

/* ------------------------------------------------------------ 路由入口 */

const needAccount = (ctx, userId, source) => {
  if (sourceKind(source) !== 'ds') return null
  return ctx.store.getDsWebAccount(userId, String(source).slice(3))
}

/* ------------------------------------------------------------ 客户端推送会话 */

const PUSH_MAX_SESSIONS = 40
const PUSH_MAX_MESSAGES = 2000
const PUSH_MAX_TEXT = 200_000
const PUSH_LINK_SOURCE = 'client-push'
const PUSH_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

const clampTimestamp = (value, fallback = now()) => {
  const at = Number(value)
  if (!Number.isFinite(at) || at <= 0) return fallback
  return Math.min(at, now() + 5 * 60_000)
}

/** 客户端消息 → 服务端 payload；附件只接受本用户已上传的 file_ id */
/** 客户端推送消息里的 assistant 块白名单；搜索/思考/正文都保留 */
const pushBlocks = (input) => {
  const blocks = []
  for (const block of Array.isArray(input) ? input.slice(0, 200) : []) {
    if (!block || typeof block !== 'object') continue
    const type = String(block.type || '')
    if (type === 'text' || type === 'thinking') {
      blocks.push({ type, text: String(block.text ?? block.thinking ?? '').slice(0, PUSH_MAX_TEXT) })
    } else if (type === 'search' || type === 'image_search') {
      blocks.push({
        type,
        query: String(block.query ?? '').slice(0, 300),
        results: (Array.isArray(block.results) ? block.results.slice(0, 20) : []).map((item) => ({
          title: String(item?.title ?? '').slice(0, 160),
          url: String(item?.url ?? '').slice(0, 600),
          snippet: String(item?.snippet ?? '').slice(0, 240),
        })),
      })
    } else if (type === 'tool_open') {
      blocks.push({ type, name: String(block.name ?? '').slice(0, 60) })
    } else if (type === 'note') {
      blocks.push({ type, text: String(block.text ?? '').slice(0, PUSH_MAX_TEXT), style: String(block.style ?? 'INFO').slice(0, 20) })
    }
  }
  return blocks
}

const pushMessage = (ctx, userId, raw, warnings) => {
  if (!raw || typeof raw !== 'object') return null
  const role = raw.role === 'assistant' ? 'assistant' : raw.role === 'user' ? 'user' : ''
  if (!role) return null
  const content = String(raw.content ?? '').slice(0, PUSH_MAX_TEXT)
  const thinking = String(raw.thinking ?? '').slice(0, PUSH_MAX_TEXT)
  const blocks = pushBlocks(raw.blocks)
  const rawFiles = Array.isArray(raw.files) ? raw.files : []
  const attachmentIds = Array.isArray(raw.attachments) ? raw.attachments : []
  const files = []
  for (const file of rawFiles.slice(0, 100)) {
    const id = String(file?.id ?? '')
    if (!id.startsWith('file_')) {
      if (id) warnings.missingFiles += 1
      continue
    }
    const meta = ctx.store.getAppFile(userId, id)
    if (!meta || Number(meta.deleted) !== 0) {
      warnings.missingFiles += 1
      continue
    }
    files.push({
      id: meta.id,
      kind: meta.is_image ? 'image' : 'file',
      name: meta.name || String(file?.name ?? '附件').slice(0, 160),
      mime: meta.mime || '',
      size: Number(meta.size) || 0,
      archived: true,
    })
  }
  for (const idRaw of attachmentIds.slice(0, 100)) {
    const id = String(idRaw || '')
    if (!id.startsWith('file_') || files.some((file) => file.id === id)) continue
    const meta = ctx.store.getAppFile(userId, id)
    if (!meta || Number(meta.deleted) !== 0) {
      warnings.missingFiles += 1
      continue
    }
    files.push({
      id: meta.id,
      kind: meta.is_image ? 'image' : 'file',
      name: meta.name || '附件',
      mime: meta.mime || '',
      size: Number(meta.size) || 0,
      archived: true,
    })
  }
  const message = {
    role,
    content,
    createdAt: clampTimestamp(raw.createdAt),
  }
  if (PUSH_ID_RE.test(String(raw.id || ''))) message.id = String(raw.id)
  if (thinking) message.thinking = thinking
  if (blocks.length) message.blocks = blocks
  if (files.length) message.files = files
  if (role === 'assistant' && Array.isArray(raw.versions) && raw.versions.length) {
    const versions = []
    for (const item of raw.versions.slice(0, 50)) {
      if (!item || typeof item !== 'object') continue
      const versionId = String(item.id || '').slice(0, 80) || `v_${versions.length + 1}`
      const versionBlocks = pushBlocks(item.blocks)
      const versionContent = String(item.content ?? '').slice(0, PUSH_MAX_TEXT) ||
        versionBlocks.filter((block) => block.type === 'text').map((block) => block.text || '').join('')
      versions.push({
        id: versionId,
        content: versionContent,
        blocks: versionBlocks.length ? versionBlocks : (versionContent ? [{ type: 'text', text: versionContent }] : []),
        thinking: String(item.thinking ?? '').slice(0, PUSH_MAX_TEXT),
        createdAt: clampTimestamp(item.createdAt, message.createdAt),
      })
    }
    if (versions.length) {
      message.versions = versions
      message.activeVersionId = versions.some((version) => version.id === String(raw.activeVersionId || ''))
        ? String(raw.activeVersionId)
        : versions[versions.length - 1].id
    }
  }
  return message
}

const pushSessionPayload = (ctx, userId, raw) => {
  if (!raw || typeof raw !== 'object') return null
  const warnings = { missingFiles: 0 }
  const messages = []
  for (const item of Array.isArray(raw.messages) ? raw.messages.slice(0, PUSH_MAX_MESSAGES) : []) {
    const message = pushMessage(ctx, userId, item, warnings)
    if (message) messages.push(message)
  }
  if (!messages.length) return null
  const firstUser = messages.find((message) => message.role === 'user')
  const title = String(raw.title || firstUser?.content || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 255)
  return {
    payload: {
      title: title || '未命名会话',
      pinned: Boolean(raw.pinned),
      createdAt: clampTimestamp(raw.createdAt),
      updatedAt: clampTimestamp(raw.updatedAt),
      messages,
    },
    warnings,
  }
}

export const handleClientApi = async (req, res, url, ctx, auth) => {
  const prefix = '/api/v1/client'
  if (!url.pathname.startsWith(prefix)) return false
  const sub = url.pathname.slice(prefix.length) || '/'
  const userId = auth?.user?.id || ''

  try {
    // 头像图片：公开缓存接口，不带令牌（<img> 无法带自定义头）
    if (sub === '/avatar' && req.method === 'GET') {
      const users = ctx.store.listUsers()
      const owner = users.find((row) => row.is_admin) ?? users[0]
      const ownerId = owner?.id || ''
      const source = String(url.searchParams.get('source') || 'local')
      const got = await resolveAvatarImage(ctx, ownerId, source)
      const image = got?.data
        ? { data: got.data, mime: got.mime || 'image/png' }
        : { data: svgAvatar(got?.name || '?', source), mime: 'image/svg+xml' }
      res.writeHead(200, {
        'Content-Type': image.mime,
        'Content-Length': String(image.data.length),
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      })
      res.end(image.data)
      return true
    }

    if (sub === '/bootstrap' && req.method === 'GET') {
      const identity = await identityView(ctx, userId)
      const sources = sourcesView(ctx, userId)
      ok(req, res, {
        api: {
          version: API_VERSION,
          minClient: 3,
          features: { sources: true, multiDsAccounts: true, sourceTags: true, transfer: { download: true, upload: true, replay: true }, jobs: true, events: true, avatars: true, copyMode: true, streaming: true, dsChatModel: true },
          deprecations: [],
        },
        identity: absolutize(req, identity),
        sources: absolutize(req, sources.sources),
        defaults: { source: 'local', autoRefreshOnSwitch: true, copyMode: 'auto', transferPolicy: { onConflict: 'ask', includeAttachments: true } },
        limits: { sessionsPageMax: 200, messageMaxBytes: config.maxBody.json, attachmentMaxBytes: config.files.maxBytes, maxDsAccounts: 20 },
        transferMatrix: transferMatrix(),
        server: { name: config.name, version: config.version, time: now() },
      })
      return true
    }

    if (sub === '/sources' && req.method === 'GET') {
      return ok(req, res, absolutize(req, sourcesView(ctx, userId))), true
    }

    if (sub === '/identity' && req.method === 'GET') return ok(req, res, absolutize(req, await identityView(ctx, userId))), true
    if (sub === '/identity' && req.method === 'PUT') {
      const body = await readJson(req, config.maxBody.json).catch(() => ({}))
      const avatarSource = String(body.avatarSource || '')
      const patch = {}
      if (typeof body.displayName === 'string') patch.name = String(body.displayName).slice(0, 40)
      if (avatarSource) {
        if (['local', 'relay'].includes(avatarSource)) patch.source = 'local'
        else if (avatarSource.startsWith('dsh:')) patch.source = avatarSource
        else if (avatarSource.startsWith('ds:')) patch.source = `dsweb:${avatarSource.slice(3)}`
      }
      const next = writeIdentitySettings(ctx.store, patch)
      return ok(req, res, { ...(await identityView(ctx, userId)), settings: next }), true
    }

    if (sub === '/sessions' && req.method === 'GET') {
      const source = String(url.searchParams.get('source') || 'local')
      const refresh = String(url.searchParams.get('refresh') || 'auto')
      const q = String(url.searchParams.get('q') || '').trim()
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 60))
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
      const label = sourceLabelOf(ctx, userId, source)
      // DS 账号：列表 100% 来自官方（内存缓存 60 秒），不读本地会话表，
      // 所以「本地 / API」和「DS 账号」永远不会串台。
      if (sourceKind(source) === 'ds') {
        const account = needAccount(ctx, userId, source)
        if (!account) return failClient(req, res, 409, 'source_disabled', '该 DS 账号不可用'), true
        // 搜索走官方全文索引（正文/思考都会命中），不是只过滤标题；
        // 官方搜索失败时才退回快照标题过滤，保证列表仍可用。
        if (q) {
          let fulltext = null
          try {
            fulltext = await searchDsSessions(ctx, userId, source.slice(3), q)
          } catch (error) {
            log.warn('client.ds_search_failed', { accountId: source.slice(3), message: String(error?.message ?? error) })
          }
          if (fulltext) {
            const page = fulltext.items.slice(offset, offset + limit)
            const rows = page.map((item) => ({
              id: item.id,
              title: item.title,
              created_at: Number(item.createdAt) || 0,
              updated_at: Number(item.updatedAt) || 0,
              size: 0,
              pinned: Boolean(item.pinned),
              source,
              snippet: item.snippet || '',
              snippet_think: Boolean(item.snippetThink),
              match_count: Number(item.matchCount) || 0,
            }))
            ok(req, res, {
              source,
              sourceLabel: label,
              sourceKind: 'ds',
              refreshedAt: fulltext.at,
              stale: false,
              searchScope: 'official-fulltext',
              total: fulltext.items.length,
              sessions: rows.map((row) => sessionView({ ...row, __label: label }, source)),
              nextCursor: offset + rows.length < fulltext.items.length ? String(offset + rows.length) : null,
            })
            return true
          }
        }
        let live
        try {
          live = await dsLiveList(ctx, userId, source.slice(3), { force: refresh === 'force' })
        } catch (error) {
          const status = Number(error?.status) === 409 ? 409 : 502
          return failClient(req, res, status, 'source_unavailable', `会话列表读取失败：${error?.message ?? error}`, { retryable: true }), true
        }
        const needle = q.toLowerCase()
        const filtered = needle
          ? live.items.filter((item) => String(item.title || '').toLowerCase().includes(needle))
          : live.items
        const page = filtered.slice(offset, offset + limit)
        const rows = page.map((item) => ({
          id: item.id,
          title: item.title,
          created_at: Number(item.createdAt) || 0,
          updated_at: Number(item.updatedAt) || 0,
          size: 0,
          pinned: Boolean(item.pinned),
          source,
        }))
        ok(req, res, {
          source,
          sourceLabel: label,
          sourceKind: 'ds',
          refreshedAt: live.at,
          stale: live.stale,
          refreshing: Boolean(live.refreshing),
          partial: Boolean(live.partial),
          searchScope: q ? 'title-fallback' : 'official',
          total: filtered.length,
          sessions: rows.map((row) => sessionView({ ...row, __label: label }, source)),
          nextCursor: offset + rows.length < filtered.length ? String(offset + rows.length) : null,
        })
        return true
      }
      // 「中继 API」这个账号在客户端里就是「本地 / API」这一类：source=relay 时
      // 返回同一份 local + relay 列表，避免客户端按 relay 取到空列表。
      const listSource = source === 'relay' ? 'local' : source
      const { total, rows } = ctx.store.listSessionsBySource(userId, { source: listSource, q, limit, offset })
      ok(req, res, {
        source,
        sourceLabel: label,
        sourceKind: sourceKind(source),
        refreshedAt: 0,
        stale: false,
        searchScope: 'local',
        total,
        sessions: rows.map((row) => {
          // 本地组里 API（relay）对话单独打标，方便客户端在同一列表里区分
          const actual = String(row.source || source)
          const tag = actual === source ? label : sourceTagOf(ctx, userId, actual)
          return sessionView({ ...row, __label: tag }, source)
        }),
        nextCursor: offset + rows.length < total ? String(offset + rows.length) : null,
      })
      return true
    }

    // 客户端把本地聊天/本地 DS 会话推送到服务器源（目前支持 API 源与服务器本地）
    // 附件必须先用 /attachments 上传，这里只接受属于当前用户的 file_ id。
    if (sub === '/sessions/import' && req.method === 'POST') {
      const body = await readJson(req, Math.min(config.maxBody.sync, 32 * 1024 * 1024)).catch(() => null)
      if (!body || !Array.isArray(body.sessions) || !body.sessions.length) {
        return failClient(req, res, 400, 'invalid_request', 'sessions 不能为空'), true
      }
      const target = String(body.source || 'relay')
      if (target !== 'relay' && target !== 'local') {
        return failClient(req, res, 400, 'invalid_request', '只支持导入到 relay 或 local'), true
      }
      const policy = ['skip', 'overwrite', 'new'].includes(String(body.onConflict || ''))
        ? String(body.onConflict)
        : 'skip'
      const results = []
      let created = 0
      let updated = 0
      let skipped = 0
      let failed = 0
      for (const raw of body.sessions.slice(0, PUSH_MAX_SESSIONS)) {
        const clientId = String(raw?.id || raw?.sessionId || '').slice(0, 80)
        if (!clientId) { results.push({ clientId: '', id: '', status: 'failed', error: '缺少客户端会话 id' }); failed += 1; continue }
        try {
          const built = pushSessionPayload(ctx, userId, raw)
          if (!built) { results.push({ clientId, id: '', status: 'failed', error: '没有可导入的消息' }); failed += 1; continue }
          const linked = ctx.store.findSessionByLink(userId, PUSH_LINK_SOURCE, clientId)
          let serverId = ''
          let status = 'created'
          if (linked) {
            if (policy === 'overwrite') {
              serverId = linked.id
              status = 'updated'
              updated += 1
            } else {
              results.push({ clientId, id: linked.id, status: 'skipped', error: '', missingFiles: 0, note: 'already_imported' })
              skipped += 1
              continue
            }
          } else {
            const candidate = PUSH_ID_RE.test(clientId) ? clientId : `push_${randomUUID().replace(/-/g, '').slice(0, 16)}`
            const occupied = ctx.store.getSession(userId, candidate)
            if (occupied) {
              if (policy !== 'new') {
                results.push({ clientId, id: occupied.id, status: 'skipped', error: '', missingFiles: 0, note: 'id_conflict' })
                skipped += 1
                continue
              }
              serverId = `push_${randomUUID().replace(/-/g, '').slice(0, 16)}`
            } else {
              serverId = candidate
            }
            created += 1
          }
          const payload = {
            id: serverId,
            ...built.payload,
            messages: normalizeMessages(built.payload.messages),
          }
          ctx.store.upsertSessionFromServer(userId, serverId, payload, 'push')
          ctx.store.setSessionSource(userId, serverId, target, {
            origin: 'push',
            linkSource: PUSH_LINK_SOURCE,
            linkRemoteId: clientId,
          })
          results.push({
            clientId,
            id: serverId,
            status,
            error: '',
            missingFiles: built.warnings.missingFiles,
          })
        } catch (error) {
          failed += 1
          results.push({ clientId, id: '', status: 'failed', error: String(error?.message ?? error) })
        }
      }
      return ok(req, res, {
        source: target,
        onConflict: policy,
        created,
        updated,
        skipped,
        failed,
        results,
      }), true
    }

    // 服务端 API 会话重新生成：不追加新的用户消息，用同一提问重新请求上游，
    // 旧回答保留在 message.versions 中，新回答成为 activeVersion。
    const regenMatch = sub.match(/^\/sessions\/([^/]+)\/([^/]+)\/regenerate$/)
    if (regenMatch && req.method === 'POST') {
      const source = decodeURIComponent(regenMatch[1])
      const id = decodeURIComponent(regenMatch[2])
      const kind = sourceKind(source)
      const body = await readJson(req, config.maxBody.json).catch(() => ({}))
      if (kind === 'ds') {
        const accountId = source.slice(3)
        const token = dsToken(ctx, userId, accountId)
        if (!token) return failClient(req, res, 409, 'source_unavailable', 'DS 账号令牌已失效，请重新登录'), true
        let remote
        try {
          remote = await fetchRemoteConversation(token, id)
        } catch (error) {
          return failClient(req, res, 502, 'session_unavailable', `读取官方会话失败：${error?.message ?? error}`, { retryable: true }), true
        }
const list = remote?.messages ?? []
        const wanted = String(body.messageId || '')
        const lastAssistantIndex = list.map((message) => message?.role).lastIndexOf('assistant')
        const targetIndex = wanted
          ? list.findIndex((message) => message?.role === 'assistant' && (
              String(message.officialId || '') === wanted ||
              String(message.remoteMessageId || '') === wanted ||
              String(message.id || '') === wanted ||
              String(message.activeVersionId || '') === wanted ||
              (Array.isArray(message.versions) && message.versions.some((version) =>
                String(version?.id || '') === wanted || String(version?.remoteMessageId || '') === wanted
              ))
            ))
          : lastAssistantIndex
        const assistantIndex = targetIndex >= 0 ? targetIndex : lastAssistantIndex
        const assistant = list[assistantIndex]
        const question = list[assistantIndex - 1]
        if (!assistant?.officialId || question?.role !== 'user' || !question?.officialId) {
          return failClient(req, res, 400, 'invalid_request', '官方会话没有可重新生成的回答'), true
        }
        // 指定版本时用该版本对应的官方消息 id（v_<id>、remoteMessageId、officialId 都认）
        let childOfficialId = String(assistant.officialId)
        if (wanted && wanted !== childOfficialId && wanted !== String(assistant.remoteMessageId || '')) {
          const version = (assistant.versions ?? []).find((item) =>
            String(item?.id || '') === wanted || String(item?.remoteMessageId || '') === wanted
          )
          if (version?.remoteMessageId) childOfficialId = String(version.remoteMessageId)
          else if (/^v_\d+$/.test(wanted)) childOfficialId = wanted.slice(2)
        }
        const search = Boolean(
          body.search === true || body.webSearch === true || body.web_search === true ||
          body.search_enabled === true ||
          (Array.isArray(body.tools) && body.tools.some((tool) => /search/i.test(String(tool?.type ?? tool?.name ?? ''))))
        )
        const thinking = body.thinking === true || body.thinking?.type === 'enabled'
        const startedAt = Date.now()
        sseOpen(res, req)
        sseSend(res, 'meta', { sessionId: id, source, model: 'ds-chat', search, thinking, createdAt: now() })
        try {
          // 官方偶尔会返回“空流”（限流/瞬时失败），个别旧分支也会被拒绝；
          // 先原目标重试，再退回当前叶子分支重新生成，保证任意版本都能出结果。
          let result = null
          let usedChildId = childOfficialId
          const candidates = [childOfficialId]
          if (String(assistant.officialId || '') !== String(childOfficialId)) {
            candidates.push(String(assistant.officialId))
          }
          for (const candidate of candidates) {
            for (let attempt = 0; attempt < 2 && !result; attempt += 1) {
              let emitted = 0
              const attemptResult = await regenerateDsCompletion(
                token,
                id,
                candidate,
                question.officialId,
                { thinking, search },
                {
                  onDelta: (type, text) => {
                    emitted += 1
                    sseSend(res, type === 'thinking' ? 'thinking' : 'delta', { text })
                  },
                  onSearch: (block) => {
                    emitted += 1
                    sseSend(res, 'search', block)
                  },
                  createdAt: now(),
                }
              )
              if (attemptResult.text || attemptResult.thinking || (attemptResult.searches ?? []).length || emitted) {
                result = attemptResult
                usedChildId = candidate
                break
              }
              if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1500))
            }
            if (result) break
          }
          if (!result || (!result.text && !result.thinking && !(result.searches ?? []).length)) {
            sseSend(res, 'error', { code: 'ds_regenerate_empty', message: '官方没有返回内容，请重试', retryable: true })
            res.end()
            return true
          }
          recordDsChatCall(ctx, userId, { accountId, status: 200, startedAt, streamed: true, usage: result.usage })
          // 官方会新增一条同提问回答；等官方落库后整份回源，版本表完全以官方树为准
          const beforeVersions = Array.isArray(assistant.versions) ? assistant.versions.length : 1
          const beforeIds = new Set([
            String(assistant.officialId || ''),
            ...(assistant.versions ?? []).map((version) => String(version?.remoteMessageId || '')),
          ])
          let updated = null
          let versionId = ''
          let ready = false
          for (let attempt = 0; attempt < 20; attempt += 1) {
            try { updated = await fetchRemoteConversation(token, id) } catch { updated = null }
            const updatedList = updated?.messages ?? []
            const newAssistant = updatedList[updatedList.map((message) => message?.role).lastIndexOf('assistant')]
            const newId = String(newAssistant?.remoteMessageId || newAssistant?.officialId || '')
            const afterVersions = Array.isArray(newAssistant?.versions) ? newAssistant.versions.length : 1
            // 必须等官方把“新回答”落成正文并设为当前分支，否则客户端会把旧回答当成结果
            if (
              newAssistant &&
              hasAnswerText(newAssistant) &&
              newId &&
              !beforeIds.has(newId) &&
              afterVersions >= beforeVersions
            ) {
              ready = true
              versionId = String(newAssistant.activeVersionId || '')
              break
            }
            await new Promise((resolve) => setTimeout(resolve, 600))
          }
          // 官方还没落出正文/还没切换分支时不写空壳；客户端的流式内容会先留在界面上
          if (ready && updated?.messages?.length) {
            upsertDsSession(ctx, userId, accountId, updated, 'regenerate')
          }
          sseSend(res, 'done', {
            sessionId: id,
            messageId: usedChildId,
            title: '',
            contextPolicy: 'none',
            search,
            searches: result.searches || [],
            usage: result.usage || null,
            versionId,
          })
          res.end()
        } catch (error) {
          const message = error?.message ?? String(error)
          sseSend(res, 'error', { code: 'ds_regenerate_failed', message, retryable: true })
          res.end()
        }
        return true
      }
      if (kind !== 'relay') return failClient(req, res, 400, 'invalid_request', '该来源不支持重新生成'), true
      const payload = payloadOf(ctx, userId, id)
      if (!payload || !(payload.messages ?? []).length) {
        return failClient(req, res, 404, 'not_found', '会话不存在或没有消息'), true
      }
      // 读取接口会规整 id（m_1、m_2…）；这里用同一套规整结果，客户端传回的 id 才能对上
      payload.messages = ensureMessageIds(payload.messages)
      const lastAssistant = payload.messages.map((message) => message?.role).lastIndexOf('assistant')
      let targetIndex = body.messageId
        ? payload.messages.findIndex((message) => message?.role === 'assistant' && String(message.id || '') === String(body.messageId))
        : lastAssistant
      if (targetIndex < 0 && body.messageId) targetIndex = lastAssistant
      if (targetIndex < 0) return failClient(req, res, 400, 'invalid_request', '没有可重新生成的回答'), true
      const questionIndex = targetIndex - 1
      const question = payload.messages[questionIndex]
      if (question?.role !== 'user') return failClient(req, res, 400, 'invalid_request', '回答前没有对应的提问'), true
      const messageText = (message) => {
        if (message?.role === 'user') return String(message.content ?? '')
        const blocks = Array.isArray(message?.blocks) ? message.blocks : []
        return blocks.filter((block) => block?.type === 'text').map((block) => block.text || '').join('')
      }
      const contextMessages = payload.messages.slice(0, questionIndex + 1).map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: messageText(message),
      }))
      const startedAt = Date.now()
      const regenBody = {
        ...body,
        source,
        sessionId: id,
        stream: true,
        copyMode: 'off',
      }
      await chatRelay(req, res, ctx, userId, regenBody, {
        contextMessages,
        onComplete: ({ content, thinking, searches }) => {
          const current = payloadOf(ctx, userId, id)
          if (current?.messages?.length) current.messages = ensureMessageIds(current.messages)
          const target = current?.messages?.[targetIndex]
          if (!current || !target) return {}
          const oldSnapshot = {
            id: target.activeVersionId || target.id || `v_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
            content: String(target.content ?? '') || (Array.isArray(target.blocks)
              ? target.blocks.filter((block) => block?.type === 'text').map((block) => block.text || '').join('')
              : ''),
            blocks: Array.isArray(target.blocks) ? target.blocks : [],
            thinking: String(target.thinking ?? ''),
            createdAt: Number(target.createdAt) || startedAt,
          }
          const versions = Array.isArray(target.versions) ? target.versions.slice() : []
          if (!versions.length) versions.push(oldSnapshot)
          const versionId = `v_${randomUUID().replace(/-/g, '').slice(0, 12)}`
          const blocks = []
          if (thinking) blocks.push({ type: 'thinking', text: thinking })
          blocks.push(...searchHistoryBlocks(searches))
          if (content) blocks.push({ type: 'text', text: content })
          versions.push({ id: versionId, content, blocks, thinking: thinking || '', createdAt: now() })
          current.messages[targetIndex] = {
            ...target,
            content,
            thinking: thinking || '',
            blocks,
            activeVersionId: versionId,
            versions,
          }
          ctx.store.upsertSessionFromServer(userId, id, current, 'regenerate')
          ctx.store.setSessionSource(userId, id, 'relay', { origin: 'regenerate' })
          return { versionId, messageId: String(target.id || ''), versions: versions.length }
        },
      })
      return true
    }

    const sessionMatch = sub.match(/^\/sessions\/([^/]+)\/([^/]+?)(\/meta)?$/)
    if (sessionMatch && req.method === 'GET') {      const source = decodeURIComponent(sessionMatch[1])
      const id = decodeURIComponent(sessionMatch[2])
      const wantMeta = Boolean(sessionMatch[3])
      const kind = sourceKind(source)
      if (!String(id).trim()) return failClient(req, res, 400, 'invalid_request', '会话 id 不能为空'), true
      const account = needAccount(ctx, userId, source)
      if (kind === 'ds' && !account) return failClient(req, res, 409, 'source_disabled', '该 DS 账号不可用'), true
      let payload = kind === 'ds' ? null : payloadOf(ctx, userId, id)
      let stale = false
      let warning = ''
      // DS 账号不做本地存储：每次都回官方取正文；只有官方失败时才退回本地归档副本
      if (kind === 'ds') {
        const archived = payloadOf(ctx, userId, id)
        try {
          payload = await hydrateDsPayload(ctx, userId, source, id, archived)
        } catch (error) {
          const status = Number(error?.status) === 409 ? 409 : 502
          if (!archived || !(archived.messages ?? []).length) {
            return failClient(req, res, status, 'session_unavailable', `会话读取失败：${error?.message ?? error}`, { retryable: true }), true
          }
          payload = archived
          stale = true
          warning = String(error?.message ?? error)
          log.warn('client.session_stale', { source, id, message: warning })
        }
      }
      if (!payload) return failClient(req, res, 404, 'not_found', '会话不存在'), true
      // DS 账号正文来自官方；读取正文详情时按需下载归档附件，
      // 这样客户端拿到的是带本地 URL 的附件，而不是空文件或过期签名地址。
      // 只取 meta 时不下载，避免列表侧栏为了计数白拉一遍附件。
      if (kind === 'ds' && !wantMeta) {
        const token = dsToken(ctx, userId, source.slice(3))
        if (token) {
          try { await ensureArchived(ctx, userId, source.slice(3), token, payload) } catch (error) {
            log.warn('client.ds_attach_archive_failed', { source, id, message: String(error?.message ?? error) })
          }
        }
      }
      const label = sourceLabelOf(ctx, userId, source)
      const counts = countSessionFiles(payload)
      const row = ctx.store.getSession(userId, id) || {}
      const messages = (ensureMessageIds(payload.messages) ?? []).map((message) => ({
        ...message,
        files: (message.files ?? []).map((file) => {
          const archived = file.archived === true || String(file.id || '').startsWith('file_')
          // signedPath 是官方短期签名，不交给客户端
          const { signedPath, ...rest } = file
          return { ...rest, archived, url: archived ? fileUrl(ctx, userId, file.id) : '' }
        }),
      }))
      if (wantMeta) {
        ok(req, res, {
          id,
          title: row.title || payload.title || '(无标题)',
          source,
          sourceLabel: label,
          sourceKind: kind,
          size: Number(row.size) || Buffer.byteLength(JSON.stringify(payload)),
          sizeText: '',
          messageCount: messages.length,
          attachmentCount: counts.files,
          attachmentBytes: counts.bytes,
          attachments: true,
          pinned: kind === 'ds' ? dsLivePinned(ctx, userId, source.slice(3), id) : Boolean(row.pinned),
          createdAt: Number(payload.createdAt) || 0,
          updatedAt: Number(row.updated_at) || Number(payload.updatedAt) || 0,
          imported: String(row.origin || '') === 'import',
          link: row.link_source ? { source: row.link_source, remoteId: row.link_remote_id || '' } : null,
          transferHistory: [],
          model: String(payload.model || ''),
          official: kind === 'ds' ? { title: payload.title, updatedAt: payload.updatedAt } : null,
          stale,
          warning,
        })
        return true
      }
      ok(req, res, {
        session: sessionView({
          ...row,
          title: row.title || payload.title,
          pinned: kind === 'ds' ? dsLivePinned(ctx, userId, source.slice(3), id) : row.pinned,
          __label: label,
        }, source),
        messages,
        truncated: false,
        stale,
        warning,
      })
      return true
    }

    const actionMatch = sub.match(/^\/sessions\/([^/]+)\/([^/]+)\/actions$/)
    if (actionMatch && req.method === 'POST') {
      const source = decodeURIComponent(actionMatch[1])
      const id = decodeURIComponent(actionMatch[2])
      const body = await readJson(req, config.maxBody.json).catch(() => ({}))
      const action = String(body.action || '')
      const kind = sourceKind(source)
      if (!String(id).trim()) return failClient(req, res, 400, 'invalid_request', '会话 id 不能为空'), true
      const account = needAccount(ctx, userId, source)
      if (kind === 'ds' && !account) return failClient(req, res, 409, 'source_disabled', '该 DS 账号不可用'), true
      const token = kind === 'ds' ? dsToken(ctx, userId, source.slice(3)) : ''
      const official = async (path, payload) => {
        const res = await fetch(config.dsweb.base + path, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            accept: 'application/json',
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
            referer: 'https://chat.deepseek.com/',
            'x-client-platform': 'web',
            'x-client-version': '1.0.0',
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(15000),
        })
        const json = await res.json().catch(() => null)
        if (!res.ok || (json && json.code !== 0 && json.data?.biz_code !== 0 && json.msg)) {
          throw Object.assign(new Error(json?.msg || json?.data?.biz_msg || ('官方接口 HTTP ' + res.status)), { status: 502, code: 'ds_action_failed' })
        }
        return json
      }
      if (action === 'rename') {
        const title = String(body.title || '').trim().slice(0, 200)
        if (!title) return failClient(req, res, 400, 'invalid_request', 'title 不能为空'), true
        if (kind === 'ds') {
          // 只改官方；本地没有这条数据可改
          await official('/api/v0/chat_session/update_title', { chat_session_id: id, title })
          return ok(req, res, { ok: true, action, title }), true
        }
        if (!ctx.store.renameSession(userId, id, title, '')) ctx.store.setSessionTitleRaw(userId, id, title)
        return ok(req, res, { ok: true, action, title }), true
      }
      if (action === 'pin') {
        const pinned = Boolean(body.pinned)
        if (kind === 'ds') {
          await official('/api/v0/chat_session/update_pinned', { chat_session_id: id, pinned })
          return ok(req, res, { ok: true, action, pinned }), true
        }
        ctx.store.setSessionPinned(userId, id, pinned)
        return ok(req, res, { ok: true, action, pinned }), true
      }
      if (action === 'selectVersion') {
        let payload = payloadOf(ctx, userId, id)
        if ((!payload || !(payload.messages ?? []).length) && kind === 'ds') {
          try { payload = await hydrateDsPayload(ctx, userId, source, id, null) } catch { payload = null }
        }
        if (!payload || !(payload.messages ?? []).length) return failClient(req, res, 404, 'not_found', '会话正文不存在'), true
        const targetIndex = body.messageId
          ? payload.messages.findIndex((message) => String(message?.id || '') === String(body.messageId))
          : payload.messages.map((message) => message?.role).lastIndexOf('assistant')
        const target = payload.messages[targetIndex]
        const versions = Array.isArray(target?.versions) ? target.versions : []
        const version = versions.find((item) => String(item?.id || '') === String(body.versionId || ''))
        if (!target || !version) return failClient(req, res, 400, 'invalid_request', '找不到这个回答版本'), true
        payload.messages[targetIndex] = {
          ...target,
          content: String(version.content ?? ''),
          blocks: Array.isArray(version.blocks) ? version.blocks : [],
          thinking: String(version.thinking ?? ''),
          activeVersionId: String(version.id),
        }
        ctx.store.upsertSessionFromServer(userId, id, payload, 'select-version')
        if (kind === 'ds') ctx.store.setSessionSource(userId, id, source, { origin: 'select-version' })
        else ctx.store.setSessionSource(userId, id, source, { origin: 'select-version' })
        return ok(req, res, { ok: true, action, messageId: target.id || '', activeVersionId: version.id }), true
      }
      if (action === 'delete') {
        if (kind === 'ds') {
          // DS 账号只有官方一份数据：删成功就是删了，删失败就把错误如实返回，
          // 不写任何本地状态（列表来自官方，下次刷新自然以官方为准）。
          try {
            await official('/api/v0/chat_session/delete', { chat_session_id: id })
            return ok(req, res, { ok: true, action, official: true }), true
          } catch (error) {
            const message = String(error?.message ?? error)
            log.warn('client.ds_delete_failed', { source, id, message })
            return failClient(req, res, 502, 'ds_action_failed', `官方删除失败：${message}`, { retryable: true }), true
          }
        }
        const removed = ctx.store.markSessionDeleted(userId, id)
        return ok(req, res, { ok: true, action, removed }), true
      }
      return failClient(req, res, 400, 'invalid_request', '未知操作'), true
    }

    if (sub === '/models' && req.method === 'GET') {
      const source = String(url.searchParams.get('source') || 'local')
      const kind = sourceKind(source)
      if (kind === 'ds') return ok(req, res, { source, models: [], dsChat: { id: 'ds-chat', name: 'DS 网页对话', onlyIn: 'ds' } }), true
      // API 源：上游/DSH 合并后的模型列表；本地源由客户端自己提供模型
      if (kind === 'relay') {
        const names = chatModelList(ctx.store.listAllUpstreams(userId), ctx.store.listUpstreamRoutes(userId, 'chat'), { dsEnabled: false })
        return ok(req, res, { source, models: names.map((id) => ({ id, name: id, context: 65536, type: 'chat', available: true })), dsChat: null }), true
      }
      return ok(req, res, { source, models: [], dsChat: null }), true
    }

    if (sub === '/balance' && req.method === 'GET') {
      const source = String(url.searchParams.get('source') || 'relay')
      if (sourceKind(source) === 'ds') return ok(req, res, { source, available: false, currency: '', summary: '', fields: [], accounts: [], fetchedAt: 0, stale: false, refreshable: false, note: 'DS 网页版账号没有公开余额接口' }), true
      if (sourceKind(source) !== 'relay') return ok(req, res, { source, available: false, currency: '', summary: '', fields: [], accounts: [], fetchedAt: 0, stale: false, refreshable: false, note: '本地账号没有服务端余额' }), true

      const rows = relayUpstreamRows(ctx, userId)
      const dshRows = (ctx.store.listDsh(userId) || []).filter((row) => !row.disabled)
      if (!rows.length && !dshRows.length) {
        return ok(req, res, { source, available: false, currency: '', summary: '', fields: [], accounts: [], fetchedAt: 0, stale: false, refreshable: true, note: '未配置 API 上游 / DSH 账号' }), true
      }
      // ?refresh=1：顺手刷一遍上游与 DSH 账号的余额（DSH 走平台 get_user_summary）
      if (url.searchParams.get('refresh') === '1') {
        for (const row of rows) {
          // listAllUpstreams 不带 api_key_enc，必须取完整行才能解密查询余额
          const full = ctx.store.getUpstream(row.id) || row
          try { await checkUpstreamBalance(ctx.store, full) } catch (error) { log.warn('client.balance_failed', { message: String(error?.message ?? error) }) }
        }
        if (dshRows.length) {
          try { await refreshUserDsh(ctx.store, userId) } catch (error) { log.warn('client.balance_failed', { account: 'dsh', message: String(error?.message ?? error) }) }
        }
      }

      // 余额分类：API 上游与 DSH 账号各自小计，并保留每个账号的明细。
      // 客户端弹窗先看「API 剩多少 / DSH 剩多少」，需要时再看具体账号。
      const accounts = []
      const apiTotals = new Map()
      const dshTotals = new Map()
      let fetchedAt = 0
      const addAmount = (map, currency, amount) => {
        const key = String(currency || 'CNY')
        map.set(key, (map.get(key) || 0) + amount)
      }
      for (const row of rows) {
        const fresh = ctx.store.getUpstream(row.id) || row
        const at = Number(fresh.balance_checked_at) || 0
        if (at > fetchedAt) fetchedAt = at
        const amount = fresh.balance == null ? null : Number(fresh.balance)
        const currency = String(fresh.balance_currency || 'CNY')
        if (amount !== null && Number.isFinite(amount)) addAmount(apiTotals, currency, amount)
        accounts.push({
          id: `up:${row.id}`,
          name: fresh.name || fresh.label || 'API 上游',
          kind: 'upstream',
          group: 'api',
          currency,
          balance: amount !== null && Number.isFinite(amount) ? amount : null,
          bonus: null,
          fetchedAt: at,
          note: fresh.balance_error || (amount === null ? '还没有取到余额' : ''),
        })
      }
      for (const row of dshRows) {
        let profile = {}
        try { profile = JSON.parse(row.profile || '{}') } catch { profile = {} }
        const at = Number(profile.checkedAt) || 0
        if (at > fetchedAt) fetchedAt = at
        const wallets = Array.isArray(profile.balance) ? profile.balance : []
        const bonusWallets = Array.isArray(profile.bonus) ? profile.bonus : []
        if (!wallets.length) {
          accounts.push({
            id: `dsh:${row.id}`,
            name: row.name || 'DSH 账号',
            kind: 'dsh',
            group: 'dsh',
            currency: 'CNY',
            balance: null,
            bonus: null,
            fetchedAt: at,
            note: row.status === 'error' ? '余额刷新失败，可点刷新重试' : '还没有取到余额',
          })
          continue
        }
        for (const wallet of wallets) {
          const currency = String(wallet.currency || 'CNY')
          const amount = Number(wallet.balance)
          if (!Number.isFinite(amount)) continue
          const bonus = bonusWallets.find((item) => String(item.currency || 'CNY') === currency)
          addAmount(dshTotals, currency, amount)
          accounts.push({
            id: `dsh:${row.id}`,
            name: row.name || 'DSH 账号',
            kind: 'dsh',
            group: 'dsh',
            currency,
            balance: amount,
            bonus: bonus ? Number(bonus.balance) || 0 : null,
            fetchedAt: at,
            note: '',
          })
        }
      }

      // fields 顺序：API 合计 → API 各账号 → DSH 合计 → DSH 各账号
      const unitOf = (currency) => (currency === 'CNY' ? '元' : currency)
      const fields = []
      const appendGroup = (groupKey, label, totals, groupAccounts) => {
        for (const [currency, amount] of totals) {
          fields.push({
            key: `${groupKey}_total_${currency}`,
            label: `${label}（${currency}）`,
            value: amount.toFixed(2),
            unit: unitOf(currency),
          })
        }
        for (const account of groupAccounts) {
          if (account.balance === null) continue
          fields.push({
            key: `account_${account.id}_${account.currency}`,
            label: `${account.name}${groupKey === 'api' ? '（API）' : '（DSH）'}`,
            value: Number(account.balance).toFixed(2),
            unit: unitOf(account.currency),
          })
        }
      }
      appendGroup('api', 'API 余额', apiTotals, accounts.filter((item) => item.group === 'api'))
      appendGroup('dsh', 'DSH 余额', dshTotals, accounts.filter((item) => item.group === 'dsh'))

      const allTotals = new Map()
      for (const [currency, amount] of apiTotals) addAmount(allTotals, currency, amount)
      for (const [currency, amount] of dshTotals) addAmount(allTotals, currency, amount)
      const summaryParts = []
      for (const [label, map] of [['API', apiTotals], ['DSH', dshTotals]]) {
        for (const [currency, amount] of map) {
          summaryParts.push(`${label} ${currency === 'CNY' ? `¥${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`}`)
        }
      }
      const summary = summaryParts.length ? summaryParts.join(' · ') : '—'
      const currencies = [...new Set([...allTotals.keys()])]
      ok(req, res, {
        source,
        available: allTotals.size > 0,
        currency: currencies.length === 1 ? currencies[0] : '',
        summary,
        fields,
        accounts,
        fetchedAt,
        stale: false,
        refreshable: true,
        note: accounts.some((item) => item.note) ? accounts.find((item) => item.note).note : '数据来自 API 上游与 DSH 账号',
      })
      return true
    }

    if (sub === '/chat' && req.method === 'POST') {
      const body = await readJson(req, config.maxBody.json)
      const source = String(body.source || 'local')
      const kind = sourceKind(source)
      if (kind === 'local') return failClient(req, res, 501, 'local_chat_client_side', '本地对话由客户端自己调用模型，服务端不代发'), true
      if (kind === 'ds') return await chatDs(req, res, ctx, userId, body, source)
      return await chatRelay(req, res, ctx, userId, body), true
    }

    if (sub === '/attachments' && req.method === 'POST') {
      const file = await readMultipart(req)
      if (!file) return failClient(req, res, 400, 'invalid_request', '缺少 multipart 文件字段 file'), true
      const saved = ctx.files.saveSync(userId, file.data, { name: file.name, mime: file.mime })
      ok(req, res, {
        id: saved.id, name: saved.name, mime: saved.mime, size: saved.size, isImage: saved.is_image,
        url: fileUrl(ctx, userId, saved.id), expiresAt: now() + config.files.tokenTtlMs,
      })
      return true
    }

    if (sub === '/storage' && req.method === 'GET') return ok(req, res, storageView(ctx)), true

    if (sub === '/events' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
      res.write(': connected\n\n')
      SSE_CLIENTS.add(res)
      const timer = setInterval(() => { try { res.write('event: heartbeat\ndata: {"at":' + now() + '}\n\n') } catch { /* 忽略 */ } }, 15000)
      req.on('close', () => { clearInterval(timer); SSE_CLIENTS.delete(res) })
      return true
    }

    if (sub === '/jobs' && req.method === 'POST') {
      const body = await readJson(req, config.maxBody.json)
      const kind = String(body.kind || '')
      if (!['transfer', 'import', 'export', 'pull', 'compress'].includes(kind)) return failClient(req, res, 400, 'invalid_request', '未知任务类型'), true
      if (kind === 'transfer') {
        const from = String(body.from?.source || '')
        const to = String(body.to?.source || '')
        if (!from || !to) return failClient(req, res, 400, 'invalid_request', '缺少 from/to'), true
        const fromKind = sourceKind(from)
        const toKind = sourceKind(to)
        if (fromKind === toKind && from === to) return failClient(req, res, 409, 'transfer_unsupported', '源和目标相同'), true
        if (fromKind === 'local' && toKind === 'local') return failClient(req, res, 409, 'transfer_unsupported', '同源不支持迁移'), true
        if (needAccount(ctx, userId, from) === null && fromKind === 'ds') return failClient(req, res, 409, 'source_disabled', '源账号不可用'), true
        if (needAccount(ctx, userId, to) === null && toKind === 'ds') return failClient(req, res, 409, 'source_disabled', '目标账号不可用'), true
      }
      const id = `job_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      const job = {
        id, user_id: userId, kind, status: 'queued', payload: JSON.stringify(body), plan: '', progress: JSON.stringify({ total: 0, done: 0, unit: 'session', percent: 0, etaSec: null }),
        prompts: '[]', result: '', events: '[]', created_at: now(), updated_at: now(), finished_at: 0,
      }
      ctx.store.saveClientJob(job)
      JOB_RUNNERS.set(id, job)
      const row = ctx.store.getClientJob(id)
      const view = jobView(ctx, row)
      const extra = kind === 'import'
        ? { upload: { method: 'PUT', url: `/api/v1/client/jobs/${id}/upload`, maxBytes: 4 * 1024 * 1024 * 1024, contentType: 'application/zip' } }
        : {}
      json(req, res, 202, { ok: true, data: { job: { ...view, status: kind === 'import' ? 'awaiting_upload' : 'queued' }, ...extra }, error: null, meta: meta(req) })
      if (kind !== 'import') void executeJob(ctx, userId, id)
      return true
    }

    if (sub === '/jobs' && req.method === 'GET') {
      const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 20))
      const rows = ctx.store.listClientJobs(userId, limit)
      return ok(req, res, { jobs: rows.map((row) => jobView(ctx, row)) }), true
    }

    const jobMatch = sub.match(/^\/jobs\/([A-Za-z0-9_]+)(\/(inputs|cancel|upload|download))?$/)
    if (jobMatch) {
      const jobId = jobMatch[1]
      const action = jobMatch[3] || ''
      const row = ctx.store.getClientJob(jobId)
      if (!row || row.user_id !== userId) return failClient(req, res, 404, 'not_found', '任务不存在'), true
      if (!action && req.method === 'GET') {
        const afterSeq = Number(url.searchParams.get('afterSeq')) || 0
        const view = jobView(ctx, row)
        return ok(req, res, { job: view, events: view.events.filter((event) => event.seq > afterSeq), lastSeq: view.events[view.events.length - 1]?.seq || 0 }), true
      }
      if (action === 'cancel' && req.method === 'POST') {
        if (!['queued', 'running', 'awaiting_input'].includes(row.status)) return failClient(req, res, 409, 'job_finished', '任务已结束'), true
        ctx.store.saveClientJob({ ...row, status: 'cancelled', finished_at: now() })
        return ok(req, res, { job: jobView(ctx, ctx.store.getClientJob(jobId)) }), true
      }
      if (action === 'inputs' && req.method === 'POST') {
        if (row.status !== 'awaiting_input') return failClient(req, res, 409, 'invalid_state', '任务不在等待输入状态'), true
        const body = await readJson(req, config.maxBody.json).catch(() => ({}))
        const prompts = (() => { try { return JSON.parse(row.prompts || '[]') } catch { return [] } })()
        const decisions = {}
        for (const item of Array.isArray(body.inputs) ? body.inputs : []) {
          const prompt = prompts.find((p) => p.id === item.promptId)
          if (!prompt) continue
          decisions[prompt.data?.sessionId || prompt.id] = item.optionId
        }
        // 覆盖/新建：按会话 id 记录决定
        const spec = (() => { try { return JSON.parse(row.payload || '{}') } catch { return {} } })()
        spec.policy = { ...(spec.policy || {}), onConflict: 'ask' }
        const resultPatch = { decisions }
        ctx.store.saveClientJob({ ...row, payload: JSON.stringify(spec), result: JSON.stringify(resultPatch), status: 'running', prompts: '[]' })
        jobEvent(ctx, jobId, 'info', 'inputs', '已收到用户选择，继续执行')
        void executeJob(ctx, userId, jobId)
        return ok(req, res, { job: jobView(ctx, ctx.store.getClientJob(jobId)) }), true
      }
      if (action === 'upload' && req.method === 'PUT') {
        const dir = path.join(config.dataDir, 'tmp')
        mkdirSync(dir, { recursive: true })
        const target = path.join(dir, `import-${jobId}.zip`)
        const stream = createWriteStream(target)
        await new Promise((resolve, reject) => {
          req.pipe(stream)
          req.on('end', resolve)
          req.on('error', reject)
        })
        ctx.store.saveClientJob({ ...row, status: 'running' })
        void executeJob(ctx, userId, jobId)
        return ok(req, res, { job: jobView(ctx, ctx.store.getClientJob(jobId)) }), true
      }
      if (action === 'download' && req.method === 'GET') {
        const file = path.join(config.dataDir, 'tmp', `export-${jobId}.zip`)
        if (!existsSync(file)) return failClient(req, res, 404, 'not_found', '导出文件不存在'), true
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="export-${jobId}.zip"` })
        createReadStream(file).pipe(res)
        return true
      }
    }

    failClient(req, res, 404, 'not_found', '接口不存在')
    return true
  } catch (error) {
    const status = Number(error?.status) || 500
    log.warn('client.api_failed', { path: url.pathname, message: String(error?.message ?? error) })
    failClient(req, res, status, error?.code || 'internal_error', error?.message ?? '服务端异常')
    return true
  }
}


