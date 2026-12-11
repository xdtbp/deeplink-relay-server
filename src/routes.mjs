/**
 * 路由层：所有面向前端 / 客户端的接口都在这里，统一 /api/v1 前缀。
 *
 * 兼容性：保留 v1 客户端已经在用的字段与状态码（sessions / cursor / 409 current），
 * 新能力（上游多配置、DSH 账号）只追加，不改变旧语义。
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'
import { config, secure } from './config.mjs'
import {
  fail,
  json,
  noContent,
  readJson,
  HttpError,
  clientIp,
  isSecureRequest,
  log,
  sendHtml,
} from './http.mjs'
import {
  requireAuth,
  login,
  setSessionCookie,
  clearSessionCookie,
} from './auth.mjs'
import { handleProxy, assertSafeUpstream, dsLaneEnabled } from './proxy.mjs'
import { importArchive, openZipFile, listSessionEntries } from './archive-import.mjs'
import { describeSettings, writeSetting, readSetting, retentionPolicy, resetSettings } from './settings.mjs'
import { cachedSessionText, collectSessionText, matchSession, tokenizeQuery } from './search.mjs'
import { checkForUpdate } from './update.mjs'
import { relaunch } from './restart.mjs'
import { applyUpdate, updateState } from './self-update.mjs'
import { probeTarget } from './connectivity.mjs'
import { readIdentitySettings, writeIdentitySettings, resolveIdentity, resolvePublicIdentity, identityOptions } from './identity.mjs'
import { handleSyncExport } from './export.mjs'
import { handleDeepSeekExport } from './export-deepseek.mjs'
import { handleDsWeb } from './dsweb-routes.mjs'
import { handleClientApi } from './client-api.mjs'
import { repairSessions } from './session-repair.mjs'
import { readDshRefresh, writeDshRefresh } from './dsh-balance.mjs'
import { readUpstreamRefresh, writeUpstreamRefresh, checkUpstreamBalance, refreshAllUpstreams } from './upstream-balance.mjs'
import { chatModelList, canonicalModel, modelsOfBlock } from './upstream-model.mjs'
import { PRESETS, SPEEDS, CPU_COUNT, resolveOptions, detectFfmpeg, scanCandidates, startCompress, compressJob, cancelCompress, listAttachmentBackups } from './blob-compress.mjs'
import { detectImageLib } from './image-codec.mjs'
import {
  startLogin,
  completeLogin,
  pollLogin,
  cancelLogin,
  importAccount,
  refreshAccount,
  publicAccount,
  callbackPage,
} from './dsh.mjs'
import { renderWebUi } from './webui.mjs'
import {
  readCapabilities,
  writeCapabilities,
  capabilityLabels,
  CAPABILITY_KEYS,
  RETENTION_DAYS,
  readRetention,
  writeRetention,
} from './capabilities.mjs'

const PROXY_PREFIX = '/api/v1/proxy'

// 每个用户每个进程只做一次附件对账，避免每次打开附件页都全表扫描
const attachmentReconciled = new Set()

/** 导入任务进度表：jobId → 状态；完成后保留 10 分钟供前端取结果 */
const importJobs = new Map()

/** 聊天记录归档上限：真实导出包常见 200–300MB（图片占大头），默认放到 512MB */
const IMPORT_MAX_BYTES = Number(process.env.RELAY_IMPORT_MAX || 512 * 1024 * 1024)

/** 客户端常见的「把中继当 API 根」写法；命中后自动补 /api/v1/proxy 前缀 */
const DIRECT_PROXY_RE = /^\/(v1|v2|anthropic|openai|chat|user|models|beta)(\/|$)/

const directProxyPath = (pathname) => DIRECT_PROXY_RE.test(String(pathname ?? ''))

const asProxyUrl = (url) => {
  const next = new URL(url.toString())
  next.pathname = PROXY_PREFIX + url.pathname
  return next
}
const nonce = () => randomBytes(16).toString('base64')

const pad = (n) => String(n).padStart(2, '0')
const hhmm = (at) => {
  const d = new Date(at)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const mmdd = (at) => {
  const d = new Date(at)
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}
/** 跨天区间用「日期 + 时间」，避免 24h / 3d 的 x 轴只看到时分、分不清是哪天 */
const dayHour = (at) => {
  const d = new Date(at)
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * 概览的时间尺度。分桶数控制在 24–30 之间：
 * 1h 用 3 分钟桶、24h 用小时桶、30d 用天桶，保证条形图和面积图不会太挤。
 */
const RANGES = {
  '1h': { key: '1h', spanMs: 3_600_000, bucketMs: 180_000, buckets: 20, label: hhmm },
  '24h': { key: '24h', spanMs: 86_400_000, bucketMs: 3_600_000, buckets: 24, label: dayHour },
  '3d': { key: '3d', spanMs: 3 * 86_400_000, bucketMs: 3 * 3_600_000, buckets: 24, label: dayHour },
  '7d': { key: '7d', spanMs: 7 * 86_400_000, bucketMs: 7 * 3_600_000, buckets: 24, label: dayHour },
  '14d': { key: '14d', spanMs: 14 * 86_400_000, bucketMs: 14 * 3_600_000, buckets: 24, label: mmdd },
  '30d': { key: '30d', spanMs: 30 * 86_400_000, bucketMs: 30 * 3_600_000, buckets: 30, label: mmdd },
}

const parseModels = (raw) => {
  try {
    const list = JSON.parse(raw || '[]')
    return Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()).slice(0, 30) : []
  } catch {
    return []
  }
}

const upstreamView = (row) => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  models: parseModels(row.models),
  protocol: row.protocol || 'openai',
  baseUrl: row.base_url,
  enabled: Boolean(row.enabled),
  isDefault: Boolean(row.is_default),
  hasKey: Boolean(row.has_key ?? row.api_key_enc),
})

const accountView = (row) => publicAccount(row)

const asMoney = (value) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** DSH 账号的余额在 profile.balance/bonus 里；统一映射成和 API 上游相同的展示字段 */
const dshBalanceInfo = (row) => {
  let profile = {}
  try {
    profile = JSON.parse(row.profile || '{}')
  } catch {
    profile = {}
  }
  const normal = Array.isArray(profile.balance) ? profile.balance : []
  const bonus = Array.isArray(profile.bonus) ? profile.bonus : []
  const wallets = [...normal, ...bonus]
    .map((item) => ({
      currency: String(item?.currency || '').toUpperCase() || 'CNY',
      balance: asMoney(item?.balance),
    }))
    .filter((item) => item.balance !== null)
  const picked = normal.find((item) => String(item?.currency || '').toUpperCase() === 'CNY') || normal[0] || wallets[0] || null
  const balance = picked ? asMoney(picked.balance) : null
  return {
    balance,
    currency: String(picked?.currency || '').toUpperCase() || (wallets[0]?.currency ?? ''),
    checkedAt: Number(profile.checkedAt) || 0,
    wallets,
  }
}

/** 令牌视图：capabilities 存的是 JSON，这里解析成数组给前端 */
const tokenView = (row) => {
  let capabilities = []
  try {
    const parsed = JSON.parse(String(row.capabilities ?? ''))
    if (Array.isArray(parsed)) capabilities = parsed
  } catch {
    capabilities = []
  }
  return {
    id: row.id,
    prefix: row.prefix,
    device: row.device,
    name: row.name || '',
    capabilities,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastSeen: row.last_seen,
    revokedAt: row.revoked_at,
    disabledAt: row.disabled_at ?? 0,
    // 0 表示永不过期
    neverExpires: !row.expires_at,
  }
}

const isAdmin = (auth) => Boolean(auth.user.is_admin)

const guardAdmin = (req, res, auth) => {
  if (!isAdmin(auth)) {
    fail(req, res, 403, 'forbidden', '需要管理员权限')
    return false
  }
  return true
}

const takeApiBudget = (req, res, ctx, auth, kind = 'api') => {
  const limit = kind === 'proxy' ? config.rate.proxyPerMinute : config.rate.apiPerMinute
  const bucket = kind === 'proxy' ? ctx.limiter.proxy : ctx.limiter.api
  const result = bucket.take(`user:${auth.user.id}`, limit, 60_000)
  if (!result.ok) {
    res.setHeader('Retry-After', String(Math.max(1, result.retryAfter)))
    fail(req, res, 429, 'rate_limited', '请求过于频繁，请稍后再试')
    return false
  }
  return true
}

const sessionView = (store, row) => store.sessionPayload(row)

/* ------------------------------------------------------------------ 鉴权 */

