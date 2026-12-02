/**
 * 「官方聊天记录」接口：连接 DeepSeek 网页版账号、统计差异、批量/定时拉取。
 *
 * 设计要点：
 *   - 差异按「会话 id」匹配；id 对不上时，若标题在本地唯一，则视为同一会话（用于官方导出/客户端改过 id 的情况）。
 *   - 可同步 = 本地没有这个对话，或官方 updated_at 比本地新。
 *   - 拉取任务在内存里跑，进度按 jobId 轮询；进程重启后任务丢失，已入库的数据不受影响。
 *   - 定时任务每 10 秒扫描一次，按每个账号自己的间隔触发；同一用户同时只跑一个任务。
 */
import { randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import { SecretBox } from './crypto.mjs'
import { fail, json, log, readJson } from './http.mjs'
import { fetchRemoteConversation, listRemoteSessions, mergePayloads } from './dsweb.mjs'
import { cancelBrowserLogin, loginStatus, startBrowserLogin } from './dsweb-login.mjs'

const aad = (userId) => `dsweb:${userId}`
const JOBS = new Map()
const ACTIVE = new Map() // userId -> jobId
const LIBRARY = new Map() // userId -> { at, items, total, syncable }

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const cleanup = setInterval(() => {
  const cutoff = Date.now() - 30 * 60_000
  for (const [id, job] of JOBS) {
    if (job.finishedAt && job.finishedAt < cutoff) JOBS.delete(id)
  }
  for (const [userId, cache] of LIBRARY) {
    if (Date.now() - cache.at > 30 * 60_000) LIBRARY.delete(userId)
  }
}, 5 * 60_000)
cleanup.unref()

const getToken = (store, userId) => {
  const row = store.getDsWebToken(userId)
  if (!row) return { row: null, token: '' }
  return { row, token: SecretBox.open(row.token_enc, aad(userId)) }
}

const normalizeToken = (raw) => {
  let text = String(raw ?? '').trim()
  if (!text) return ''
  if (/^bearer\s+/i.test(text)) text = text.replace(/^bearer\s+/i, '')
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      if (typeof parsed?.value === 'string') text = parsed.value
    } catch {
      /* 不是 JSON 就按原始字符串处理 */
    }
  }
  return text.trim()
}

const normalizeTitle = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/**
 * 拉取完整远端列表并与本地比对。
 * 远端列表按官方分页顺序（更新时间倒序），同一账号 60 秒内复用缓存。
 */
const buildLibrary = async (ctx, userId, token, { refresh = false, maxAgeMs = 60_000 } = {}) => {
  const cached = LIBRARY.get(userId)
  if (!refresh && cached && Date.now() - cached.at < maxAgeMs) return cached

  const remote = []
  const seen = new Set()
  let cursor = ''
  for (let page = 0; page < 500; page += 1) {
    const listed = await listRemoteSessions(token, cursor)
    for (const item of listed.sessions) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      remote.push(item)
    }
    if (!listed.hasMore || !listed.sessions.length) break
    if (listed.cursor === cursor) break
    cursor = listed.cursor
    await sleep(config.dsweb.intervalMs)
  }

  const localRows = ctx.store.listSessionIndex(userId).filter((row) => !row.deleted)
  const byId = new Map(localRows.map((row) => [row.id, row]))
  const byTitle = new Map()
  for (const row of localRows) {
    const key = normalizeTitle(row.title)
    if (!key) continue
    const list = byTitle.get(key) ?? []
    list.push(row)
    byTitle.set(key, list)
  }

  const items = remote.map((item) => {
    const local = byId.get(item.id) ?? null
    const sameTitle = local ? [] : (byTitle.get(normalizeTitle(item.title)) ?? [])
    // 标题命中必须唯一，否则「新对话」这类通用标题会把不相干的会话并到一起
    const titleMatch = sameTitle.length === 1 ? sameTitle[0] : null
    const match = local ?? titleMatch
    const localUpdated = Number(match?.updated_at) || 0
    const exists = Boolean(match)
    const newer = !exists || item.updatedAt > localUpdated
    return {
      id: item.id,
      title: item.title,
      pinned: item.pinned,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      localId: match?.id ?? '',
      localUpdatedAt: localUpdated,
      matchedBy: local ? 'id' : titleMatch ? 'title' : '',
      syncable: !exists || newer,
      reason: !exists ? 'new' : newer ? 'newer' : 'same',
    }
  })

  const result = {
    at: Date.now(),
    items,
    total: items.length,
    syncable: items.filter((item) => item.syncable).length,
  }
  LIBRARY.set(userId, result)
  return result
}

