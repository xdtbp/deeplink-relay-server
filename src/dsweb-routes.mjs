/**
 * 「官方聊天记录」接口：连接 DeepSeek 网页版账号、列出远端会话、批量拉取。
 *
 * 令牌只加密落库，任何响应都不回显；拉取是只读官方账号，不会往官方写数据。
 * 拉取任务在内存里跑，进度按 jobId 轮询；进程重启后任务丢失，已入库的数据不受影响。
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const cleanup = setInterval(() => {
  const cutoff = Date.now() - 30 * 60_000
  for (const [id, job] of JOBS) {
    if (job.finishedAt && job.finishedAt < cutoff) JOBS.delete(id)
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

const runJob = async (job, ctx, token) => {
  const { store } = ctx
  const user = job.userId
  try {
    job.phase = 'listing'
    if (job.all) {
      let cursor = ''
      const ids = []
      for (let page = 0; page < 500; page += 1) {
        const listed = await listRemoteSessions(token, cursor)
        for (const item of listed.sessions) ids.push(item.id)
        job.total = ids.length
        if (!listed.hasMore || !listed.sessions.length) break
        if (listed.cursor === cursor) break
        cursor = listed.cursor
        await sleep(config.dsweb.intervalMs)
      }
      job.ids = [...new Set(ids)]
    }
    job.total = job.ids.length
    job.phase = 'pulling'

    let index = 0
    const worker = async () => {
      while (index < job.ids.length && !job.cancelled) {
        const id = job.ids[index++]
        job.current = id
        try {
          const remote = await fetchRemoteConversation(token, id)
          markArchived(store, user, remote)
          const localRow = store.getSession(user, id)
          if (localRow) {
            if (job.mode === 'new') {
              job.skipped += 1
            } else {
              const localPayload = store.sessionPayload(localRow)?.payload
              const merged = mergePayloads(localPayload, remote)
              store.upsertSessionFromServer(user, id, merged)
              job.merged += 1
            }
          } else {
            store.upsertSessionFromServer(user, id, remote)
            job.imported += 1
          }
        } catch (error) {
          job.failed += 1
          if (job.errors.length < 30) job.errors.push(`${id}: ${error?.message ?? String(error)}`)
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
    log.info('dsweb.pull_done', {
      user,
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

export const handleDsWeb = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const userId = auth.user.id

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

  if (url.pathname === '/api/v1/dsweb/status' && req.method === 'GET') {
    const { row, token } = getToken(store, userId)
    json(req, res, 200, {
      connected: Boolean(row && token),
      account: row?.account ?? '',
      lastSyncAt: row?.last_sync_at ?? 0,
      activeJob: ACTIVE.get(userId) ?? '',
    })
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
    const all = body?.all === true
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === 'string' && id).slice(0, 5000) : []
    if (!all && !ids.length) {
      fail(req, res, 400, 'invalid_request', '请选择会话或选择全部')
      return
    }
    const job = {
      id: randomUUID().replace(/-/g, '').slice(0, 12),
      userId,
      all,
      ids: all ? [] : ids,
      mode: body?.mode === 'new' ? 'new' : 'merge',
      status: 'running',
      phase: 'starting',
      total: all ? 0 : ids.length,
      done: 0,
      imported: 0,
      merged: 0,
      skipped: 0,
      failed: 0,
      errors: [],
      current: '',
      startedAt: Date.now(),
      finishedAt: 0,
    }
    JOBS.set(job.id, job)
    ACTIVE.set(userId, job.id)
    void runJob(job, ctx, token)
    json(req, res, 202, { job: job.id, total: job.total })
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