const authRoutes = async (req, res, url, ctx) => {
  const { store } = ctx
  if (url.pathname === '/api/v1/auth/login' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.auth)
    const result = await login(req, res, store, {
      username: body.username,
      password: body.password,
      device: body.device || 'api',
      days: 90,
      limiter: ctx.limiter,
    })
    if (result) json(req, res, 200, result)
    return
  }

  const auth = requireAuth(req, res, store)
  if (!auth) return
  if (!takeApiBudget(req, res, ctx, auth)) return

  if (url.pathname === '/api/v1/auth/me') {
    const identity = resolveIdentity(store, auth.user.id)
    json(req, res, 200, {
      user: {
        id: auth.user.id,
        username: auth.user.username,
        isAdmin: Boolean(auth.user.is_admin),
        displayName: identity.name,
        avatar: identity.avatar,
      },
      token: {
        id: auth.tokenRow.id,
        prefix: auth.tokenRow.prefix,
        device: auth.tokenRow.device,
        expiresAt: auth.tokenRow.expires_at,
        via: auth.via,
      },
    })
    return
  }

  if (url.pathname === '/api/v1/auth/logout' && req.method === 'POST') {
    store.revokeToken(auth.tokenRow.id, auth.user.id)
    clearSessionCookie(res)
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === '/api/v1/auth/tokens' && req.method === 'GET') {
    json(req, res, 200, { tokens: store.listTokens(auth.user.id) })
    return
  }

  if (url.pathname === '/api/v1/auth/tokens/purge' && req.method === 'POST') {
    const count = store.purgeRevoked(auth.user.id)
    store.audit(auth.user.id, 'token.purge', String(count), '', clientIp(req))
    json(req, res, 200, { ok: true, count })
    return
  }

  const tokenMatch = url.pathname.match(/^\/api\/v1\/auth\/tokens\/([^/]+)$/)
  if (tokenMatch && req.method === 'DELETE') {
    const id = decodeURIComponent(tokenMatch[1])
    // WebUI 自身的会话令牌不允许吊销/删除：它不是给设备用的接入密钥，
    // 删掉会把管理员自己锁在门外，只能通过改密码强制下线。
    const target = store.getTokenById(auth.user.id, id)
    if (!target) {
      fail(req, res, 404, 'not_found', '令牌不存在')
      return
    }
    if (target.device === 'webui') {
      fail(req, res, 400, 'webui_token_protected', 'WebUI 会话令牌不可吊销；如需强制下线请修改密码')
      return
    }
    if (url.searchParams.get('purge') === '1') {
      const changed = store.purgeToken(id, auth.user.id)
      if (!changed) {
        fail(req, res, 400, 'not_purgeable', '只能删除已吊销或已过期的令牌')
        return
      }
      store.audit(auth.user.id, 'token.delete', id, '', clientIp(req))
      json(req, res, 200, { ok: true, purged: true })
      return
    }
    store.revokeToken(id, auth.user.id)
    json(req, res, 200, { ok: true, purged: false })
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* --------------------------------------------------- WebUI 管理（会话/设备） */

/** 会话管理：列表、详情、回收站、恢复、彻底删除 */
const adminSessionRoutes = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const user = auth.user
  const base = '/web/chats'

  if (url.pathname === base && req.method === 'GET') {
    const trash = url.searchParams.get('trash') === '1'
    const limit = Math.min(50000, Math.max(1, Number(url.searchParams.get('limit') ?? 5000) || 5000))
    // 「本地 / API」是同一类记录（API 对话也存在本地库里）；DS 账号各自独立，走客户端接口
    const sourceParam = String(url.searchParams.get('source') || 'local')
    const sources = sourceParam === 'all'
      ? null
      : sourceParam === 'local'
        ? ['local', 'relay']
        : [sourceParam]
    const rows = store.listSessions(user.id, { limit, trash, sources })
    json(req, res, 200, {
      chats: rows.map((row) => ({
        id: row.id,
        title: row.title || '(无标题)',
        rev: row.rev,
        updatedAt: row.updated_at,
        deletedAt: row.deleted_at || 0,
        size: row.size,
        deleted: Boolean(row.deleted),
        pinned: Boolean(row.pinned),
        source: row.source || 'local',
        sourceTag: row.source === 'relay' ? 'API' : '本地',
      })),
      total: store.countSessions(user.id, { trash, sources }),
      source: sourceParam,
      retentionDays: readRetention(store),
    })
    return
  }

  const detail = url.pathname.match(/^\/web\/chats\/([^/]+)$/)
  if (detail && req.method === 'GET') {
    const id = decodeURIComponent(detail[1])
    const row = store.getSession(user.id, id)
    if (!row) {
      fail(req, res, 404, 'not_found', '会话不存在')
      return
    }
    json(req, res, 200, { chat: store.sessionPayload(row) })
    return
  }

  const meta = url.pathname.match(/^\/web\/chats\/([^/]+)\/(title|pin)$/)
  if (meta && (req.method === 'PATCH' || req.method === 'POST')) {
    const id = decodeURIComponent(meta[1])
    const field = meta[2]
    const body = await readJson(req, config.maxBody.json)
    const patch = field === 'title'
      ? { title: String(body.title ?? '').trim().slice(0, 255) }
      // 支持置顶(true)与取消置顶(false)：body.pinned 缺省时按 true 处理（兼容旧调用）
      : { pinned: body.pinned === undefined ? true : Boolean(body.pinned) }
    const changes = store.patchSessionMeta(user.id, id, patch, auth.tokenRow?.id)
    if (!changes) {
      fail(req, res, 404, 'not_found', '会话不存在')
      return
    }
    store.audit(user.id, field === 'title' ? 'chat.rename' : 'chat.pin', id, '', clientIp(req))
    json(req, res, 200, { ok: true })
    return
  }

  // 清空回收站必须放在通用 /web/chats/:id DELETE 之前，否则 "trash" 会被当成会话 id 截胡
  if (url.pathname === `${base}/trash` && req.method === 'DELETE') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const sourceParam = String(url.searchParams.get('source') || 'local')
    const trashSources = sourceParam === 'all' ? null : sourceParam === 'local' ? ['local', 'relay'] : [sourceParam]
    const count = store.purgeTrash(user.id, { sources: trashSources })
    if (count > 0) {
      try { ctx.files.pruneOrphanBlobs() } catch { /* 清不掉的下次再清 */ }
    }
    store.audit(user.id, 'chat.trash_empty', String(count), '', clientIp(req))
    json(req, res, 200, { ok: true, count })
    return
  }

  // 兼容 WebUI 的显式「移入回收站」路径； generic DELETE /web/chats/:id 也保留为软删除
  const trashOne = url.pathname.match(/^\/web\/chats\/([^/]+)\/trash$/)
  if (trashOne && (req.method === 'DELETE' || req.method === 'POST')) {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const id = decodeURIComponent(trashOne[1])
    const result = store.softDeleteSession(user.id, id, readRetention(store))
    if (!result.ok) {
      fail(req, res, result.reason === 'not_found' ? 404 : 400, result.reason, '无法删除该会话')
      return
    }
    store.audit(user.id, 'chat.trash', id, '', clientIp(req))
    json(req, res, 200, { ok: true, deletedAt: result.deletedAt })
    return
  }

  const del = url.pathname.match(/^\/web\/chats\/([^/]+)$/)
  if (del && req.method === 'DELETE') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const id = decodeURIComponent(del[1])
    const purge = url.searchParams.get('purge') === '1'
    if (purge) {
      const ok = store.purgeSession(user.id, id)
      store.audit(user.id, 'chat.purge', id, '', clientIp(req))
      json(req, res, 200, { ok })
      return
    }
    const result = store.softDeleteSession(user.id, id, readRetention(store))
    if (!result.ok) {
      fail(req, res, result.reason === 'not_found' ? 404 : 400, result.reason, '无法删除该会话')
      return
    }
    store.audit(user.id, 'chat.trash', id, '', clientIp(req))
    json(req, res, 200, { ok: true, deletedAt: result.deletedAt })
    return
  }

  const restore = url.pathname.match(/^\/web\/chats\/([^/]+)\/restore$/)
  if (restore && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const id = decodeURIComponent(restore[1])
    const result = store.restoreSession(user.id, id)
    if (!result.ok) {
      fail(req, res, result.reason === 'not_found' ? 404 : 400, result.reason, '无法恢复该会话')
      return
    }
    store.audit(user.id, 'chat.restore', id, '', clientIp(req))
    json(req, res, 200, { ok: true, rev: result.rev })
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/** 设备管理：列出已同步设备，可撤销某设备的全部令牌 */
const deviceRoutes = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const user = auth.user

  if (url.pathname === '/web/devices' && req.method === 'GET') {
    json(req, res, 200, {
      devices: store.listDevices(user.id).map((row) => ({
        device: row.device,
        lastSeen: row.last_seen,
        createdAt: row.created_at,
        tokenCount: row.token_count,
        revoked: row.revoked_count >= row.token_count,
      })),
    })
    return
  }

  const match = url.pathname.match(/^\/web\/devices\/([^/]+)$/)
  if (match && req.method === 'DELETE') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const device = decodeURIComponent(match[1])
    if (device === 'webui') {
      fail(req, res, 400, 'webui_token_protected', 'WebUI 会话不受设备管理控制')
      return
    }
    const count = store.revokeByDevice(user.id, device)
    store.audit(user.id, 'device.revoke', device, `${count} 个令牌`, clientIp(req))
    json(req, res, 200, { ok: true, revoked: count })
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* ------------------------------------------------------------------ 同步 */

const syncRoutes = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const user = auth.user

  // 批量导出：一页多条会话 + 附件票据，游标续传
  if (url.pathname === '/api/v1/sync/export' && req.method === 'GET') {
    await handleSyncExport(req, res, url, ctx, auth)
    return
  }

  if (url.pathname === '/api/v1/sync/state') {
    json(req, res, 200, {
      ...store.stats(user.id),
      serverTime: Date.now(),
      version: config.version,
      limits: { batch: config.limits.batch, changesPage: config.limits.changesPage },
    })
    return
  }

  /**
   * 索引同步：只返回侧边栏需要的摘要（标题/时间/rev），不含消息正文。
   * 一次给全，不分页——客户端拿到列表后按需 GET /api/v1/sync/sessions/:id 拉正文。
   * 1471 条约 200KB，远小于逐条约全文。
   */
  if (url.pathname === '/api/v1/sync/index') {
    const rows = store.listSessionIndex(user.id)
    json(req, res, 200, {
      total: rows.length,
      serverTime: Date.now(),
      cursor: store.cursorOf(user.id),
      sessions: rows.map((row) => ({
        id: row.id,
        title: row.title || '',
        rev: row.rev,
        updatedAt: row.updated_at,
        deleted: Boolean(row.deleted),
        size: row.size,
        // 置顶标记：客户端据此把会话固定在最前，且不受后续 updatedAt 影响
        pinned: Boolean(row.pinned),
      })),
    })
    return
  }

  /**
   * 服务端搜索：标题 + 正文。
   *
   * 正文不只看 content / blocks[].text——思考过程、联网搜索来源、工具参数、附件名都算。
   * 查询词按空白切分后要求全部命中（AND）；命中列表不截断，`truncated` 只表示
   * 「库里会话数超过单次扫描上限」，是一个诚实的信号。
   */
  if (url.pathname === '/api/v1/search') {
    const rawQuery = String(url.searchParams.get('q') ?? '').trim()
    if (!rawQuery) {
      fail(req, res, 400, 'invalid_request', '缺少查询词 q')
      return
    }
    const tokens = tokenizeQuery(rawQuery)
    if (!tokens.length) {
      fail(req, res, 400, 'invalid_request', '查询词不合法')
      return
    }
    const scope = url.searchParams.get('scope') === 'title' ? 'title' : 'all'
    const started = Date.now()
    const rows = store.sessionsForSearch(user.id, Number(readSetting(store, 'searchMaxScan')) || config.search.maxScan)
    const totalSessions = store.countSessions(user.id)
    const hits = []
    for (const row of rows) {
      const title = String(row.title || '')
      const lowerTitle = title.toLowerCase()
      // 标题已经包含全部查询词时不必再解压正文，省掉大部分「搜标题」场景的开销
      const titleOnly = tokens.every((token) => lowerTitle.includes(token))
      let text = ''
      if (scope === 'all' && !titleOnly) {
        // 缓存键必须带 userId：会话 id 由客户端提供，不同用户可能撞 id
        text = cachedSessionText(`${user.id}:${row.id}:${row.rev}`, () =>
          collectSessionText(store.sessionPayload(row)?.payload)
        )
      }
      const matched = matchSession({ title, text }, tokens)
      if (!matched) continue
      hits.push({
        id: row.id,
        title,
        updatedAt: row.updated_at,
        matchIn: matched.matchIn,
        snippet: matched.snippet,
      })
    }
    json(req, res, 200, {
      query: rawQuery,
      tokens,
      total: hits.length,
      scanned: rows.length,
      // 只有真的还有更老的会话没扫到才为 true
      truncated: rows.length < totalSessions,
      ms: Date.now() - started,
      hits,
    })
    return
  }

  if (url.pathname === '/api/v1/sync/changes') {
    const since = Math.max(0, Number(url.searchParams.get('since') ?? 0) || 0)
    const limit = Math.min(
      config.limits.changesPage,
      Math.max(1, Number(url.searchParams.get('limit') ?? config.limits.changesPage) || config.limits.changesPage)
    )
    const rows = store.changesSince(user.id, since, limit)
    const max = store.cursorOf(user.id)
    const last = rows.length ? rows[rows.length - 1].seq : since
    const hasMore = rows.length >= limit && last < max
    const nextCursor = hasMore ? last : max
    // 读 changes 不等于客户端已应用：游标只能由 /api/v1/sync/ack 在客户端落盘后显式推进。
    // 否则「拿到但还没写盘就崩溃」的设备会被服务器误判为已确认，过期流水可能被提前清理。
    json(req, res, 200, {
      // 分页未取完时把游标停在最后一条，下一次从这里继续，避免丢变更
      cursor: nextCursor,
      hasMore,
      changes: rows.map((row) => ({
        seq: row.seq,
        id: row.session_id,
        rev: row.rev,
        updatedAt: row.updated_at,
        deleted: Boolean(row.deleted),
      })),
    })
    return
  }

  /**
   * 会话变更推送（SSE）。
   *
   * 客户端连上后，任何设备写入本用户的会话都会立刻收到一条 event: change，
   * 带上 sessionId / rev / updatedAt / deleted，客户端据此做增量拉取。
   * 只推「有变化」这个事实与最小元数据，不推正文——正文走既有的增量同步接口。
   */
  if (url.pathname === '/api/v1/sync/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // 明确告知代理不要缓冲，否则事件会被攒住（Nginx 认这个头）
      'X-Accel-Buffering': 'no',
    })
    res.write(': connected\n\n')
    if (typeof res.flushHeaders === 'function') res.flushHeaders()

    const send = (event) => {
      if (res.writableEnded) return
      res.write(`event: change\ndata: ${JSON.stringify(event)}\n\n`)
    }
    // 只推本用户的；其他用户的事件直接忽略
    const selfTokenId = String(auth.tokenRow?.id ?? '')
    const unsubscribe = store.onChange((event) => {
      if (event.userId !== auth.user.id) return
      /**
       * 发送方自己不需要这条通知：它刚提交完，本地已经有最新数据，
       * 再推一条只会触发一次无意义的重新拉取（长对话时尤其明显）。
       * origin 为空表示服务端产生（抄写/导入），那种情况所有设备都要知道。
       */
      if (event.origin && selfTokenId && event.origin === selfTokenId) return
      send({
        id: event.sessionId,
        rev: event.rev,
        updatedAt: event.updatedAt,
        deleted: event.deleted,
        cursor: store.cursorOf(auth.user.id),
      })
    })
    // 心跳：防止中间代理按空闲超时断链
    const heartbeat = setInterval(() => {
      if (res.writableEnded) return
      res.write(': ping\n\n')
    }, 25000)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()

    const cleanup = () => {
      clearInterval(heartbeat)
      unsubscribe()
    }
    req.on('close', cleanup)
    req.on('error', cleanup)
    res.on('close', cleanup)
    return
  }

  if (url.pathname === '/api/v1/sync/ack' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.auth)
    store.ackCursor(user.id, auth.tokenRow.id, body.cursor)
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === '/api/v1/sync/sessions' && req.method === 'GET') {
    const limit = Number(url.searchParams.get('limit') ?? 200) || 200
    const offset = Number(url.searchParams.get('offset') ?? 0) || 0
    json(req, res, 200, {
      sessions: store.listSessions(user.id, { limit, offset }).map((row) => ({
        id: row.id,
        rev: row.rev,
        updatedAt: row.updated_at,
        deleted: Boolean(row.deleted),
        size: row.size,
      })),
    })
    return
  }

  const match = url.pathname.match(/^\/api\/v1\/sync\/sessions\/([^/]+)$/)
  if (match) {
    const id = decodeURIComponent(match[1])
    if (!id || id.length > 200) {
      fail(req, res, 400, 'invalid_request', '会话 id 不合法')
      return
    }
    if (req.method === 'GET') {
      const row = store.getSession(user.id, id)
      json(req, res, row ? 200 : 404, row ? sessionView(store, row) : { error: 'not found', code: 'not_found' })
      return
    }
    if (req.method === 'PUT' || req.method === 'PATCH') {
      const body = await readJson(req, config.maxBody.sync)
      if (!body.deleted && body.payload !== undefined && body.payload !== null) {
        const size = Buffer.byteLength(JSON.stringify(body.payload))
        if (size > config.sync.maxPayload) {
          fail(req, res, 413, 'payload_too_large', `单会话超过上限（${config.sync.maxPayload} 字节）`)
          return
        }
      }
      const result = store.upsertSession(user.id, id, {
        baseRev: Number(body.baseRev ?? 0),
        updatedAt: body.updatedAt,
        deleted: Boolean(body.deleted),
        payload: body.deleted ? null : (body.payload ?? null),
      }, auth.tokenRow?.id)
      if (result.conflict) {
        json(req, res, 409, {
          error: 'conflict',
          code: 'conflict',
          current: result.current ? sessionView(store, result.current) : null,
        })
        return
      }
      json(req, res, 200, { id, rev: result.rev, updatedAt: result.updatedAt })
      return
    }
    if (req.method === 'DELETE') {
      const body = await readJson(req, config.maxBody.auth)
      const result = store.upsertSession(user.id, id, {
        baseRev: Number(body.baseRev ?? 0),
        updatedAt: Date.now(),
        deleted: true,
        payload: null,
      }, auth.tokenRow?.id)
      if (result.conflict) {
        json(req, res, 409, {
          error: 'conflict',
          code: 'conflict',
          current: result.current ? sessionView(store, result.current) : null,
        })
        return
      }
      json(req, res, 200, { id, rev: result.rev })
      return
    }
    fail(req, res, 405, 'method_not_allowed', '不支持的方法')
    return
  }

  if (url.pathname === '/api/v1/sync/batch' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.sync)
    const items = Array.isArray(body.items) ? body.items : []
    if (items.length > config.limits.batch) {
      fail(req, res, 400, 'batch_too_large', `单批最多 ${config.limits.batch} 条`)
      return
    }
    json(req, res, 200, store.batchUpsert(user.id, items, auth.tokenRow?.id))
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* --------------------------------------------------------------- 上游配置 */