const markArchived = (store, userId, payload) => {
  const ids = new Set()
  for (const message of payload?.messages ?? []) {
    for (const file of message.files ?? []) {
      if (typeof file?.id === 'string' && file.id.startsWith('file_')) ids.add(file.id)
    }
  }
  if (!ids.size) return payload
  const known = new Map(store.appFilesByIds(userId, [...ids]).map((row) => [row.id, row]))
  for (const message of payload.messages ?? []) {
    for (const file of message.files ?? []) {
      const row = known.get(file.id)
      if (row) {
        file.archived = true
        if (!file.size) file.size = row.size
        if (!file.name) file.name = row.name
        if (!file.mime) file.mime = row.mime
      } else {
        file.archived = false
      }
    }
  }
  return payload
}

const itemsFromLibrary = (library, scope) =>
  library.items
    .filter((item) => (scope === 'syncable' ? item.syncable : true))
    .map((item) => ({ id: item.id, targetId: item.matchedBy === 'title' ? item.localId : item.id }))

const runJob = async (job, ctx, token) => {
  const { store } = ctx
  const user = job.userId
  try {
    if (job.scope === 'all' || job.scope === 'syncable') {
      job.phase = 'listing'
      const library = await buildLibrary(ctx, user, token, { refresh: true })
      job.items = itemsFromLibrary(library, job.scope)
      job.total = job.items.length
    }
    job.phase = 'pulling'
    job.total = job.items.length

    let index = 0
    const worker = async () => {
      while (index < job.items.length && !job.cancelled) {
        const item = job.items[index++]
        job.current = item.id
        try {
          const remote = await fetchRemoteConversation(token, item.id)
          if (item.targetId && item.targetId !== remote.id) remote.id = item.targetId
          markArchived(store, user, remote)
          const localRow = store.getSession(user, remote.id)
          if (localRow) {
            if (job.syncMode === 'new') {
              job.skipped += 1
            } else {
              const localPayload = store.sessionPayload(localRow)?.payload
              store.upsertSessionFromServer(user, remote.id, mergePayloads(localPayload, remote))
              job.merged += 1
            }
          } else {
            store.upsertSessionFromServer(user, remote.id, remote)
            job.imported += 1
          }
        } catch (error) {
          job.failed += 1
          if (job.errors.length < 30) job.errors.push(`${item.id}: ${error?.message ?? String(error)}`)
        } finally {
          job.done += 1
          await sleep(config.dsweb.intervalMs)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, config.dsweb.concurrency) }, worker))
    job.status = 'done'
    job.phase = 'done'
    job.finishedAt = Date.now()
    store.touchDsWebSync(user, job.finishedAt)
    LIBRARY.delete(user)
    log.info('dsweb.pull_done', {
      user,
      scope: job.scope,
      origin: job.origin,
      total: job.total,
      imported: job.imported,
      merged: job.merged,
      skipped: job.skipped,
      failed: job.failed,
    })
  } catch (error) {
    job.status = 'error'
    job.error = error?.message ?? String(error)
    job.finishedAt = Date.now()
    log.warn('dsweb.pull_failed', { user, message: job.error })
  } finally {
    if (ACTIVE.get(user) === job.id) ACTIVE.delete(user)
    job.current = ''
  }
}