const upstreamRoutes = async (req, res, url, ctx, auth) => {
  const { store } = ctx

  if (url.pathname === '/api/v1/upstreams' && req.method === 'GET') {
    // 上游配置是管理员域：普通用户走默认代理即可，不应枚举内部上游名称/baseUrl。
    if (!guardAdmin(req, res, auth)) return
    json(req, res, 200, {
      upstreams: store.listUpstreams().map(upstreamView),
      env: { baseUrl: config.upstream, hasKey: Boolean(config.upstreamKey) },
    })
    return
  }

  /**
   * 统一上游视图：DSH 账号 + API 上游，按优先级合并排序。
   * 「已配置的上游 API」页面用它展示，用户不需要区分底层类型。
   */
  if (url.pathname === '/api/v1/upstreams/all' && req.method === 'GET') {
    if (!guardAdmin(req, res, auth)) return
    const rows = store.listAllUpstreams(auth.user.id)
    const dsAccounts = new Map(store.listDsWebAccounts(auth.user.id).map((acc) => [acc.id, acc]))
    json(req, res, 200, {
      upstreams: rows.map((row) => {
        const money = row.source === 'dsh'
          ? dshBalanceInfo(row)
          : row.kind === 'dsweb'
          ? { balance: null, currency: '', checkedAt: 0, error: '', wallets: [] }
          : {
              balance: asMoney(row.balance),
              currency: String(row.balance_currency || '').toUpperCase(),
              checkedAt: Number(row.balance_checked_at) || 0,
              error: String(row.balance_error || ''),
              wallets: [],
            }
        const dsAccount = row.kind === 'dsweb' ? dsAccounts.get(String(row.id).replace(/^dsweb_/, '')) : null
        return {
          id: row.id,
          name: row.name,
          source: row.kind === 'dsweb' ? 'dsweb' : row.source,
          kind: row.kind || 'deepseek',
          accountId: dsAccount?.id ?? '',
          account: dsAccount?.account ?? '',
          limitedUntil: Number(dsAccount?.limited_until) || 0,
          limitedReason: dsAccount?.limited_reason ?? '',
          priority: Number(row.priority ?? 100),
          minBalance: Number(row.min_balance ?? 0),
          models: parseModels(row.models),
          protocol: row.protocol || 'openai',
          // DSH 账号：显式停用，或状态已失效
          enabled: row.source === 'dsh'
            ? (!row.disabled && !['expired', 'error', 'invalid', 'revoked'].includes(String(row.status || '')))
            : Boolean(row.enabled),
          isDefault: Boolean(row.is_default),
          baseUrl: row.base_url || '',
          status: row.status || '',
          hasKey: row.has_key === undefined ? undefined : Boolean(row.has_key),
          ...(money.balance === null || money.balance === undefined ? {} : { balance: money.balance }),
          balanceCurrency: money.currency || '',
          balanceCheckedAt: money.checkedAt || 0,
          balanceError: money.error || '',
          wallets: money.wallets || [],
        }
      }),
      policy: '按优先级从上到下调用；余额低于阈值时跳过（API 上游需先刷新余额缓存）',
    })
    return
  }

  /** 连通性检测：单个 / 全部（串行，避免同时打满上游） */
  if (url.pathname === '/api/v1/upstreams/probe' && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const body = await readJson(req, config.maxBody.json)
    const id = String(body?.id ?? '').trim()
    if (!id) {
      fail(req, res, 400, 'invalid_request', '缺少要检测的来源')
      return
    }
    const result = await probeTarget(store, auth.user.id, id)
    json(req, res, 200, { result })
    return
  }

  if (url.pathname === '/api/v1/upstreams/probe-all' && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const blocks = store.listAllUpstreams(auth.user.id)
    const queue = blocks.map((row) => (row.source === 'dsh' ? 'dsh:' + row.id : row.id))
    const results = []
    // 并发 3：串行会让 4 个来源等上 30 秒，全并发又容易触发上游风控
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length) {
        const id = queue.shift()
        results.push(await probeTarget(store, auth.user.id, id))
      }
    })
    await Promise.all(workers)
    json(req, res, 200, {
      results,
      ok: results.filter((item) => item.ok).length,
      failed: results.filter((item) => !item.ok).length,
    })
    return
  }

  /** 调整优先级 / 余额阈值 */
  const upPriority = /^\/api\/v1\/upstreams\/(dsh|api)\/([^/]+)\/priority$/.exec(url.pathname)
  if (upPriority && req.method === 'PATCH') {
    if (!guardAdmin(req, res, auth)) return
    const body = await readJson(req, config.maxBody.json)
    const ok = store.setUpstreamPriority(upPriority[1], decodeURIComponent(upPriority[2]), auth.user.id, {
      priority: body.priority,
      minBalance: body.minBalance,
    })
    if (!ok) {
      fail(req, res, 404, 'not_found', '上游不存在')
      return
    }
    store.audit(auth.user.id, 'upstream.priority', upPriority[2], JSON.stringify(body).slice(0, 80), clientIp(req))
    json(req, res, 200, { ok: true })
    return
  }

  /** 删除上游（含 DS 网页账号）；改名/启停/Key 等更新统一走下面的完整 PATCH/PUT 实现，避免两处分叉 */
  const upSingle = /^\/api\/v1\/upstreams\/([^/]+)$/.exec(url.pathname)
  if (upSingle && req.method === 'DELETE') {
    if (!guardAdmin(req, res, auth)) return
    const id = decodeURIComponent(upSingle[1])
    const current = store.getUpstream(id)
    const removed = current?.kind === 'dsweb'
      ? store.deleteDsWebAccount(auth.user.id, String(id).replace(/^dsweb_/, ''))
      : store.deleteUpstream(id)
    if (!removed) {
      fail(req, res, 404, 'not_found', '上游不存在')
      return
    }
    store.audit(auth.user.id, 'upstream.delete', id, current?.name ?? '', clientIp(req))
    json(req, res, 200, { ok: true })
    return
  }

  /** 主动查询 API 上游余额（DeepSeek /user/balance），结果缓存后供阈值跳过使用 */
  const upBalance = /^\/api\/v1\/upstreams\/([^/]+)\/balance$/.exec(url.pathname)
  if (upBalance && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const id = decodeURIComponent(upBalance[1])
    const row = store.getUpstream(id)
    if (!row) {
      fail(req, res, 404, 'not_found', '上游不存在')
      return
    }
    // 余额是账号级数据：只用该上游自己保存的 Key，不回退到全局 RELAY_UPSTREAM_KEY，避免把默认 Key 发到别的 Base URL。
    const key = store.decryptUpstreamKey(row)
    if (!key) {
      store.setUpstreamBalance(row.id, { error: '未配置 API Key' })
      fail(req, res, 400, 'no_key', '该上游没有 API Key，无法查询余额')
      return
    }
    try {
      await assertSafeUpstream(row.base_url)
      const money = await checkUpstreamBalance(store, row)
      store.audit(auth.user.id, 'upstream.balance', row.id, `${money.currency} ${money.balance}`, clientIp(req))
      json(req, res, 200, { ok: true, balance: money.balance, currency: money.currency, checkedAt: Date.now() })
      return
    } catch (error) {
      store.setUpstreamBalance(row.id, { error: error.message })
      const status = error.status ?? (error instanceof HttpError ? error.status : 502)
      fail(req, res, status, error.code || 'upstream_error', error.message)
      return
    }
  }

  /** 官方 API 余额刷新设置（定时 / 调用后） */
  if (url.pathname === '/api/v1/upstreams/refresh-settings') {
    if (!guardAdmin(req, res, auth)) return
    if (req.method === 'GET') {
      json(req, res, 200, { settings: readUpstreamRefresh(store) })
      return
    }
    if (req.method === 'PUT') {
      const body = await readJson(req, config.maxBody.json)
      const settings = writeUpstreamRefresh(store, body ?? {})
      store.audit(auth.user.id, 'upstream.refresh_settings', '', JSON.stringify(settings), clientIp(req))
      json(req, res, 200, { settings })
      return
    }
  }

  /** 立即刷新全部官方 API 余额 */
  if (url.pathname === '/api/v1/upstreams/balance/refresh-all' && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const result = await refreshAllUpstreams(store)
    store.audit(auth.user.id, 'upstream.balance_all', '', `${result.ok}/${result.total}`, clientIp(req))
    json(req, res, 200, result)
    return
  }

  if (url.pathname === '/api/v1/upstreams' && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const body = await readJson(req, config.maxBody.json)
    const name = String(body.name ?? '').trim()
    const baseUrl = String(body.baseUrl ?? '').trim().replace(/\/+$/, '')
    if (!/^[\w.\-\u4e00-\u9fa5 ]{1,40}$/.test(name)) {
      fail(req, res, 400, 'invalid_name', '名称 1-40 位，只能包含文字、数字、点、横线、空格')
      return
    }
    if (store.getUpstream(name)) {
      fail(req, res, 409, 'name_taken', '名称已存在')
      return
    }
    await assertSafeUpstream(baseUrl)
    const id = store.createUpstream({
      name,
      baseUrl,
      kind: ['deepseek', 'api', 'thirdparty'].includes(String(body.kind ?? '')) ? String(body.kind) : 'api',
      models: Array.isArray(body.models) ? body.models.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, 80)).filter(Boolean) : [],
      protocol: body.protocol === 'anthropic' ? 'anthropic' : 'openai',
      apiKey: String(body.apiKey ?? '').trim(),
      isDefault: Boolean(body.isDefault) || store.listUpstreams().length === 0,
    })
    store.audit(auth.user.id, 'upstream.create', id, name, clientIp(req))
    json(req, res, 201, { upstream: upstreamView(store.getUpstream(id)) })
    return
  }

  /**
   * 来源编排：四列（chat/files/search/speech）+ DS 独立路线（dsLane）。
   * - chat 列按「积木 + 模型」去重，同一块积木的不同模型可以多次放入；
   * - 其余三列每个积木只能出现一次（没有模型维度）；
   * - DS 账号不进四列，走 dsLane（可放 DS 账号积木与语音服务积木）。
   */
  if (url.pathname === '/api/v1/upstreams/routes') {
    if (!guardAdmin(req, res, auth)) return
    if (req.method === 'GET') {
      json(req, res, 200, {
        routes: store.listUpstreamRoutes(auth.user.id),
        dsLane: store.getUpstreamDsLane(auth.user.id),
      })
      return
    }
    if (req.method === 'PUT') {
      const body = await readJson(req, config.maxBody.json)
      const input = body?.routes && typeof body.routes === 'object' ? body.routes : {}
      const dshIds = new Set(store.listDsh(auth.user.id).map((row) => row.id))
      const upstreams = store.listUpstreams()
      const upstreamIds = new Set(upstreams.map((row) => row.id))
      const byId = new Map(upstreams.map((row) => [row.id, row]))
      const kindOf = (id) => {
        if (id.startsWith('dsh:')) return 'deepseek'
        return String(byId.get(id)?.kind ?? '')
      }
      const routes = {}
      for (const capability of ['chat', 'files', 'search', 'speech']) {
        const list = Array.isArray(input[capability]) ? input[capability] : []
        const seen = new Set()
        routes[capability] = []
        for (const raw of list) {
          const id = (typeof raw === 'string' ? raw : String(raw?.id ?? '')).slice(0, 80)
          if (!id) continue
          // DS 网页账号走独立路线，任何一列都不接受
          if (id === 'dsweb' || id.startsWith('dsweb_')) continue
          if (id.startsWith('dsh:')) {
            if (!dshIds.has(id.slice(4))) continue
          } else if (!upstreamIds.has(id)) {
            continue
          }
          const kind = kindOf(id)
          // 第三方只承接文字聊天：放进其它列不会生效，直接拒绝，避免配置看起来成立
          if (kind === 'thirdparty' && capability !== 'chat') continue
          let model = (typeof raw === 'string' ? '' : String(raw?.model ?? '')).slice(0, 100)
          // 非聊天列没有模型维度；同一积木在同一列只能出现一次
          if (capability !== 'chat') model = ''
          // 空 model 表示「默认模型」，归一到该积木的首个模型后再去重
          const block = id.startsWith('dsh:') ? null : byId.get(id)
          const defaultName = block ? modelsOfBlock(block)[0] || 'DeepSeek-Flash' : 'DeepSeek-Flash'
          const dedupKey = capability === 'chat'
            ? id + '\u0000' + canonicalModel(model || defaultName)
            : id
          if (seen.has(dedupKey)) continue
          seen.add(dedupKey)
          routes[capability].push({ id, model })
          if (routes[capability].length >= 50) break
        }
      }
      store.saveUpstreamRoutes(auth.user.id, routes)

      // DS 独立路线：DS 账号积木 + 语音服务积木，顺序即调用顺序
      let dsLane = store.getUpstreamDsLane(auth.user.id)
      if (Array.isArray(body?.dsLane)) {
        const dsIds = new Set(upstreams.filter((row) => row.kind === 'dsweb').map((row) => row.id))
        const clean = []
        for (const raw of body.dsLane) {
          const id = String((raw && typeof raw === 'object' ? raw.id : raw) ?? '').slice(0, 80)
          if (!id || clean.includes(id)) continue
          if (dsIds.has(id)) {
            clean.push(id)
          } else if (id.startsWith('dsh:')) {
            if (!dshIds.has(id.slice(4))) continue
            clean.push(id)
          } else if (byId.has(id) && byId.get(id).kind !== 'thirdparty') {
            // 语音服务积木：第三方只有文字聊天，不参与
            clean.push(id)
          }
          if (clean.length >= 50) break
        }
        dsLane = store.saveUpstreamDsLane(auth.user.id, clean)
      }
      store.audit(auth.user.id, 'upstream.routes', '', JSON.stringify(Object.fromEntries(
        Object.entries(routes).map(([key, list]) => [key, list.length])
      )), clientIp(req))
      json(req, res, 200, {
        routes,
        dsLane,
      })
      return
    }
  }

  const match = url.pathname.match(/^\/api\/v1\/upstreams\/([^/]+)(?:\/(test))?$/)
  if (match) {
    const id = decodeURIComponent(match[1])
    const row = store.getUpstream(id)
    if (!row) {
      fail(req, res, 404, 'not_found', '上游不存在')
      return
    }
    if (match[2] === 'test' && req.method === 'POST') {
      const body = await readJson(req, config.maxBody.auth)
      const key = String(body.apiKey ?? '').trim() || store.decryptUpstreamKey(row) || config.upstreamKey
      const started = Date.now()
      try {
        await assertSafeUpstream(row.base_url)
        const response = await fetch(`${row.base_url.replace(/\/+$/, '')}/models`, {
          method: 'GET',
          headers: key ? { authorization: `Bearer ${key}`, 'x-api-key': key } : {},
          signal: AbortSignal.timeout(8000),
        })
        const text = await response.text()
        let hint = ''
        try {
          const parsed = JSON.parse(text)
          hint = Array.isArray(parsed?.data) ? `${parsed.data.length} 个模型` : ''
        } catch {
          hint = text.slice(0, 120)
        }
        json(req, res, 200, {
          ok: response.ok,
          status: response.status,
          ms: Date.now() - started,
          hint,
          hasKey: Boolean(key),
        })
      } catch (error) {
        json(req, res, 200, {
          ok: false,
          status: 0,
          ms: Date.now() - started,
          hint: error.message,
          hasKey: Boolean(key),
        })
      }
      return
    }
    if (req.method === 'PATCH' || req.method === 'PUT') {
      if (!guardAdmin(req, res, auth)) return
      const body = await readJson(req, config.maxBody.json)
      const patch = {}
      if (body.name !== undefined) {
        const name = String(body.name).trim().slice(0, 40)
        if (!/^[\w.\-\u4e00-\u9fa5 ]{1,40}$/.test(name)) {
          fail(req, res, 400, 'invalid_name', '名称不合法')
          return
        }
        const other = store.getUpstream(name)
        if (other && other.id !== id) {
          fail(req, res, 409, 'name_taken', '名称已存在')
          return
        }
        patch.name = name
      }
      if (body.baseUrl !== undefined) {
        const baseUrl = String(body.baseUrl).trim().replace(/\/+$/, '')
        await assertSafeUpstream(baseUrl)
        patch.baseUrl = baseUrl
      }
      if (body.kind !== undefined) patch.kind = String(body.kind).slice(0, 20)
      if (body.enabled !== undefined) patch.enabled = Boolean(body.enabled)
      if (body.isDefault !== undefined) patch.isDefault = Boolean(body.isDefault)
      if (body.models !== undefined) {
        patch.models = Array.isArray(body.models)
          ? body.models.filter((x) => typeof x === 'string').map((x) => x.trim().slice(0, 80)).filter(Boolean)
          : []
      }
      if (body.protocol !== undefined) patch.protocol = body.protocol === 'anthropic' ? 'anthropic' : 'openai'
      if (body.apiKey !== undefined) patch.apiKey = String(body.apiKey).trim()
      const updated = store.updateUpstream(id, patch)
      if (!updated) {
        fail(req, res, 404, 'not_found', '上游不存在')
        return
      }
      if (row.kind === 'dsweb' && patch.name) {
        // DS 网页上游的名字就是账号备注，两边保持一致
        store.updateDsWebAccount(auth.user.id, String(id).replace(/^dsweb_/, ''), { label: patch.name })
      }
      store.audit(auth.user.id, 'upstream.update', id, JSON.stringify(patch).slice(0, 80), clientIp(req))
      // 兼容旧客户端：PATCH 的响应要带回更新后的上游视图
      json(req, res, 200, { ok: true, upstream: upstreamView(store.getUpstream(id)) })
      return
    }
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* ---------------------------------------------------------------- DSH 账号 */

const dshRoutes = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const user = auth.user

  if (url.pathname === '/api/v1/dsh/refresh-settings') {
    if (!guardAdmin(req, res, auth)) return
    if (req.method === 'GET') {
      json(req, res, 200, { settings: readDshRefresh(store) })
      return
    }
    if (req.method === 'PUT') {
      const body = await readJson(req, config.maxBody.json)
      const settings = writeDshRefresh(store, body ?? {})
      store.audit(auth.user.id, 'dsh.refresh_settings', '', JSON.stringify(settings), clientIp(req))
      json(req, res, 200, { settings })
      return
    }
  }

  if (url.pathname === '/api/v1/dsh/accounts' && req.method === 'GET') {
    json(req, res, 200, { accounts: store.listDsh(user.id).map(accountView) })
    return
  }

  if (url.pathname === '/api/v1/dsh/accounts' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json)
    const account = await importAccount(store, user.id, { name: body.name, token: body.token })
    json(req, res, 201, { account })
    return
  }

  if (url.pathname === '/api/v1/dsh/login' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.auth)
    const result = await startLogin(user.id, { deviceId: body.deviceId })
    json(req, res, 200, result)
    return
  }

  const loginMatch = url.pathname.match(/^\/api\/v1\/dsh\/login\/([^/]+)(?:\/(complete|cancel))?$/)
  if (loginMatch) {
    const loginId = decodeURIComponent(loginMatch[1])
    if (loginMatch[2] === 'cancel' && req.method === 'POST') {
      cancelLogin(loginId)
      json(req, res, 200, { ok: true })
      return
    }
    if (loginMatch[2] === 'complete' && req.method === 'POST') {
      const body = await readJson(req, config.maxBody.auth)
      const state = String(body.state ?? '')
      const result = await completeLogin(store, { state, code: String(body.code ?? ''), loginId })
      json(req, res, 200, result)
      return
    }
    if (req.method === 'GET') {
      json(req, res, 200, pollLogin(loginId))
      return
    }
  }

  const match = url.pathname.match(/^\/api\/v1\/dsh\/accounts\/([^/]+)(?:\/(refresh))?$/)
  if (match) {
    const id = decodeURIComponent(match[1])
    if (match[2] === 'refresh' && req.method === 'POST') {
      const account = await refreshAccount(store, user.id, id)
      json(req, res, 200, { account })
      return
    }
    if (req.method === 'PATCH' || req.method === 'PUT') {
      const body = await readJson(req, config.maxBody.auth)
      const patch = {}
      if (body.name !== undefined) patch.name = String(body.name).trim().slice(0, 60)
      if (body.isDefault !== undefined) patch.isDefault = Boolean(body.isDefault)
      if (body.disabled !== undefined) patch.disabled = Boolean(body.disabled)
      store.updateDsh(user.id, id, patch)
      store.audit(user.id, 'dsh.update', id, '', clientIp(req))
      json(req, res, 200, { account: accountView(store.getDsh(user.id, id)) })
      return
    }
    if (req.method === 'DELETE') {
      store.deleteDsh(user.id, id)
      store.audit(user.id, 'dsh.delete', id, '', clientIp(req))
      json(req, res, 200, { ok: true })
      return
    }
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* --------------------------------------------------------------- 备份管理 */

/** 下载文件名：去掉控制字符与引号，ASCII 兜底 + RFC 5987，避免响应头被污染 */
const safeFilename = (name, fallback = 'file') => {
  const clean = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/"']/g, '_')
    .trim()
    .slice(0, 120)
  if (!clean) return fallback
  return clean
}

const dispositionOf = (prefix, name) => {
  const clean = safeFilename(name)
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_')
  return `${prefix}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}

const backupRoutes = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  if (!guardAdmin(req, res, auth)) return

  if (url.pathname === '/api/v1/backups' && req.method === 'GET') {
    const backups = store.listBackups()
    const policy = store.getBackupPolicy()
    json(req, res, 200, {
      backups,
      latest: backups[0] ?? null,
      autoLatest: backups.find((item) => !item.manual) ?? null,
      // 附件原件的备份统计（增量镜像在 backups/blobs）
      blobs: store.blobBackupInfo?.() ?? null,
      policy: {
        dir: store.backupDir(),
        enabled: policy.enabled,
        intervalHours: policy.intervalHours,
        keep: policy.keep,
        auto: policy.enabled,
      },
    })
    return
  }

  // 手动备份：不受自动保留份数限制，也不会被自动清理
  if (url.pathname === '/api/v1/backups' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json).catch(() => ({}))
    const backup = store.backupManual(body?.label ?? '')
    let blobs = null
    try { blobs = store.backupBlobs() } catch (error) { log.warn('backup.blobs_failed', { message: error.message }) }
    store.audit(auth.user.id, 'backup.create', backup.name, `${backup.size} bytes`, clientIp(req))
    json(req, res, 201, { ok: true, backup, blobs })
    return
  }

  // 兼容旧按钮：立即执行一次自动备份并清理超出份数的自动备份
  if (url.pathname === '/api/v1/backups/prune' && req.method === 'POST') {
    const removed = store.pruneAutoBackups(store.getBackupPolicy().keep)
    store.audit(auth.user.id, 'backup.prune', removed.join(','), '', clientIp(req))
    json(req, res, 200, { ok: true, removed })
    return
  }

  if (url.pathname === '/api/v1/backups/policy' && req.method === 'GET') {
    json(req, res, 200, { policy: store.getBackupPolicy() })
    return
  }

  if (url.pathname === '/api/v1/backups/policy' && req.method === 'PUT') {
    const body = await readJson(req, config.maxBody.json)
    const policy = store.setBackupPolicy(body || {})
    store.audit(auth.user.id, 'backup.policy', '', JSON.stringify(policy).slice(0, 80), clientIp(req))
    json(req, res, 200, { policy })
    return
  }

  const match = url.pathname.match(/^\/api\/v1\/backups\/([^/]+)(?:\/(download|verify|restore))?$/)
  if (!match) {
    fail(req, res, 404, 'not_found', '接口不存在')
    return
  }
  const name = decodeURIComponent(match[1])

  if (match[2] === 'download' && req.method === 'GET') {
    const file = store.backupFile(name)
    res.writeHead(200, {
      'Content-Type': 'application/vnd.sqlite3',
      'Content-Disposition': dispositionOf('attachment', file.name),
      'Content-Length': file.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    const stream = createReadStream(file.path)
    stream.on('error', () => res.destroy())
    stream.pipe(res)
    return
  }

  if (match[2] === 'verify' && req.method === 'POST') {
    const started = Date.now()
    const integrity = store.verifyBackup(name)
    const ok = integrity === 'ok'
    store.audit(auth.user.id, 'backup.verify', name, integrity, clientIp(req))
    json(req, res, 200, { ok, integrity, ms: Date.now() - started })
    return
  }

  // 热加载：先校验，再把当前库另存一份，然后交给重启流程替换数据库文件
  if (match[2] === 'restore' && req.method === 'POST') {
    const file = store.backupFile(name)
    const integrity = store.verifyBackup(name)
    if (integrity !== 'ok') {
      fail(req, res, 400, 'backup_corrupt', `备份文件完整性检查未通过：${integrity}`)
      return
    }
    json(req, res, 200, {
      ok: true,
      restarting: true,
      hint: '正在恢复并在完成后自动重启，期间服务会中断数秒',
    })
    store.audit(auth.user.id, 'backup.restore', name, '', clientIp(req))
    const pre = path.join(config.backup.dir, `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`)
    setTimeout(() => {
      try { store.close() } catch { /* 已关闭 */ }
      relaunch({ restoreFrom: file.path, snapshot: pre })
    }, 400)
    return
  }

  if (req.method === 'PATCH') {
    const body = await readJson(req, config.maxBody.json)
    const renamed = store.renameBackup(name, body?.label ?? '')
    store.audit(auth.user.id, 'backup.rename', name, String(body?.label ?? '').slice(0, 60), clientIp(req))
    json(req, res, 200, { ok: true, backup: renamed })
    return
  }

  if (req.method === 'DELETE') {
    store.deleteBackup(name)
    store.audit(auth.user.id, 'backup.delete', name, '', clientIp(req))
    json(req, res, 200, { ok: true })
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* ------------------------------------------------------------------ WebUI */

/**
 * 对外协议以「本次请求的实际情况」为准：本地 TLS，或上游（隧道/反代）声明了
 * X-Forwarded-Proto=https。
 *
 * 刻意**不**用 publicOrigin 兜底：那是配置声明，不是事实。如果隧道漏传这个头，
 * 用配置兜底会让界面显示 HTTPS，把「配置有问题」掩盖掉。宁可显示 HTTP 提示去修。
 */
const requestIsSecure = (req) => secure || isSecureRequest(req)

const webState = (store, auth, req) => ({
  version: config.version,
  secure: req ? requestIsSecure(req) : secure,
  name: store.getSetting('relayName', config.name),
  relayName: store.getSetting('relayName', config.name),
  publicOrigin: config.publicOrigin,
  dshRedirectUri: config.dshRedirectUri || `${config.publicOrigin || `http://127.0.0.1:${config.port}`}/oauth/callback`,
  user: {
    id: auth.user.id,
    username: auth.user.username,
    isAdmin: Boolean(auth.user.is_admin),
    displayName: resolveIdentity(store, auth.user.id).name,
    avatar: resolveIdentity(store, auth.user.id).avatar,
  },
  identity: resolveIdentity(store, auth.user.id),
  stats: store.stats(auth.user.id),
  usage: store.callStats(auth.user.id, 7),
  tokens: store.listTokens(auth.user.id).map(tokenView),
  upstreams: auth.user.is_admin ? store.listUpstreams().map(upstreamView) : [],
  dshAccounts: store.listDsh(auth.user.id).map(accountView),
  envUpstream: auth.user.is_admin ? { baseUrl: config.upstream, hasKey: Boolean(config.upstreamKey) } : null,
  backup: {
    dir: store.backupDir(),
    ...store.getBackupPolicy(),
  },
  httpsRedirectPort: config.httpsRedirectPort,
  capabilities: readCapabilities(store),
  capabilityLabels,
  retentionDays: readRetention(store),
  retentionOptions: RETENTION_DAYS,
  counts: {
    chats: store.countSessions(auth.user.id),
    trash: store.countSessions(auth.user.id, { trash: true }),
    devices: store.listDevices(auth.user.id).length,
  },
  limits: {
    batch: config.limits.batch,
    changesPage: config.limits.changesPage,
    dshAccounts: config.limits.dshAccounts,
  },
})

const webRoutes = async (req, res, url, ctx) => {
  const { store } = ctx

  // 页面与静态资源只读；TRACE/PUT 之类的方法一律拒绝，避免被当成通用文件服务器
  const readOnly = req.method === 'GET' || req.method === 'HEAD'

  if (url.pathname === '/' || url.pathname === '/index.html') {
    if (!readOnly) {
      fail(req, res, 405, 'method_not_allowed', '只支持 GET / HEAD')
      return
    }
    const n = nonce()
    sendHtml(req, res, 200, renderWebUi({ nonce: n }), n)
    return
  }

  /**
   * 内置前端静态资源（目前只有 KaTeX）。
   * 只认白名单扩展名，且 resolve 后必须仍在 public 目录内，防路径穿越。
   */
  if (url.pathname.startsWith('/vendor/')) {
    if (!readOnly) {
      fail(req, res, 405, 'method_not_allowed', '只支持 GET / HEAD')
      return
    }
    const rel = decodeURIComponent(url.pathname.slice('/vendor/'.length))
    if (!/^[A-Za-z0-9._\-/]+$/.test(rel) || rel.includes('..')) {
      fail(req, res, 400, 'invalid_path', '非法资源路径')
      return
    }
    const root = path.join(config.root, 'public', 'vendor')
    const full = path.resolve(root, rel)
    if (!full.startsWith(root + path.sep)) {
      fail(req, res, 400, 'invalid_path', '非法资源路径')
      return
    }
    const mime = rel.endsWith('.js')
      ? 'text/javascript; charset=utf-8'
      : rel.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : rel.endsWith('.woff2')
          ? 'font/woff2'
          : 'application/octet-stream'
    try {
      const body = readFileSync(full)
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': body.length,
        // 版本固定，长缓存；升级后文件名不变但内容变化由 ETag 兜底
        'Cache-Control': 'public, max-age=31536000, immutable',
      })
      res.end(body)
    } catch {
      fail(req, res, 404, 'not_found', '资源不存在')
    }
    return
  }

  // 前端运行时错误上报：匿名可写，只进日志，不落库
  if (url.pathname === '/web/client-error' && req.method === 'POST') {
    try {
      const body = await readJson(req, 32 * 1024)
      const message = String(body?.message ?? '').slice(0, 500)
      if (message) {
        log.warn('web.client_error', {
          kind: String(body?.kind ?? '').slice(0, 20),
          message,
          source: String(body?.source ?? '').slice(0, 200),
          line: Number(body?.line) || 0,
          col: Number(body?.col) || 0,
          page: String(body?.page ?? '').slice(0, 120),
          stack: String(body?.stack ?? '').slice(0, 800),
          ip: clientIp(req),
        })
      }
    } catch (error) {
      // 超大/畸形请求按真实状态码返回；其余格式问题仍然吞掉，避免客户端反复重试
      if (error?.status) {
        fail(req, res, error.status, error.code || 'bad_request', error.message)
        return
      }
    }
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === '/web/login' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.auth)
    const result = await login(req, res, store, {
      username: body.username,
      password: body.password,
      device: 'webui',
      days: 30,
      limiter: ctx.limiter,
      kind: 'session',
    })
    if (!result) return
    setSessionCookie(req, res, result.token, 30)
    json(req, res, 200, { ok: true, user: result.user, expiresAt: result.expiresAt })
    return
  }

  if (url.pathname === '/web/logout' && req.method === 'POST') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    store.revokeToken(auth.tokenRow.id, auth.user.id)
    clearSessionCookie(res)
    json(req, res, 200, { ok: true })
    return
  }

  const auth = requireAuth(req, res, store)
  if (!auth) return
  if (!takeApiBudget(req, res, ctx, auth)) return

  if (url.pathname === '/web/state') {
    json(req, res, 200, webState(store, auth, req))
    return
  }

  // 危险操作：清空当前账号的全部历史记录。必须放在 /web/chats 通配分支之前。
  if (url.pathname === '/web/chats/clear' && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const body = await readJson(req, config.maxBody.json)
    if (String(body?.confirm ?? '') !== 'CLEAR ALL') {
      fail(req, res, 400, 'confirm_required', '请输入 CLEAR ALL 作为二次确认')
      return
    }
    const removed = store.clearUserSessions(auth.user.id)
    const blobs = ctx.files ? ctx.files.pruneOrphanBlobs() : 0
    store.audit(
      auth.user.id,
      'chats.clear',
      `sessions=${removed.sessions} files=${removed.files} changes=${removed.changes} blobs=${blobs}`,
      '',
      clientIp(req)
    )
    log.warn('chats.cleared', { user: auth.user.id, ...removed, blobs })
    json(req, res, 200, { ok: true, ...removed, blobs })
    return
  }

  if (url.pathname.startsWith('/web/chats')) {
    await adminSessionRoutes(req, res, url, ctx, auth)
    return
  }

  if (url.pathname.startsWith('/web/devices')) {
    await deviceRoutes(req, res, url, ctx, auth)
    return
  }

  // 导入客户端导出的聊天记录（deepseek_data-*.zip）
  // 大包可能 200MB+，所以：流式落盘 → 只索引 → 后台跑 → 前端轮询进度
  if (url.pathname === '/web/import' && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const jobId = `imp_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const tmpDir = path.join(config.files.dir, 'tmp')
    const tmpPath = path.join(tmpDir, `${jobId}.zip`)
    try {
      mkdirSync(tmpDir, { recursive: true })
    } catch (error) {
      fail(req, res, 500, 'import_failed', `无法创建临时目录：${error?.message ?? error}`)
      return
    }

    let received = 0
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        received += chunk.length
        if (received > IMPORT_MAX_BYTES) {
          cb(Object.assign(new Error('归档超过上限'), { code: 'too_large' }))
          return
        }
        cb(null, chunk)
      },
    })
    try {
      await pipeline(req, counter, createWriteStream(tmpPath))
    } catch (error) {
      try {
        unlinkSync(tmpPath)
      } catch {
        /* 没写出来 */
      }
      if (error?.code === 'too_large') {
        fail(req, res, 413, 'payload_too_large', `归档超过 ${Math.round(IMPORT_MAX_BYTES / 1048576)}MB 上限`)
      } else {
        fail(req, res, 400, 'upload_failed', `上传中断：${error?.message ?? error}`)
      }
      return
    }
    if (!received) {
      try {
        unlinkSync(tmpPath)
      } catch {
        /* ignore */
      }
      fail(req, res, 400, 'empty_body', '请选择要导入的 zip 文件')
      return
    }

    // 只读中央目录建索引，很快；真正的解析放到后台任务
    let archive
    let total = 0
    // 归档里会出现哪些 id——清空时只给「不在其中」的会话写墓碑
    const incomingIds = new Set()
    try {
      archive = openZipFile(tmpPath)
      const entries = listSessionEntries(archive)
      total = entries.length
      if (!total) throw new Error('归档里没有 chat_sessions/*.json')
      for (const name of entries) {
        incomingIds.add(name.replace(/^chat_sessions\//, '').replace(/\.json$/, ''))
      }
    } catch (error) {
      try {
        archive?.close()
      } catch {
        /* ignore */
      }
      try {
        unlinkSync(tmpPath)
      } catch {
        /* ignore */
      }
      fail(req, res, 400, 'import_failed', error?.message ?? String(error))
      return
    }

    // 覆盖策略：URL 参数优先，否则用「更多设置」里的开关（默认开）
    const overwrite = url.searchParams.has('overwrite')
      ? url.searchParams.get('overwrite') === '1'
      : readSetting(store, 'importOverwrite') !== false
    // 图片始终导入（设置项已移除）
    const includeImages = true
    // 导入语义固定为「替换」：先清空再全量导入，不做增量合并
    const replace = url.searchParams.get('mode') !== 'merge'
    const job = {
      id: jobId,
      userId: auth.user.id,
      stage: 'importing',
      total,
      done: 0,
      imported: 0,
      skipped: 0,
      failed: 0,
      cleared: 0,
      images: 0,
      title: '',
      bytes: received,
      overwrite,
      includeImages,
      replace,
      errors: [],
      startedAt: Date.now(),
    }
    importJobs.set(jobId, job)

    // 替换模式需要先知道「导入前存在哪些会话」，导入后给不在归档里的会话补墓碑。
    // 不能先物理清空 sessions/changes：那会把 rev 归零、删掉墓碑，离线客户端重连后可能把旧会话重新推回来。
    const existingBefore = replace ? store.listSessionIndex(auth.user.id) : null

    void (async () => {
      try {
        if (replace) {
          // 只清文件索引；会话与同步流水保留，导入按同 id 覆盖 rev+1，缺失项导入后补 deleted=1。
          const clearedFiles = store.clearUserFiles(auth.user.id)
          job.cleared = 0
          job.filesCleared = clearedFiles.files
          log.warn('chat.import_replace_files_cleared', { user: auth.user.id, files: clearedFiles.files })
        }
        const result = await importArchive(archive, {
          store,
          files: ctx.files,
          userId: auth.user.id,
          includeImages,
          overwrite: replace ? true : overwrite,
          onProgress: (p) => {
            job.done = p.done
            job.total = p.total
            if (p.title) job.title = p.title
          },
        })
        if (replace && existingBefore) {
          let tombstoned = 0
          for (const row of existingBefore) {
            if (incomingIds.has(row.id) || row.deleted) continue
            const tombstone = store.upsertSession(auth.user.id, row.id, {
              baseRev: row.rev,
              updatedAt: Date.now(),
              deleted: true,
              payload: null,
            }, auth.tokenRow?.id)
            if (!tombstone?.conflict) tombstoned += 1
          }
          job.tombstones = tombstoned
          job.blobsPruned = ctx.files ? ctx.files.pruneOrphanBlobs() : 0
          log.warn('chat.import_replaced', {
            user: auth.user.id,
            imported: result.imported,
            tombstoned,
            filesCleared: job.filesCleared ?? 0,
            blobsPruned: job.blobsPruned ?? 0,
          })
        }
        Object.assign(job, result, { stage: 'done', done: total, finishedAt: Date.now() })
        store.audit(
          auth.user.id,
          'chat.import',
          `imported=${result.imported} skipped=${result.skipped} failed=${result.failed} images=${result.images}`,
          '',
          clientIp(req)
        )
        log.info('chat.import', {
          user: auth.user.id,
          imported: result.imported,
          skipped: result.skipped,
          failed: result.failed,
          images: result.images,
          bytes: received,
          ms: Date.now() - job.startedAt,
        })
      } catch (error) {
        job.stage = 'failed'
        job.error = error?.message ?? String(error)
        job.finishedAt = Date.now()
        log.warn('chat.import_failed', { message: job.error })
      } finally {
        try {
          archive.close()
        } catch {
          /* ignore */
        }
        try {
          unlinkSync(tmpPath)
        } catch {
          /* ignore */
        }
        const timer = setTimeout(() => importJobs.delete(jobId), 10 * 60 * 1000)
        if (typeof timer.unref === 'function') timer.unref()
      }
    })()

    json(req, res, 202, { ok: true, jobId, total, bytes: received })
    return
  }

  // 导入进度轮询
  const importJobMatch = /^\/web\/import\/([A-Za-z0-9_]+)$/.exec(url.pathname)
  if (importJobMatch && req.method === 'GET') {
    const job = importJobs.get(importJobMatch[1])
    if (!job || job.userId !== auth.user.id) {
      fail(req, res, 404, 'not_found', '导入任务不存在或已结束')
      return
    }
    json(req, res, 200, {
      ok: job.stage === 'done',
      jobId: job.id,
      stage: job.stage,
      done: job.done,
      total: job.total,
      imported: job.imported,
      skipped: job.skipped,
      failed: job.failed,
      images: job.images,
      cleared: job.cleared ?? 0,
      filesCleared: job.filesCleared ?? 0,
      blobsPruned: job.blobsPruned ?? 0,
      tombstones: job.tombstones ?? 0,
      replace: job.replace,
      title: job.title,
      bytes: job.bytes,
      overwrite: job.overwrite,
      skippedReason: job.overwrite ? '' : '服务端已有更新的同名副本，关闭覆盖策略时跳过',
      errors: job.errors,
      error: job.error ?? '',
      ms: (job.finishedAt ?? Date.now()) - job.startedAt,
    })
    return
  }

  // 运行参数：读改都走这里，定义由 settings.mjs 统一维护
  if (url.pathname === '/web/settings' && req.method === 'GET') {
    const relPath = (p) => path.relative(process.cwd(), p).split(path.sep).join('/')
    json(req, res, 200, {
      settings: describeSettings(store),
      runtime: {
        version: config.version,
        host: config.host,
        port: config.port,
        dataFile: relPath(config.dbFile),
        filesDir: relPath(config.files.dir),
        maxProxyBody: config.maxBody.proxy,
        maxSyncBody: config.maxBody.sync,
        maxFileBytes: config.files.maxBytes,
        proxyPrefixes: config.proxyPrefixes,
        backup: {
          dir: store.backupDir(),
          ...store.getBackupPolicy(),
        },
        stream: { enabled: config.stream.enabled, ttlMs: config.stream.ttlMs },
      },
    })
    return
  }

  if (url.pathname === '/web/settings' && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const body = await readJson(req, config.maxBody.json)
    const patch = body?.settings && typeof body.settings === 'object' ? body.settings : body ?? {}
    // 兼容旧版「保存名称」按钮：以前直接 POST { name }
    if (typeof body?.name === 'string' && !body?.settings) patch.relayName = body.name
    const changed = {}
    for (const [key, value] of Object.entries(patch)) {
      const next = writeSetting(store, key, value)
      if (next !== undefined) changed[key] = next
    }
    store.audit(auth.user.id, 'settings.update', JSON.stringify(changed), '', clientIp(req))
    json(req, res, 200, { ok: true, changed, settings: describeSettings(store) })
    return
  }

  if (url.pathname === '/web/settings/reset' && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const settings = resetSettings(store)
    store.audit(auth.user.id, 'settings.reset', '', '', clientIp(req))
    json(req, res, 200, { ok: true, settings })
    return
  }

  if (url.pathname === '/web/capabilities' && req.method === 'GET') {
    json(req, res, 200, {
      capabilities: readCapabilities(store),
      labels: capabilityLabels,
      keys: CAPABILITY_KEYS,
    })
    return
  }

  if (url.pathname === '/web/capabilities' && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const body = await readJson(req, config.maxBody.json)
    const next = writeCapabilities(store, body.capabilities ?? body)
    store.audit(auth.user.id, 'capability.update', JSON.stringify(next), '', clientIp(req))
    json(req, res, 200, { ok: true, capabilities: next })
    return
  }

  if (url.pathname === '/web/retention' && req.method === 'GET') {
    json(req, res, 200, { days: readRetention(store), options: RETENTION_DAYS })
    return
  }

  if (url.pathname === '/web/retention' && req.method === 'POST') {
    if (!isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    const body = await readJson(req, config.maxBody.json)
    const days = writeRetention(store, body.days)
    store.audit(auth.user.id, 'retention.update', String(days), '', clientIp(req))
    json(req, res, 200, { ok: true, days })
    return
  }

  /**
   * 触发全量同步：把每条存活会话的 updatedAt 刷新为当前时间并广播变更，
   * 各设备下次拉取 changes 时会重新校验这些会话（相当于强制对齐一次）。
   */


  if (url.pathname === '/web/tokens' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.auth)
    const name = String(body.name ?? body.device ?? '新令牌').trim().slice(0, 60)
    const capabilities = Array.isArray(body.capabilities)
      ? body.capabilities.filter((c) => typeof c === 'string' && c in capabilityLabels).slice(0, 12)
      : []
    const options = { name, capabilities }
    // 三种有效期：绝对时间戳 / 相对天数 / 永不过期
    if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt !== '') {
      options.expiresAt = Number(body.expiresAt)
    } else if (body.neverExpires) {
      options.expiresAt = 0
    }
    const issued = store.issueToken(auth.user.id, name, Number(body.days) || 90, 'device', options)
    store.audit(
      auth.user.id,
      'token.issue',
      issued.id,
      name + (capabilities.length ? ` [${capabilities.join(',')}]` : ''),
      clientIp(req)
    )
    json(req, res, 200, {
      ok: true,
      token: issued.token,
      id: issued.id,
      name,
      expiresAt: issued.expiresAt,
      capabilities,
    })
    return
  }

  const tokenIdMatch = /^\/web\/tokens\/([^/]+)$/.exec(url.pathname)
  if (tokenIdMatch && req.method === 'PATCH') {
    const body = await readJson(req, config.maxBody.auth)
    const id = decodeURIComponent(tokenIdMatch[1])
    // 支持改名与启停：两者可同时传，也可只传一个
    const hasName = Object.prototype.hasOwnProperty.call(body, 'name')
    const hasDisabled = Object.prototype.hasOwnProperty.call(body, 'disabled')
    if (hasName) {
      const name = String(body.name ?? '').trim().slice(0, 60)
      if (!name) {
        fail(req, res, 400, 'invalid_request', '名称不能为空')
        return
      }
      const ok = store.setTokenName(id, auth.user.id, name)
      if (!ok) {
        fail(req, res, 404, 'not_found', '令牌不存在或已被吊销')
        return
      }
      store.audit(auth.user.id, 'token.rename', id, name, clientIp(req))
    }
    if (hasDisabled) {
      const changed = store.setTokenDisabled(id, auth.user.id, Boolean(body.disabled))
      if (!changed) {
        fail(req, res, 404, 'not_found', '令牌不存在或已被吊销')
        return
      }
      store.audit(auth.user.id, 'token.toggle', id, body.disabled ? 'disabled' : 'enabled', clientIp(req))
    }
    if (!hasName && !hasDisabled) {
      fail(req, res, 400, 'invalid_request', '需要 name 或 disabled 字段')
      return
    }
    json(req, res, 200, { ok: true })
    return
  }

  if (tokenIdMatch && req.method === 'DELETE') {
    const id = decodeURIComponent(tokenIdMatch[1])
    const purge = url.searchParams.get('purge') === '1'
    const target = store.getTokenById(auth.user.id, id)
    if (!target) {
      fail(req, res, 404, 'not_found', '令牌不存在')
      return
    }
    const changed = purge ? store.purgeToken(id, auth.user.id) : store.revokeToken(id, auth.user.id)
    store.audit(auth.user.id, purge ? 'token.purge_one' : 'token.revoke', id, '', clientIp(req))
    json(req, res, 200, { ok: true, removed: Boolean(changed) })
    return
  }

  if (url.pathname === '/web/password' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.auth)
    if (String(body.password ?? '').length < 8) {
      fail(req, res, 400, 'weak_password', '密码至少 8 位')
      return
    }
    await store.setPassword(auth.user.id, String(body.password))
    store.revokeAll(auth.user.id)
    store.audit(auth.user.id, 'password.change', auth.user.id, '', clientIp(req))
    clearSessionCookie(res)
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === '/web/backup' && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const backup = store.backupManual('')
    let blobs = null
    try { blobs = store.backupBlobs() } catch (error) { log.warn('backup.blobs_failed', { message: error.message }) }
    store.audit(auth.user.id, 'backup.create', backup.name, `${backup.size} bytes`, clientIp(req))
    json(req, res, 200, { ok: true, path: backup.path, backup, blobs })
    return
  }

  if (url.pathname === '/web/maintenance' && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const body = await readJson(req, config.maxBody.auth)
    const action = String(body.action ?? '')
    let result = null
    if (action === 'optimize') result = store.optimize()
    else if (action === 'checkpoint') result = store.checkpoint()
    else if (action === 'integrity') result = store.integrityCheck()
    else if (action === 'normalize') {
      result = repairSessions(store, auth.user.id)
    }
    else if (action === 'prune') {
      // 手动清理必须与后台维护读取同一份 WebUI 设置；否则设置页改了保留期，手动清理仍按环境变量算。
      const policy = retentionPolicy(store)
      result = {
        changes: store.pruneChanges(Date.now() - policy.syncDays * 86400_000),
        calls: store.pruneCalls(Date.now() - policy.callsDays * 86400_000),
        trash: store.pruneTrash(Date.now() - policy.trashDays * 86400_000),
      }
    } else {
      fail(req, res, 400, 'invalid_request', '未知维护动作')
      return
    }
    store.audit(auth.user.id, `system.${action}`, '', '', clientIp(req))
    json(req, res, 200, { ok: true, result })
    return
  }

  // 日志导出：CSV，可按时间范围过滤。管理员可带审计日志，普通用户只导自己的调用。
  if (url.pathname === '/web/logs/export' && req.method === 'GET') {
    const csvCell = (value) => {
      const text = value == null ? '' : String(value)
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
    }
    const since = Number(url.searchParams.get('since') ?? 0) || 0
    const until = Number(url.searchParams.get('until') ?? 0) || 0
    const kind = url.searchParams.get('kind') === 'audit' ? 'audit' : 'calls'
    let rows
    let header
    if (kind === 'audit') {
      if (!guardAdmin(req, res, auth)) return
      rows = store.exportAudit(since, until)
      header = ['time', 'user_id', 'action', 'target', 'detail', 'ip']
      rows = rows.map((r) => [new Date(r.at).toISOString(), r.user_id, r.action, r.target, r.detail, r.ip])
    } else {
      rows = store.exportCalls(auth.user.id, since, until)
      header = [
        'time', 'method', 'path', 'status', 'service', 'model', 'ms', 'stream',
        'tokens_in', 'tokens_out', 'units', 'unit_kind', 'profile', 'dsh_id', 'bytes',
      ]
      rows = rows.map((r) => [
        new Date(r.at).toISOString(), r.method, r.path, r.status, r.service, r.model,
        r.ms, r.stream, r.tokens_in, r.tokens_out, r.units, r.unit_kind, r.profile, r.dsh_id, r.bytes,
      ])
    }
    const csv = '\ufeff' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="relay-${kind}-${stamp}.csv"`,
      'cache-control': 'no-store',
    })
    res.end(csv)
    return
  }

  if (url.pathname === '/web/audit' && req.method === 'GET') {
    if (!guardAdmin(req, res, auth)) return
    json(req, res, 200, { items: store.listAudit(Number(url.searchParams.get('limit') ?? 100)) })
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/* ------------------------------------------------------------------ 入口 */

/** 文件原件归档：上传 / 列表 / 票据 / 读取 / 删除 */
const fileRoutes = async (req, res, url, ctx, auth) => {
  const archive = ctx.files
  if (!archive) {
    fail(req, res, 503, 'files_disabled', '文件归档未启用')
    return
  }
  const base = '/api/v1/files'

  if (url.pathname === `${base}/originals` && req.method === 'POST') {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > config.files.maxBytes) {
        fail(req, res, 413, 'payload_too_large', '文件超过上限')
        return
      }
      chunks.push(chunk)
    }
    // 客户端会把文件名 percent-encode 后再放进头（非 ASCII 头不能直接传），这里解码还原
    const rawName = String(req.headers['x-file-name'] ?? '')
    let fileName = rawName
    try { fileName = decodeURIComponent(rawName) } catch { /* 不是合法编码就原样存 */ }
    const meta = await archive.save(auth.user.id, Buffer.concat(chunks), {
      name: safeFilename(fileName, 'file').slice(0, 200),
      mime: String(req.headers['x-file-mime'] ?? '').slice(0, 120),
    })
    storeAudit(ctx.store, auth.user.id, 'file.upload', meta.id, '')
    json(req, res, 201, { file: meta })
    return
  }

  if (url.pathname === `${base}/originals` && req.method === 'GET') {
    const limit = url.searchParams.get('limit') ?? 100
    json(req, res, 200, { files: ctx.store.listAppFiles(auth.user.id, limit) })
    return
  }

  /**
   * 附件搜索：范围只限本地归档（DS 账号的远端附件不参与，也不在本机存储）。
   * 只按文件名匹配，可选 kind=image/file、sessionId 限定某个会话。
   */
  if (url.pathname === `${base}/search` && req.method === 'GET') {
    const q = String(url.searchParams.get('q') ?? '').trim().slice(0, 120)
    const kindParam = String(url.searchParams.get('kind') ?? '')
    const kind = kindParam === 'image' || kindParam === 'file' ? kindParam : ''
    const sessionId = String(url.searchParams.get('sessionId') ?? '').trim().slice(0, 120)
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 60))
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
    const { total, rows } = ctx.store.searchLocalFiles(auth.user.id, { q, kind, sessionId, limit, offset })
    const refs = ctx.store.fileSessionRefs(auth.user.id, rows.map((row) => row.id))
    const files = rows.map((row) => {
      const ticket = archive.sign(auth.user.id, row.id, 'i')
      return {
        id: row.id,
        name: row.name || '',
        mime: row.mime || '',
        size: Number(row.size) || 0,
        isImage: Boolean(row.is_image),
        createdAt: Number(row.created_at) || 0,
        sessions: refs.get(row.id) || [],
        url: `/api/v1/files/content?file_id=${encodeURIComponent(row.id)}&p=${ticket.p}&t=${ticket.t}&ty=${ticket.ty}`,
      }
    })
    json(req, res, 200, { scope: 'local', total, limit, offset, q, kind, sessionId, files })
    return
  }

  /**
   * 附件页（会话管理 → 附件）：列出所有附件，支持按文件名 / 会话标题搜索。
   * 每页返回缩略图直链（短期票据），前端不用逐个再换 URL。
   */
  if (url.pathname === `${base}/attachments` && req.method === 'GET') {
    const q = String(url.searchParams.get('q') ?? '').trim().slice(0, 120)
    const kindParam = String(url.searchParams.get('kind') ?? '')
    const kind = kindParam === 'image' || kindParam === 'file' ? kindParam : ''
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 60))
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
    // 附件页第一次打开：先按存活会话正文重建引用索引，再对账历史遗留附件。
    // 顺序不能反：老库的 app_file_refs 可能为空/不全，先对账会把存活会话的附件误删。
    try {
      if (!attachmentReconciled.has(auth.user.id)) {
        attachmentReconciled.add(auth.user.id)
        if (ctx.store.countSessions(auth.user.id) > 0) ctx.store.rebuildFileRefs(auth.user.id)
        ctx.store.reconcileAttachments(auth.user.id)
      }
    } catch {
      /* 索引重建失败不阻塞列表 */
    }
    const { total, rows } = ctx.store.searchAppFiles(auth.user.id, { q, kind, limit, offset })
    const refs = ctx.store.fileSessionRefs(auth.user.id, rows.map((row) => row.id))
    const files = rows.map((row) => {
      const ticket = archive.sign(auth.user.id, row.id, 'i')
      const base = `/api/v1/files/content?file_id=${encodeURIComponent(row.id)}&p=${ticket.p}&t=${ticket.t}&ty=${ticket.ty}`
      return {
        id: row.id,
        name: row.name || '',
        mime: row.mime || '',
        size: Number(row.size) || 0,
        isImage: Boolean(row.is_image),
        remoteId: row.remote_id || '',
        createdAt: Number(row.created_at) || 0,
        sessions: refs.get(row.id) || [],
        url: base,
        thumbUrl: row.is_image ? `${base}&thumb=1&w=360` : '',
      }
    })
    json(req, res, 200, { total, limit, offset, q, kind, files })
    return
  }

  /**
   * 批量签票据：一次最多 500 个 id，避免「一个文件一次 /url」的往返。
   * 找不到 / 不属于当前用户的 id 会带 archived:false，客户端不必猜测。
   */
  if (url.pathname === `${base}/tickets` && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json)
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string').slice(0, 500) : []
    if (!ids.length) {
      fail(req, res, 400, 'invalid_request', 'ids 不能为空')
      return
    }
    const type = body.type === 'download' ? 'r' : 'i'
    const found = new Map(ctx.store.appFilesByIds(auth.user.id, ids).map((row) => [row.id, row]))
    const files = ids.map((id) => {
      const row = found.get(id)
      if (!row) return { id, archived: false }
      const ticket = archive.sign(auth.user.id, id, type)
      return {
        id,
        name: row.name,
        mime: row.mime,
        size: row.size,
        isImage: Boolean(row.is_image),
        archived: true,
        expiresAt: ticket.t,
        url: `/api/v1/files/content?file_id=${encodeURIComponent(id)}&p=${ticket.p}&t=${ticket.t}&ty=${ticket.ty}`,
      }
    })
    json(req, res, 200, { files, ttlMs: config.files.tokenTtlMs })
    return
  }

  const urlMatch = url.pathname.match(/^\/api\/v1\/files\/originals\/([^/]+)\/url$/)
  if (urlMatch && req.method === 'GET') {
    const fileId = decodeURIComponent(urlMatch[1])
    const row = ctx.store.getAppFile(auth.user.id, fileId)
    if (!row || row.deleted) {
      fail(req, res, 404, 'file_access_denied', '文件不存在')
      return
    }
    const type = url.searchParams.get('type') === 'download' ? 'r' : 'i'
    const ticket = archive.sign(auth.user.id, fileId, type)
    json(req, res, 200, { url: `/api/v1/files/content?file_id=${encodeURIComponent(fileId)}&p=${ticket.p}&t=${ticket.t}&ty=${ticket.ty}` })
    return
  }

  const deleteMatch = url.pathname.match(/^\/api\/v1\/files\/originals\/([^/]+)$/)
  if (deleteMatch && req.method === 'DELETE') {
    const fileId = decodeURIComponent(deleteMatch[1])
    const changed = ctx.store.deleteAppFile(auth.user.id, fileId)
    if (!changed) {
      fail(req, res, 404, 'file_access_denied', '文件不存在')
      return
    }
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === `${base}/content` && req.method === 'GET') {
    const fileId = String(url.searchParams.get('file_id') ?? '')
    const ticket = {
      p: String(url.searchParams.get('p') ?? ''),
      t: String(url.searchParams.get('t') ?? ''),
      ty: String(url.searchParams.get('ty') ?? ''),
    }
    const row = archive.resolve(fileId, ticket)
    if (!row) {
      fail(req, res, 403, 'file_token_invalid', '票据无效或已过期')
      return
    }
    // 缩略图：附件页只拉小图，避免一次加载几十张原图拖慢滚动
    if (url.searchParams.get('thumb') === '1' && row.is_image) {
      const thumb = await archive.thumbnail(row, Number(url.searchParams.get('w')) || 360)
      if (thumb) {
        res.writeHead(200, {
          'Content-Type': thumb.mime,
          'Content-Length': String(thumb.data.length),
          'Cache-Control': 'private, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        })
        res.end(thumb.data)
        return
      }
    }
    const content = await archive.content(row, ticket.ty)
    if (!content) {
      fail(req, res, 404, 'file_access_denied', '文件不存在')
      return
    }
    res.writeHead(200, {
      'Content-Type': content.mime,
      'Content-Disposition': dispositionOf(content.disposition, row.name),
      'Content-Length': String(content.data.length),
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
    })
    res.end(content.data)
    return
  }

  /* ---------------- 附件压缩 ---------------- */

  const czBase = `${base}/compress`
  if (url.pathname === `${czBase}/plan` && req.method === 'GET') {
    if (!guardAdmin(req, res, auth)) return
    const options = resolveOptions({
      mode: url.searchParams.get('mode') || '',
      speed: url.searchParams.get('speed') || '',
      maxDim: url.searchParams.get('maxDim'),
      quality: url.searchParams.get('quality'),
      format: url.searchParams.get('format'),
      minBytes: url.searchParams.get('minBytes'),
    })
    const ff = detectFfmpeg()
    const lib = detectImageLib()
    const scan = scanCandidates(ctx, options)
    json(req, res, 200, {
      options,
      // ffmpeg 保留给老前端；codec 是新的统一能力描述（优先内置 sharp）
      ffmpeg: ff,
      codec: {
        available: lib.available || ff.available,
        engine: lib.available ? 'sharp' : ff.available ? 'ffmpeg' : '',
        version: lib.available ? lib.version : ff.version,
        library: lib,
        note: lib.available
          ? '内置 sharp，随程序分发，无需安装 ffmpeg'
          : ff.available
            ? '使用外部 ffmpeg（sharp 未安装）'
            : '没有可用的图片编码器：源码版请先安装依赖（内置 sharp），或安装 ffmpeg',
      },
      presets: Object.values(PRESETS).map((item) => ({
        key: item.key, label: item.label, desc: item.desc,
        maxDim: item.maxDim, quality: item.quality, format: item.format, minBytes: item.minBytes,
      })),
      speeds: Object.values(SPEEDS).map((item) => ({
        key: item.key, label: item.label, concurrency: item.concurrency, cores: item.cores,
      })),
      cpuCount: CPU_COUNT,
      stats: scan.stats,
      estimate: scan.estimate,
      backups: listAttachmentBackups(),
    })
    return
  }

  if (url.pathname === czBase && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const body = await readJson(req, config.maxBody.json).catch(() => ({}))
    const options = resolveOptions(body?.options ?? body)
    try {
      const job = startCompress(ctx, options, { userId: auth.user.id })
      ctx.store.audit(auth.user.id, 'files.compress', job.id, `${options.key}/${options.maxDim}/${options.quality}`, clientIp(req))
      json(req, res, 202, { job })
    } catch (error) {
      fail(req, res, error?.status || 500, error?.code || 'compress_failed', error?.message ?? '无法开始压缩')
    }
    return
  }

  const czJobMatch = url.pathname.match(/^\/api\/v1\/files\/compress\/([A-Za-z0-9]+)$/)
  if (czJobMatch && req.method === 'GET') {
    if (!guardAdmin(req, res, auth)) return
    const job = compressJob(czJobMatch[1])
    if (!job) {
      fail(req, res, 404, 'not_found', '任务不存在或已过期')
      return
    }
    json(req, res, 200, job)
    return
  }

  const czCancelMatch = url.pathname.match(/^\/api\/v1\/files\/compress\/([A-Za-z0-9]+)\/cancel$/)
  if (czCancelMatch && req.method === 'POST') {
    if (!guardAdmin(req, res, auth)) return
    const job = cancelCompress(czCancelMatch[1])
    if (!job) {
      fail(req, res, 404, 'not_found', '任务不存在或已过期')
      return
    }
    json(req, res, 200, job)
    return
  }

  if (url.pathname === `${czBase}/backups` && req.method === 'GET') {
    if (!guardAdmin(req, res, auth)) return
    json(req, res, 200, { backups: listAttachmentBackups() })
    return
  }

  fail(req, res, 404, 'not_found', '文件接口不存在')
}

const storeAudit = (store, userId, action, target, detail) => {
  try {
    store.audit(userId, action, target, detail, '')
  } catch {
    /* 审计失败不影响主流程 */
  }
}

export const createRouter = (ctx) => async (req, res, url) => {
  const { store } = ctx

  if (req.method === 'OPTIONS') {
    noContent(res)
    return
  }

  if (url.pathname === '/healthz') {
    json(req, res, 200, { ok: true, version: config.version, uptime: Math.round(process.uptime()) })
    return
  }

  if (url.pathname === '/readyz') {
    try {
      store.integrityCheck()
      json(req, res, 200, { ok: true })
    } catch (error) {
      json(req, res, 503, { ok: false, error: error.message })
    }
    return
  }

  // 版本更新：只读远端发布信息；force=1 跳过缓存（管理员）
  if (url.pathname === '/api/v1/system/update' && req.method === 'GET') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    const force = url.searchParams.get('force') === '1'
    if (force && !isAdmin(auth)) {
      fail(req, res, 403, 'forbidden', '需要管理员权限')
      return
    }
    json(req, res, 200, await checkForUpdate({ force }))
    return
  }

  // 程序内自动更新：下载 GitHub Release 的 zip → 覆盖程序文件 → 自动重启
  if (url.pathname === '/api/v1/system/update/apply') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!guardAdmin(req, res, auth)) return
    if (req.method === 'GET') {
      json(req, res, 200, { state: updateState() })
      return
    }
    if (req.method === 'POST') {
      const result = await applyUpdate({ force: url.searchParams.get('force') === '1', store })
      json(req, res, 200, result)
      return
    }
  }

  // 导出为 DeepSeek 客户端兼容包（manifest v3 + 附件原件）
  if (url.pathname === '/api/v1/export/deepseek.zip' && req.method === 'GET') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    await handleDeepSeekExport(req, res, url, ctx, auth)
    return
  }

  // 展示身份：本地名称/头像，或某个 DSH / DS 账号的昵称头像
  if (url.pathname === '/api/v1/identity') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!guardAdmin(req, res, auth)) return
    if (req.method === 'GET') {
      json(req, res, 200, identityOptions(store, auth.user.id))
      return
    }
    if (req.method === 'PUT') {
      const body = await readJson(req, config.maxBody.json)
      writeIdentitySettings(store, body || {})
      store.audit(auth.user.id, 'identity.update', String(body?.source ?? ''), '', clientIp(req))
      json(req, res, 200, identityOptions(store, auth.user.id))
      return
    }
    fail(req, res, 405, 'method_not_allowed', '不支持的方法')
    return
  }

  if (url.pathname === '/api/v1/relay/info') {
    const shown = resolvePublicIdentity(store)
    json(req, res, 200, {
      name: shown.name,
      displayName: shown.name,
      avatar: shown.avatar,
      version: config.version,
      authRequired: true,
      serverTime: Date.now(),
      capabilities: {
        proxy: true,
        sync: true,
        dsh: true,
        upstreams: true,
        backups: true,
        webui: true,
        streaming: true,
        streamResume: config.stream.enabled,
        files: config.files.enabled,
        // 对话抄写：服务端在流结束后自己落一份会话，客户端可免手动 push
        chatMirror: true,
        // 客户端据此置灰或提示：false 表示管理员禁用了该类接口
        enabled: readCapabilities(store),
      },
      limits: {
        batch: config.limits.batch,
        changesPage: config.limits.changesPage,
        maxSyncBody: config.maxBody.sync,
        maxProxyBody: config.maxBody.proxy,
      },
    })
    return
  }

  // 自检：一次请求回答「为什么客户端用不了接口」
  if (url.pathname === '/api/v1/relay/diagnose') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    const caps = readCapabilities(store)
    const upstreams = store.listUpstreams().map((u) => ({
      id: u.id,
      name: u.name,
      kind: u.kind,
      baseUrl: u.base_url,
      enabled: Boolean(u.enabled),
      isDefault: Boolean(u.is_default),
      hasKey: Boolean(u.has_key),
    }))
    const dsh = store.listDsh(auth.user.id).map((d) => ({
      id: d.id,
      name: d.name,
      status: d.status,
      disabled: Boolean(d.disabled),
      isDefault: Boolean(d.is_default),
    }))
    const usableDsh = dsh.filter((d) => d.status === 'ok' && !d.disabled)
    const withKey = upstreams.filter((u) => u.enabled && u.hasKey)
    const keyless = upstreams.filter((u) => u.enabled && !u.hasKey)
    // DS 网页账号本身就是可用的聊天出口（走网页协议），没有 API Key 也算凭据
    const usableDsWeb = upstreams.filter((u) => u.enabled && u.kind === 'dsweb')
    const checks = []

    if (!upstreams.length && !usableDsh.length) {
      checks.push({
        ok: false,
        code: 'no_upstream',
        message: '既没有上游 API，也没有可用的 DSH 账号',
        hint: '到「设置 → 接口设置」添加上游，或在客户端自带 Key/DSH 令牌',
      })
    } else if (!withKey.length && !usableDsh.length && !usableDsWeb.length) {
      checks.push({
        ok: false,
        code: 'no_credential',
        message: '上游没保存 Key，且没有可用的 DSH / DS 网页账号',
        hint: '给上游补 Key，或登录一个 DS 账号；否则客户端必须每次自带凭据',
      })
    } else {
      checks.push({
        ok: true,
        code: 'credential_ok',
        message: `${withKey.length} 个带 Key 的上游、${usableDsh.length} 个可用 DSH 账号、${usableDsWeb.length} 个 DS 网页账号`,
        hint: keyless.length ? `注意：${keyless.map((u) => u.name).join('、')} 没存 Key，会走 DSH 或客户端自带 Key` : '',
      })
    }

    for (const key of ['chat', 'speech', 'files', 'search', 'tools', 'sync']) {
      if (!caps[key]) {
        checks.push({
          ok: false,
          code: `capability_${key}`,
          message: `${capabilityLabels[key] ?? key}已被服务端禁用`,
          hint: '到「设置 → 能力开关」开启后客户端才能用',
        })
      }
    }

    const recent = store.recentCalls(auth.user.id, 100)
    const failed = recent.filter((r) => r.status >= 400)
    if (recent.length && failed.length / recent.length > 0.3) {
      checks.push({
        ok: false,
        code: 'high_failure_rate',
        message: `最近 100 次调用里 ${failed.length} 次失败`,
        hint: `最常见：${failed[0].path} → ${failed[0].status}`,
      })
    }

    json(req, res, 200, {
      ok: checks.every((c) => c.ok),
      checks,
      // 协议自检：判断隧道/反代是否正确告知了真实协议
      protocol: {
        // 中继认为本次请求是否安全（决定 Cookie 是否带 Secure、链接是否用 https）
        secure: requestIsSecure(req),
        // 上游是否声明了 X-Forwarded-Proto=https —— 没有就说明隧道没传这个头
        forwardedProto: String(req.headers['x-forwarded-proto'] ?? '') || null,
        forwardedFor: String(req.headers['x-forwarded-for'] ?? '') || null,
        // 浏览器实际访问的 Host（隧道域名）
        host: String(req.headers.host ?? '') || null,
        // 配置的对外地址
        publicOrigin: config.publicOrigin || null,
        trustProxy: config.trustProxy,
        hint: requestIsSecure(req)
          ? '协议识别正常，Cookie 会带 Secure'
          : '未能识别为 HTTPS：若公网确实走 HTTPS，请在隧道/反代上传 X-Forwarded-Proto: https',
      },
      upstreams,
      dsh,
      capabilities: caps,
      enabledCapabilities: Object.keys(caps).filter((k) => caps[k]),
      recentFailureRate: recent.length ? failed.length / recent.length : 0,
      endpoints: {
        proxy: `${PROXY_PREFIX}/{path}`,
        proxyDirect: '也支持直接请求 /v1/... 或 /anthropic/... （自动补前缀）',
        sync: '/api/v1/sync/{state|changes|batch}',
        info: '/api/v1/relay/info',
        authHeader: 'x-relay-token: shr_... 或 Authorization: Bearer shr_...',
      },
      listen: { host: config.host, port: config.port },
      hint:
        config.host === '0.0.0.0'
          ? '0.0.0.0 只是监听全部网卡，客户端请填手机能访问到的 127.0.0.1 或局域网 IP'
          : '',
    })
    return
  }

  // OAuth 回跳：浏览器直接打开，不能要求 Bearer
  if (url.pathname === '/oauth/callback' || url.pathname === '/api/v1/dsh/callback') {
    const state = url.searchParams.get('state') ?? ''
    const code = url.searchParams.get('code') ?? ''
    const n = nonce()
    try {
      const payload = await completeLogin(store, { state, code })
      callbackPage(req, res, n, payload)
    } catch (error) {
      callbackPage(req, res, n, {
        status: 'error',
        message: error?.message ?? '授权失败',
      })
    }
    return
  }

  if (url.pathname.startsWith('/api/v1/auth/')) {
    await authRoutes(req, res, url, ctx)
    return
  }

  // 兼容直连：有些客户端把「中继地址」直接当 API 根，请求 /v1/chat/completions、
  // /anthropic/v1/messages 而不是 /api/v1/proxy/... 。命中已知前缀时自动补全，
  // 否则这类请求会落到 webRoutes 变成 404，看起来像「中继不支持接口」。
  const proxyUrl = directProxyPath(url.pathname) ? asProxyUrl(url) : url
  if (proxyUrl.pathname.startsWith(PROXY_PREFIX + '/') || proxyUrl.pathname === PROXY_PREFIX) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    // 模型列表本地应答：客户端用 GET /models 测试出口是否可用。
    // DS 网页账号接不了这个路径，若转给上游会误报「需要再配置一个 API 上游」，导致整个中继被判不可用。
    const subPath = proxyUrl.pathname.slice(PROXY_PREFIX.length)
    if ((subPath === '/v1/models' || subPath === '/models' || subPath === '/models/') && req.method === 'GET') {
      const names = chatModelList(
        store.listAllUpstreams(auth.user.id),
        store.listUpstreamRoutes(auth.user.id, 'chat'),
        { dsEnabled: dsLaneEnabled(store, auth.user.id) }
      )
      json(req, res, 200, {
        object: 'list',
        data: names.filter((id) => !/^ds-chat$/i.test(String(id))).map((id) => ({
          id,
          object: 'model',
          owned_by: id === '默认' ? 'relay' : 'upstream',
        })),
      })
      return
    }
    if (!takeApiBudget(req, res, ctx, auth, 'proxy')) return
    await handleProxy(req, res, proxyUrl, auth, store, ctx)
    return
  }

  if (url.pathname.startsWith('/api/v1/sync/') || url.pathname === '/api/v1/search') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await syncRoutes(req, res, url, ctx, auth)
    return
  }

  if (url.pathname.startsWith('/api/v1/upstreams')) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await upstreamRoutes(req, res, url, ctx, auth)
    return
  }

  if (url.pathname.startsWith('/api/v1/dsweb/')) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await handleDsWeb(req, res, url, ctx, auth)
    return
  }

  if (url.pathname.startsWith('/api/v1/dsh/')) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await dshRoutes(req, res, url, ctx, auth)
    return
  }

  if (url.pathname.startsWith('/api/v1/backups')) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await backupRoutes(req, res, url, ctx, auth)
    return
  }

  // 客户端接口 v3（App 专用 facade）：`/api/v1/client/*`；头像图片走签名无关的公开缓存接口。
  if (url.pathname === '/api/v1/client/avatar') {
    await handleClientApi(req, res, url, ctx, null)
    return
  }

  if (url.pathname.startsWith('/api/v1/client/')) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await handleClientApi(req, res, url, ctx, auth)
    return
  }

  // 内容读取只验 HMAC 票据，不验令牌：<img>/<a download> 带不了 x-relay-token。
  // 票据本身绑定 userId 且短期有效，安全边界不依赖浏览器自动带令牌。
  if (url.pathname === '/api/v1/files/content') {
    await fileRoutes(req, res, url, ctx, { user: { id: '' } })
    return
  }

  if (url.pathname.startsWith('/api/v1/files')) {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    await fileRoutes(req, res, url, ctx, auth)
    return
  }

  if (url.pathname === '/api/v1/storage') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    const global = isAdmin(auth) && url.searchParams.get('scope') !== 'self'
    // 管理员默认看全局；普通用户只看到自己的记录，但磁盘上的 blobs 是共享的（内容寻址），
    // 无法按用户拆分物理占用，因此在响应里明确标注 scope，避免误读。
    const chat = store.chatStorageStats(global ? null : auth.user.id)
    const blobs = store.blobStorageStats()
    const backups = global ? store.backupStorageStats() : null
    const tmp = global ? store.tmpStorageStats() : { files: 0, bytes: 0 }
    json(req, res, 200, {
      rule: 'storage-accounting-v1',
      units: 'bytes',
      scope: global ? 'global' : 'self',
      note: global
        ? '附件按 blobs 物理文件统计（内容寻址去重）；备份为副本，不并入 totalLive。'
        : '会话与附件索引仅统计你的数据；blobs 为所有用户共享的物理文件，无法按用户拆分。',
      chat: {
        sessions: chat.sessions,
        payloadBytes: chat.payloadBytes,
        trashSessions: chat.trashSessions,
        trashBytes: chat.trashBytes,
        changes: chat.changes,
        databaseBytes: global ? chat.databaseBytes : 0,
      },
      attachments: {
        records: chat.fileRecords,
        logicalBytes: chat.logicalBytes,
        physicalFiles: blobs.physicalFiles,
        physicalBytes: blobs.physicalBytes,
      },
      backups,
      tmp,
      // 主数据合计：压缩正文 + 物理附件（不含备份、不含回收站、不含临时包）
      totalLive: chat.payloadBytes + blobs.physicalBytes,
      totalWithBackups: backups
        ? chat.payloadBytes + blobs.physicalBytes + backups.dbBytes + backups.blobBytes
        : null,
    })
    return
  }

  if (url.pathname === '/api/v1/relay/stats') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    json(req, res, 200, {
      stats: store.callStats(auth.user.id, 30),
      recent: store.recentCalls(auth.user.id, 1000),
    })
    return
  }

  if (url.pathname === '/api/v1/usage/series') {
    const auth = requireAuth(req, res, store)
    if (!auth) return
    if (!takeApiBudget(req, res, ctx, auth)) return
    const range = RANGES[String(url.searchParams.get('range') ?? '24h')] ?? RANGES['24h']
    const now = Date.now()
    // 以「下一个分桶边界」为窗口末尾：刻度落在整点 / 整 3 小时上，
    // 同时保证包含当前时刻（否则最近一格会落在窗口外被丢掉）。
    const end = Math.ceil(now / range.bucketMs) * range.bucketMs
    const since = end - range.bucketMs * range.buckets
    const buckets = []
    for (let i = 0; i < range.buckets; i += 1) {
      const at = since + i * range.bucketMs
      buckets.push({ at, label: range.label(at) })
    }
    const services = store.usageSeries(auth.user.id, {
      since,
      bucketMs: range.bucketMs,
      buckets: range.buckets,
    })
    json(req, res, 200, {
      range: range.key,
      since,
      now,
      bucketMs: range.bucketMs,
      buckets,
      services,
      totals: {
        requests: services.reduce((sum, s) => sum + s.totalRequests, 0),
        tokens: services.reduce((sum, s) => sum + s.totalTokens, 0),
        services: services.length,
      },
    })
    return
  }

  if (url.pathname.startsWith('/api/')) {
    fail(req, res, 404, 'not_found', '接口不存在')
    return
  }

  await webRoutes(req, res, url, ctx)
}