const startJob = (ctx, userId, token, { scope = 'ids', items = [], syncMode = 'merge', origin = 'manual' }) => {
  if (ACTIVE.has(userId)) return null
  const job = {
    id: randomUUID().replace(/-/g, '').slice(0, 12),
    userId,
    scope,
    items,
    syncMode,
    origin,
    status: 'running',
    phase: scope === 'ids' ? 'pulling' : 'listing',
    total: items.length,
    done: 0,
    imported: 0,
    merged: 0,
    skipped: 0,
    failed: 0,
    errors: [],
    current: '',
    startedAt: Date.now(),
    finishedAt: 0,
    cancelled: false,
  }
  JOBS.set(job.id, job)
  ACTIVE.set(userId, job.id)
  void runJob(job, ctx, token)
  return job
}

const scheduleView = (store, userId) => {
  const row = store.getDsWebSchedule(userId)
  return {
    enabled: Boolean(row?.auto_enabled),
    intervalSec: Number(row?.auto_interval_sec) || 300,
    mode: row?.auto_mode === 'full' ? 'full' : 'incremental',
    lastRun: Number(row?.auto_last_run) || 0,
    lastSyncAt: Number(row?.last_sync_at) || 0,
  }
}

export const handleDsWeb = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const userId = auth.user.id

  if (url.pathname === '/api/v1/dsweb/status' && req.method === 'GET') {
    const { row, token } = getToken(store, userId)
    json(req, res, 200, {
      connected: Boolean(row && token),
      account: row?.account ?? '',
      lastSyncAt: row?.last_sync_at ?? 0,
      activeJob: ACTIVE.get(userId) ?? '',
      schedule: scheduleView(store, userId),
    })
    return
  }

  if (url.pathname === '/api/v1/dsweb/schedule' && req.method === 'GET') {
    json(req, res, 200, scheduleView(store, userId))
    return
  }

  if (url.pathname === '/api/v1/dsweb/schedule' && req.method === 'PUT') {
    const body = await readJson(req, config.maxBody.json)
    const intervalSec = Math.min(86400, Math.max(30, Math.round(Number(body?.intervalSec) || 300)))
    const mode = body?.mode === 'full' ? 'full' : 'incremental'
    const changed = store.saveDsWebSchedule(userId, { enabled: Boolean(body?.enabled), intervalSec, mode })
    if (!changed) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    store.audit(userId, 'dsweb.schedule', userId, `${body?.enabled ? 'on' : 'off'} / ${intervalSec}s / ${mode}`, '')
    json(req, res, 200, scheduleView(store, userId))
    return
  }

  if (url.pathname === '/api/v1/dsweb/login/start' && req.method === 'POST') {
    try {
      const id = await startBrowserLogin({ store, userId, dataDir: config.dataDir })
      json(req, res, 202, { id })
    } catch (error) {
      fail(req, res, error?.status || 500, error?.code || 'login_failed', error?.message ?? '无法打开登录窗口')
    }
    return
  }

  const loginMatch = url.pathname.match(/^\/api\/v1\/dsweb\/login\/([A-Za-z0-9]+)$/)
  if (loginMatch && req.method === 'GET') {
    const status = loginStatus(loginMatch[1], userId)
    if (!status) {
      fail(req, res, 404, 'not_found', '登录任务不存在或已过期')
      return
    }
    json(req, res, 200, status)
    return
  }

  const cancelMatch = url.pathname.match(/^\/api\/v1\/dsweb\/login\/([A-Za-z0-9]+)\/cancel$/)
  if (cancelMatch && req.method === 'POST') {
    const ok = cancelBrowserLogin(cancelMatch[1], userId)
    json(req, res, ok ? 200 : 404, ok ? { ok: true } : { error: '登录任务不存在', code: 'not_found' })
    return
  }

  if (url.pathname === '/api/v1/dsweb/token' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json)
    const token = normalizeToken(body?.token)
    if (!token) {
      fail(req, res, 400, 'invalid_token', '请粘贴 userToken')
      return
    }
    try {
      const listed = await listRemoteSessions(token)
      store.saveDsWebToken(userId, SecretBox.seal(token, aad(userId)), String(body?.account ?? '').slice(0, 80))
      store.audit(userId, 'dsweb.connect', userId, `首屏 ${listed.sessions.length} 条`, '')
      json(req, res, 200, { ok: true, firstPage: listed.sessions.length, hasMore: listed.hasMore })
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '验证失败')
    }
    return
  }

  if (url.pathname === '/api/v1/dsweb/token' && req.method === 'DELETE') {
    store.deleteDsWebToken(userId)
    store.audit(userId, 'dsweb.disconnect', userId, '', '')
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === '/api/v1/dsweb/sessions' && req.method === 'GET') {
    const { token } = getToken(store, userId)
    if (!token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    try {
      const listed = await listRemoteSessions(token, url.searchParams.get('cursor') ?? '')
      json(req, res, 200, listed)
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '读取失败')
    }
    return
  }

  if (url.pathname === '/api/v1/dsweb/library' && req.method === 'GET') {
    const { token } = getToken(store, userId)
    if (!token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    try {
      const library = await buildLibrary(ctx, userId, token, { refresh: url.searchParams.get('refresh') === '1' })
      json(req, res, 200, {
        items: library.items,
        total: library.total,
        syncable: library.syncable,
        fetchedAt: library.at,
        activeJob: ACTIVE.get(userId) ?? '',
      })
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '读取失败')
    }
    return
  }

  if (url.pathname === '/api/v1/dsweb/pull' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json)
    const { token } = getToken(store, userId)
    if (!token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    if (ACTIVE.has(userId)) {
      fail(req, res, 409, 'busy', '已有拉取任务在运行')
      return
    }
    const syncMode = body?.mode === 'new' ? 'new' : 'merge'
    let scope = 'ids'
    let items = []
    if (body?.syncable === true) scope = 'syncable'
    else if (body?.all === true) scope = 'all'
    else {
      const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string' && id).slice(0, 5000) : []
      if (!ids.length) {
        fail(req, res, 400, 'invalid_request', '请选择会话，或选择全部/可同步')
        return
      }
      // 选中项若来自「标题匹配」，尽量合并到本地同标题会话，避免重复
      const library = LIBRARY.get(userId)
      const byId = new Map((library?.items ?? []).map((item) => [item.id, item]))
      items = ids.map((id) => {
        const hit = byId.get(id)
        return { id, targetId: hit?.matchedBy === 'title' ? hit.localId : id }
      })
    }
    const job = startJob(ctx, userId, token, { scope, items, syncMode })
    if (!job) {
      fail(req, res, 409, 'busy', '已有拉取任务在运行')
      return
    }
    json(req, res, 202, { job: job.id, total: job.total, scope })
    return
  }

  const match = url.pathname.match(/^\/api\/v1\/dsweb\/pull\/([A-Za-z0-9]+)$/)
  if (match && req.method === 'GET') {
    const job = JOBS.get(match[1])
    if (!job || job.userId !== userId) {
      fail(req, res, 404, 'not_found', '任务不存在或已过期')
      return
    }
    json(req, res, 200, {
      id: job.id,
      status: job.status,
      phase: job.phase,
      scope: job.scope,
      origin: job.origin,
      total: job.total,
      done: job.done,
      imported: job.imported,
      merged: job.merged,
      skipped: job.skipped,
      failed: job.failed,
      current: job.current,
      errors: job.errors,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
    })
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/** 定时拉取：每 10 秒扫描一次，按账号自己的间隔触发增量/全量任务 */
export const startDsWebScheduler = (ctx) => {
  const timer = setInterval(() => {
    let rows = []
    try {
      rows = ctx.store.listAutoDsWeb()
    } catch {
      return
    }
    for (const row of rows) {
      const userId = row.user_id
      if (ACTIVE.has(userId)) continue
      const intervalMs = Math.max(30, Number(row.auto_interval_sec) || 300) * 1000
      const lastRun = Number(row.auto_last_run) || 0
      if (Date.now() - lastRun < intervalMs) continue
      const token = SecretBox.open(row.token_enc, aad(userId))
      if (!token) continue
      ctx.store.touchDsWebAutoRun(userId, Date.now())
      const job = startJob(ctx, userId, token, {
        scope: row.auto_mode === 'full' ? 'all' : 'syncable',
        syncMode: 'merge',
        origin: 'auto',
      })
      if (job) log.info('dsweb.auto_start', { user: userId, job: job.id, scope: job.scope })
    }
  }, 10_000)
  timer.unref()
  return timer
}
