/**
 * 「官方聊天记录」接口：账号管理、差异统计、批量/定时/异步拉取。
 *
 * 设计要点：
 *   - 账号在上游接口统一管理（一个用户可以连多个 DS 网页账号），本模块只按 id 取用；
 *   - 差异按「会话 id」匹配；id 对不上时，若标题在本地唯一，则视为同一会话；
 *   - 可同步 = 本地没有这个对话，或官方 updated_at 比本地新；
 *   - 拉取时顺带把官方附件原件下载进本地归档（history_messages 只有元数据）；
 *   - 定时任务每 10 秒扫描一次，每个账号按自己的间隔触发；
 *   - 「异步拉取（全局）」只作用于账号的第一次拉取：按自定义秒数逐条排队，
 *     并允许在已有任务时排队等待，而不是直接报 busy。
 */
import { randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import { repairSessions } from './session-repair.mjs'
import { SecretBox } from './crypto.mjs'
import { fail, json, log, readJson } from './http.mjs'
import { readSetting } from './settings.mjs'
import { downloadRemoteFile, fetchRemoteConversation, listRemoteSessions, mergePayloads } from './dsweb.mjs'
import { cancelBrowserLogin, loginStatus, startBrowserLogin } from './dsweb-login.mjs'
import { listVoices, parsePcm, transcribePcm } from './dsweb-voice.mjs'

const aad = (userId) => `dsweb:${userId}`
const JOBS = new Map()
const ACTIVE = new Map() // accountId -> jobId
const QUEUE = [] // 等待中的拉取（仅异步模式）
const LIBRARY = new Map() // `${userId}:${accountId}` -> { at, items, total, syncable }
const NEXT_ALLOWED = new Map() // userId -> 下一个排队任务最早开始时间
let queueTimer = null

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const cleanup = setInterval(() => {
  const cutoff = Date.now() - 30 * 60_000
  for (const [id, job] of JOBS) {
    if (job.finishedAt && job.finishedAt < cutoff) JOBS.delete(id)
  }
  for (const [key, cache] of LIBRARY) {
    if (Date.now() - cache.at > 30 * 60_000) LIBRARY.delete(key)
  }
}, 5 * 60_000)
cleanup.unref()

/* ------------------------------------------------------------ 账号 */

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

const scheduleView = (row) => ({
  enabled: Boolean(row?.auto_enabled),
  intervalSec: Number(row?.auto_interval_sec) || 300,
  mode: row?.auto_mode === 'full' ? 'full' : 'incremental',
  lastRun: Number(row?.auto_last_run) || 0,
  lastSyncAt: Number(row?.last_sync_at) || 0,
})

const accountView = (row, activeJobId = '') => ({
  id: row.id,
  label: row.label || row.account || row.id,
  account: row.account || '',
  isDefault: Boolean(row.is_default),
  enabled: Number(row.enabled ?? 1) === 1,
  lastSyncAt: Number(row.last_sync_at) || 0,
  limitedUntil: Number(row.limited_until) || 0,
  limitedReason: row.limited_reason || '',
  schedule: scheduleView(row),
  activeJob: activeJobId || '',
})

const resolveAccount = (store, userId, accountId = '') => {
  const row = accountId ? store.getDsWebAccount(userId, accountId) : store.getDefaultDsWebAccount(userId)
  if (!row) return null
  let token = ''
  try {
    token = SecretBox.open(row.token_enc, aad(userId))
  } catch {
    token = ''
  }
  return { row, id: row.id, userId, token }
}

const listAccounts = (store, userId) => {
  const rows = store.listDsWebAccounts(userId)
  const active = new Map()
  for (const [accountId, jobId] of ACTIVE) active.set(accountId, jobId)
  return rows.map((row) => accountView(row, active.get(row.id) ?? ''))
}

const findAccountByToken = (store, userId, token) => {
  for (const brief of store.listDsWebAccounts(userId)) {
    const row = store.getDsWebAccount(userId, brief.id)
    if (!row) continue
    try {
      if (SecretBox.open(row.token_enc, aad(userId)) === token) return row
    } catch {
      /* 解密失败当没匹配 */
    }
  }
  return null
}

/* ------------------------------------------------------------ 差异统计 */

const normalizeTitle = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()

/**
 * 拉取完整远端列表并与本地比对。
 * 远端列表按官方分页顺序（更新时间倒序），同一账号 60 秒内复用缓存。
 */
const buildLibrary = async (ctx, account, { refresh = false, maxAgeMs = 60_000, sinceMs = 0 } = {}) => {
  const key = `${account.userId}:${account.id}`
  const cached = LIBRARY.get(key)
  if (!refresh && cached && Date.now() - cached.at < maxAgeMs) return cached

  const remote = []
  const seen = new Set()
  let cursor = ''
  // 定时增量同步只关心「上次之后有变化」的会话：翻到整页都是旧数据就停，
  // 避免每 5 分钟把上千条会话的列表完整拉一遍（这正是触发官方风控的典型模式）。
  let partial = false
  for (let page = 0; page < 500; page += 1) {
    const listed = await listRemoteSessions(account.token, cursor)
    for (const item of listed.sessions) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      remote.push(item)
    }
    if (sinceMs > 0 && listed.sessions.length && listed.sessions.every((item) => item.updatedAt <= sinceMs)) {
      partial = true
      break
    }
    if (!listed.hasMore || !listed.sessions.length) break
    if (listed.cursor === cursor) break
    cursor = listed.cursor
    await sleep(Number(readSetting(ctx.store, 'dswebIntervalMs')) || config.dsweb.intervalMs)
  }

  const localRows = ctx.store.listSessionIndex(account.userId).filter((row) => !row.deleted)
  const byId = new Map(localRows.map((row) => [row.id, row]))
  const byTitle = new Map()
  for (const row of localRows) {
    const title = normalizeTitle(row.title)
    if (!title) continue
    const list = byTitle.get(title) ?? []
    list.push(row)
    byTitle.set(title, list)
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
    partial,
  }
  // 部分列表不给 UI 缓存复用，避免「刷新列表」只看到一小截
  if (!partial) LIBRARY.set(key, result)
  return result
}

const itemsFromLibrary = (library, scope) =>
  library.items
    .filter((item) => (scope === 'syncable' ? item.syncable : true))
    .map((item) => ({ id: item.id, targetId: item.matchedBy === 'title' ? item.localId : item.id }))

/* ------------------------------------------------------------ 附件 */

/**
 * 同一用户的附件归档串行化：
 * 并发 worker 同时命中同一个官方文件时，先查后写会重复插入并把前一条 REPLACE 掉。
 * 这里用一条 Promise 链把「查重 + 落盘 + 打标」包起来，代价只是下载串行。
 */
const FILE_LOCKS = new Map()
const withFileLock = (userId, task) => {
  const prev = FILE_LOCKS.get(userId) || Promise.resolve()
  const run = prev.then(task, task)
  FILE_LOCKS.set(userId, run.then(() => {}, () => {}))
  return run
}

/**
 * 把官方附件下载进本地归档。
 * 命中过的官方 id 直接复用（app_files.remote_id），重复拉取不会重复下载。
 */
const archiveRemoteFiles = async (ctx, job, payload) => {
  const store = ctx.store
  const archive = ctx.files
  const stats = { downloaded: 0, reused: 0, failed: 0, skipped: 0, missing: [] }
  const pending = (payload?.messages ?? []).reduce((sum, message) => sum + (message?.files?.length ?? 0), 0)
  job.fileTotal = pending
  job.fileDone = 0
  if (pending) job.step = '下载附件 0/' + pending
  for (const message of payload?.messages ?? []) {
    for (const file of message?.files ?? []) {
      const remoteId = String(file?.remoteId || file?.id || '')
      const official = remoteId.startsWith('file-')
      if (!official) {
        // 已经是本地归档 id，保持原样
        file.archived = String(file?.id ?? '').startsWith('file_')
        delete file.signedPath
        continue
      }
      if (!archive) {
        file.archived = false
        job.fileSkipped += 1
        stats.skipped += 1
        delete file.signedPath
        continue
      }
      // 之前拉过同一个官方附件：直接复用本地副本
      const known = store.getAppFileByRemote(job.userId, remoteId)
      if (known) {
        file.remoteId = remoteId
        file.id = known.id
        file.size = known.size || file.size
        file.name = known.name || file.name
        file.mime = known.mime || file.mime
        file.kind = known.is_image ? 'image' : 'file'
        file.archived = true
        stats.reused += 1
        delete file.signedPath
        continue
      }
      if (job.withFiles === false) {
        file.archived = false
        stats.skipped += 1
        delete file.signedPath
        continue
      }
      try {
        const got = await downloadRemoteFile(account_token(job), remoteId, {
          isImage: file.kind === 'image' || /^image\//i.test(String(file.mime || '')),
          name: file.name,
          entry: file.signedPath
            ? { id: remoteId, signed_path: file.signedPath, file_name: file.name }
            : null,
        })
        const saved = archive.saveSync(job.userId, got.data, {
          name: got.name || file.name || 'attachment',
          mime: got.mime || file.mime || '',
          remoteId,
        })
        file.remoteId = remoteId
        file.id = saved.id
        file.name = saved.name || file.name
        file.mime = saved.mime || file.mime
        file.size = saved.size
        file.kind = saved.is_image ? 'image' : 'file'
        file.archived = true
        job.files += 1
        stats.downloaded += 1
      } catch (error) {
        file.archived = false
        file.remoteId = remoteId
        job.fileFailed += 1
        stats.failed += 1
        stats.missing.push(remoteId)
        if (job.fileErrors.length < 20) {
          job.fileErrors.push(`${file.name || remoteId}: ${error?.message ?? String(error)}`)
        }
      } finally {
        delete file.signedPath
        job.fileDone += 1
        if (pending) job.step = '下载附件 ' + Math.min(job.fileDone, pending) + '/' + pending
      }
    }
  }
  job.fileDone = 0
  job.fileTotal = 0
  job.step = '整理会话'
  return stats
}

/**
 * 扫描本地会话，找出「附件只有官方 id、没有本地归档」的会话。
 * 「补齐附件」任务和增量拉取的自动补拉都用它。
 */
const missingAttachmentSessions = (store, userId) => {
  const out = []
  let rows = []
  try {
    rows = store.listSessionRowsWithPayload(userId, { limit: 50000 })
  } catch {
    return out
  }
  for (const row of rows) {
    let payload = null
    try {
      payload = store.sessionPayload(row)?.payload
    } catch {
      continue
    }
    if (!payload || !Array.isArray(payload.messages)) continue
    let missing = 0
    for (const message of payload.messages) {
      for (const file of message?.files ?? []) {
        const archived = file?.archived === true || String(file?.id ?? '').startsWith('file_')
        if (archived) continue
        const remote = String(file?.remoteId ?? '')
        const id = String(file?.id ?? '')
        if (remote.startsWith('file-') || id.startsWith('file-')) missing += 1
      }
    }
    if (missing > 0) out.push({ id: row.id, missing, updatedAt: Number(row.updated_at) || 0 })
  }
  out.sort((a, b) => b.missing - a.missing || b.updatedAt - a.updatedAt)
  return out
}

/** 附件统计缓存：会话正文解压有成本，60 秒内复用 */
const ATTACHMENT_CACHE = new Map()
const attachmentSummary = (store, userId, { refresh = false } = {}) => {
  const hit = ATTACHMENT_CACHE.get(userId)
  if (!refresh && hit && Date.now() - hit.at < 60_000) return hit.value
  const sessions = []
  let total = 0
  let archived = 0
  let rows = []
  try {
    rows = store.listSessionRowsWithPayload(userId, { limit: 50000 })
  } catch {
    rows = []
  }
  for (const row of rows) {
    let payload = null
    try {
      payload = store.sessionPayload(row)?.payload
    } catch {
      continue
    }
    if (!payload || !Array.isArray(payload.messages)) continue
    let sessionMissing = 0
    for (const message of payload.messages) {
      for (const file of message?.files ?? []) {
        total += 1
        const isArchived = file?.archived === true || String(file?.id ?? '').startsWith('file_')
        if (isArchived) archived += 1
        else sessionMissing += 1
      }
    }
    if (sessionMissing > 0) sessions.push({ id: row.id, title: row.title || '', missing: sessionMissing })
  }
  sessions.sort((a, b) => b.missing - a.missing)
  const value = {
    scannedAt: Date.now(),
    sessions: rows.length,
    total,
    archived,
    missing: total - archived,
    pendingSessions: sessions.length,
    top: sessions.slice(0, 20),
  }
  ATTACHMENT_CACHE.set(userId, { at: Date.now(), value })
  return value
}

/** 同一用户自动补拉的最小间隔：避免定时任务每一轮都重试失败附件 */
const AUTO_BACKFILL_AT = new Map()
const AUTO_BACKFILL_GAP_MS = 10 * 60_000
const AUTO_BACKFILL_MAX = 300
/** 本轮失败过的会话，下一次定时拉取无条件重试；成功后再移除 */
const AUTO_BACKFILL_RETRY = new Map()

/** 任务里只存了 token 的临时引用，避免把明文令牌挂在长生命周期的 job 上 */
const account_token = (job) => job.__tokenRef?.value ?? ''

/* ------------------------------------------------------------ 任务 */

const activeJobForUser = (userId) => {
  for (const jobId of ACTIVE.values()) {
    const job = JOBS.get(jobId)
    if (job && job.userId === userId && job.status === 'running') return job
  }
  return null
}

const runJob = async (job, ctx) => {
  const { store } = ctx
  const user = job.userId
  const token = account_token(job)
  try {
    if (job.scope === 'all' || job.scope === 'syncable') {
      job.phase = 'listing'
      const sinceMs = job.scope === 'syncable' ? Number(store.getDsWebSchedule(job.accountId)?.last_sync_at) || 0 : 0
      const library = await buildLibrary(ctx, { id: job.accountId, userId: user, token }, { refresh: true, sinceMs })
      job.items = itemsFromLibrary(library, job.scope)
      job.total = job.items.length
    }
    if (job.scope === 'files') {
      // 「补齐附件」任务：只处理本地已有会话里「附件没归档」的部分，不新增会话
      job.phase = 'scanning'
      job.step = '扫描未归档附件…'
      if (!job.items.length) {
        const targets = missingAttachmentSessions(store, user)
        job.items = targets.map((target) => ({ id: target.id, targetId: target.id, backfill: true }))
        job.pendingFiles = targets.reduce((sum, target) => sum + target.missing, 0)
      }
      job.backfill = job.items.length
      job.total = job.items.length
      log.info('dsweb.backfill_start', {
        user,
        account: job.accountId,
        sessions: job.items.length,
        files: job.pendingFiles,
      })
    } else if ((job.scope === 'all' || job.scope === 'syncable') && job.withFiles !== false) {
      // 增量拉取顺带补拉「有附件没归档」的会话；失败过的会话在下一次定时拉取强制重试。
      const last = AUTO_BACKFILL_AT.get(user) || 0
      const due = Date.now() - last > AUTO_BACKFILL_GAP_MS
      const retry = AUTO_BACKFILL_RETRY.get(user)
      const retryIds = retry ? [...retry] : []
      if (due || retryIds.length) {
        const have = new Set(job.items.map((item) => String(item.targetId || item.id)))
        const retrySet = new Set(retryIds)
        const missing = missingAttachmentSessions(store, user)
        const extra = missing
          .filter((target) => !have.has(String(target.id)) && (due || retrySet.has(String(target.id))))
          .slice(0, AUTO_BACKFILL_MAX)
        if (due) AUTO_BACKFILL_AT.set(user, Date.now())
        if (extra.length) {
          job.items.push(...extra.map((target) => ({ id: target.id, targetId: target.id, backfill: true })))
          job.backfill = extra.length
          job.pendingFiles = extra.reduce((sum, target) => sum + target.missing, 0)
          job.backfillRetryIds = new Set(extra.map((target) => String(target.id)).filter((id) => retrySet.has(id)))
          log.info('dsweb.backfill_queued', { user, account: job.accountId, sessions: extra.length, retry: job.backfillRetryIds.size })
        }
        if (retry?.size) {
          const found = new Set(missing.map((target) => String(target.id)))
          for (const id of retryIds) {
            if (!found.has(id)) retry.delete(id)
          }
          if (!retry.size) AUTO_BACKFILL_RETRY.delete(user)
        }
      }
    }
    job.phase = 'pulling'
    job.total = job.items.length

    let index = 0
    const worker = async () => {
      while (index < job.items.length && !job.cancelled) {
        const item = job.items[index++]
        job.current = item.id
        job.currentTitle = item.title || item.id
        job.nextAt = 0
        job.step = '读取会话'
        try {
          const remote = await fetchRemoteConversation(token, item.id)
          // 官方偶发返回空会话（限流/风控）：直接跳过，绝不能用空内容覆盖本地
          if (!Array.isArray(remote.messages) || !remote.messages.length) {
            job.skipped += 1
            if (item.backfill) job.retrySessionIds.add(String(item.targetId || item.id))
            if (job.errors.length < 30) job.errors.push(`${item.id}: 远端返回空会话，已跳过`)
            continue
          }
          if (item.targetId && item.targetId !== remote.id) remote.id = item.targetId
          const fileStats = await withFileLock(job.userId, () => archiveRemoteFiles(ctx, job, remote))
          if (fileStats?.failed) job.retrySessionIds.add(String(item.targetId || remote.id || item.id))
          if (item.backfill) {
            job.backfillFiles += fileStats?.downloaded || 0
            job.backfillFailed += fileStats?.failed || 0
          }
          const localRow = store.getSession(user, remote.id)
          if (localRow) {
            if (job.syncMode === 'new' && !item.backfill) {
              job.skipped += 1
            } else {
              const localPayload = store.sessionPayload(localRow)?.payload
              store.upsertSessionFromServer(user, remote.id, mergePayloads(localPayload, remote))
              store.setSessionSource(user, remote.id, 'local', { origin: 'dsync', linkSource: 'ds:' + job.accountId, linkRemoteId: remote.id })
              job.touched.add(remote.id)
              job.merged += 1
            }
          } else {
            store.upsertSessionFromServer(user, remote.id, remote)
            store.setSessionSource(user, remote.id, 'local', { origin: 'dsync', linkSource: 'ds:' + job.accountId, linkRemoteId: remote.id })
            job.touched.add(remote.id)
            job.imported += 1
          }
        } catch (error) {
          job.failed += 1
          if (item.backfill) job.retrySessionIds.add(String(item.targetId || item.id))
          if (error?.code === 'invalid_token') {
            job.tokenInvalid = true
            job.cancelled = true
          }
          if (job.errors.length < 30) job.errors.push(`${item.id}: ${error?.message ?? String(error)}`)
        } finally {
          job.done += 1
          if (!job.cancelled && job.paceMs > 0) {
            job.step = '等待 ' + Math.round(job.paceMs / 1000) + ' 秒'
            job.nextAt = Date.now() + job.paceMs
            await sleep(job.paceMs)
            job.nextAt = 0
          }
          if (job.step === '等待 ' + Math.round(job.paceMs / 1000) + ' 秒') job.step = ''
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, job.concurrency) }, worker))
    if (job.tokenInvalid) {
      store.disableDsWebAuto(job.accountId)
      log.warn('dsweb.token_invalid', { user, account: job.accountId, action: 'auto_disabled' })
      job.status = 'error'
      job.error = '令牌已失效，请重新登录；该账号的定时拉取已自动关闭'
      job.phase = 'error'
      job.finishedAt = Date.now()
      return
    }
    job.status = job.cancelled ? 'cancelled' : 'done'
    job.phase = job.status
    job.finishedAt = Date.now()
    if (!job.cancelled) {
      store.touchDsWebSync(user, job.accountId, job.finishedAt)
      LIBRARY.delete(`${user}:${job.accountId}`)
      // 拉取后兜底：官方原始消息可能缺 id / 顺序错乱，客户端遇到会整条会话判为加载失败
      try {
        const repaired = repairSessions(store, user, { ids: [...(job.touched ?? [])] })
        if (repaired.changed || repaired.fixedIds || repaired.restoredAt) {
          log.info('dsweb.repair_after_pull', { user, ...repaired })
        }
      } catch (error) {
        log.warn('dsweb.repair_failed', { user, message: error?.message ?? String(error) })
      }
    }
    log.info('dsweb.pull_done', {
      user,
      account: job.accountId,
      scope: job.scope,
      origin: job.origin,
      total: job.total,
      imported: job.imported,
      merged: job.merged,
      skipped: job.skipped,
      failed: job.failed,
      files: job.files,
      fileFailed: job.fileFailed,
      backfill: job.backfill,
      backfillFiles: job.backfillFiles,
      backfillFailed: job.backfillFailed,
      queued: job.queued,
    })
  } catch (error) {
    job.status = 'error'
    job.error = error?.message ?? String(error)
    job.finishedAt = Date.now()
    log.warn('dsweb.pull_failed', { user, account: job.accountId, message: job.error })
  } finally {
    try {
      const retry = AUTO_BACKFILL_RETRY.get(job.userId) ?? new Set()
      if (!job.cancelled) {
        for (const id of job.backfillRetryIds ?? []) {
          if (!job.retrySessionIds.has(id)) retry.delete(id)
        }
      }
      for (const id of job.retrySessionIds) retry.add(id)
      if (retry.size) AUTO_BACKFILL_RETRY.set(job.userId, retry)
      else AUTO_BACKFILL_RETRY.delete(job.userId)
    } catch { /* 失败重试集合只影响下一轮补拉，不影响任务结果 */ }
    if (ACTIVE.get(job.accountId) === job.id) ACTIVE.delete(job.accountId)
    job.current = ''
    job.__tokenRef = null
    NEXT_ALLOWED.set(job.userId, Date.now() + job.paceMs)
    if (QUEUE.length) scheduleQueue(ctx)
  }
}

const startJob = (ctx, account, { scope = 'ids', items = [], syncMode = 'merge', origin = 'manual', queued = false, withFiles = true, paceMs = 0, concurrency = 1 }) => {
  if (ACTIVE.has(account.id)) return null
  if (activeJobForUser(account.userId)) return null
  const job = {
    id: randomUUID().replace(/-/g, '').slice(0, 12),
    userId: account.userId,
    accountId: account.id,
    accountLabel: account.row?.label || account.row?.account || account.id,
    scope,
    items,
    syncMode,
    origin,
    queued,
    withFiles,
    paceMs,
    concurrency,
    touched: new Set(),
    retrySessionIds: new Set(),
    backfillRetryIds: new Set(),
    status: 'running',
    phase: scope === 'ids' ? 'pulling' : 'listing',
    total: items.length,
    done: 0,
    imported: 0,
    merged: 0,
    skipped: 0,
    failed: 0,
    files: 0,
    fileFailed: 0,
    fileSkipped: 0,
    backfill: 0,
    backfillFiles: 0,
    backfillFailed: 0,
    pendingFiles: 0,
    errors: [],
    fileErrors: [],
    current: '',
    currentTitle: '',
    step: '',
    fileDone: 0,
    fileTotal: 0,
    nextAt: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    cancelled: false,
    tokenInvalid: false,
    // 只在进程内传递，不落库、不出接口
    __tokenRef: { value: account.token },
  }
  JOBS.set(job.id, job)
  ACTIVE.set(account.id, job.id)
  void runJob(job, ctx)
  return job
}

const jobView = (job) => ({
  id: job.id,
  account: job.accountId,
  accountLabel: job.accountLabel,
  status: job.status,
  phase: job.phase,
  scope: job.scope,
  origin: job.origin,
  queued: Boolean(job.queued),
  tokenInvalid: Boolean(job.tokenInvalid),
  total: job.total,
  done: job.done,
  imported: job.imported,
  merged: job.merged,
  skipped: job.skipped,
  failed: job.failed,
  files: job.files,
  fileFailed: job.fileFailed,
  fileSkipped: job.fileSkipped,
  backfill: job.backfill,
  backfillFiles: job.backfillFiles,
  backfillFailed: job.backfillFailed,
  pendingFiles: job.pendingFiles,
  current: job.current,
  currentTitle: job.currentTitle,
  step: job.step,
  fileDone: job.fileDone,
  fileTotal: job.fileTotal,
  // 异步排队时下一条还要等多久（毫秒），前端用这个显示倒计时
  nextInMs: job.nextAt ? Math.max(0, job.nextAt - Date.now()) : 0,
  errors: job.errors,
  fileErrors: job.fileErrors,
  startedAt: job.startedAt,
  finishedAt: job.finishedAt,
})

/* ------------------------------------------------------------ 异步队列 */

const queueView = (userId) =>
  QUEUE.filter((item) => item.userId === userId).map((item, index) => ({
    id: item.id,
    account: item.accountId,
    scope: item.scope,
    position: index + 1,
    queuedAt: item.queuedAt,
  }))

const enqueue = (ctx, item) => {
  if (QUEUE.some((entry) => entry.accountId === item.accountId)) {
    return QUEUE.find((entry) => entry.accountId === item.accountId)
  }
  const entry = { ...item, id: randomUUID().replace(/-/g, '').slice(0, 10), queuedAt: Date.now() }
  QUEUE.push(entry)
  scheduleQueue(ctx)
  return entry
}

const drainQueue = async (ctx) => {
  if (!QUEUE.length) return
  const next = QUEUE[0]
  const account = resolveAccount(ctx.store, next.userId, next.accountId)
  if (!account || !account.token) {
    QUEUE.shift()
    return
  }
  if (ACTIVE.has(account.id) || activeJobForUser(next.userId)) return
  const waitUntil = Number(NEXT_ALLOWED.get(next.userId)) || 0
  if (Date.now() < waitUntil) return
  QUEUE.shift()
  const prefs = ctx.store.getDsWebPrefs(next.userId)
  const pace = Number(prefs?.async_interval_sec) || 1
  startJob(ctx, account, {
    scope: next.scope,
    items: next.items,
    syncMode: next.syncMode,
    origin: next.origin,
    queued: true,
    withFiles: next.withFiles,
    paceMs: pace * 1000,
    concurrency: 1,
  })
}

const scheduleQueue = (ctx) => {
  if (queueTimer) return
  queueTimer = setTimeout(() => {
    queueTimer = null
    void drainQueue(ctx).finally(() => {
      if (QUEUE.length) scheduleQueue(ctx)
    })
  }, 2000)
  if (queueTimer.unref) queueTimer.unref()
}

/* ------------------------------------------------------------ 路由 */

const pushAccount = async (store, userId, { token, label, account, isDefault }) => {
  const listed = await listRemoteSessions(token)
  const existing = findAccountByToken(store, userId, token)
  if (existing) {
    store.setDsWebAccountToken(userId, existing.id, SecretBox.seal(token, aad(userId)), account || existing.account)
    if (label) store.updateDsWebAccount(userId, existing.id, { label })
    return { id: existing.id, reused: true, firstPage: listed.sessions.length }
  }
  const id = store.createDsWebAccount(userId, {
    tokenEnc: SecretBox.seal(token, aad(userId)),
    account: String(account ?? '').slice(0, 120),
    label: String(label ?? '').slice(0, 60),
    isDefault: Boolean(isDefault),
  })
  return { id, reused: false, firstPage: listed.sessions.length }
}

export const handleDsWeb = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const userId = auth.user.id
  const q = url.searchParams

  if (url.pathname === '/api/v1/dsweb/accounts' && req.method === 'GET') {
    json(req, res, 200, {
      accounts: listAccounts(store, userId),
      queue: queueView(userId),
      async: (() => {
        const prefs = store.getDsWebPrefs(userId)
        return { enabled: Boolean(prefs?.async_enabled), intervalSec: Number(prefs?.async_interval_sec) || 1 }
      })(),
    })
    return
  }

  if (url.pathname === '/api/v1/dsweb/accounts' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json)
    const token = normalizeToken(body?.token)
    if (!token) {
      fail(req, res, 400, 'invalid_token', '请粘贴 userToken')
      return
    }
    try {
      const result = await pushAccount(store, userId, {
        token,
        label: body?.label,
        account: body?.account,
        isDefault: body?.isDefault !== false,
      })
      store.audit(userId, 'dsweb.connect', result.id, result.reused ? '更新已有账号' : '新增账号', '')
      json(req, res, 200, { ok: true, id: result.id, reused: result.reused, firstPage: result.firstPage })
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '验证失败')
    }
    return
  }

  const accountMatch = url.pathname.match(/^\/api\/v1\/dsweb\/accounts\/([A-Za-z0-9_]+)$/)
  if (accountMatch && req.method === 'DELETE') {
    const ok = store.deleteDsWebAccount(userId, accountMatch[1])
    if (!ok) {
      fail(req, res, 404, 'not_found', '账号不存在')
      return
    }
    store.audit(userId, 'dsweb.disconnect', accountMatch[1], '', '')
    json(req, res, 200, { ok: true })
    return
  }

  if (accountMatch && req.method === 'PUT') {
    const body = await readJson(req, config.maxBody.json)
    if (body?.clearLimit) {
      store.clearDsWebLimited(accountMatch[1])
    }
    const ok = store.updateDsWebAccount(userId, accountMatch[1], {
      label: body?.label,
      isDefault: Boolean(body?.isDefault),
      enabled: body?.enabled === undefined ? undefined : Boolean(body.enabled),
    })
    if (!ok) {
      fail(req, res, 404, 'not_found', '账号不存在')
      return
    }
    json(req, res, 200, { ok: true, accounts: listAccounts(store, userId) })
    return
  }

  const scheduleMatch = url.pathname.match(/^\/api\/v1\/dsweb\/accounts\/([A-Za-z0-9_]+)\/schedule$/)
  if (scheduleMatch && (req.method === 'GET' || req.method === 'PUT')) {
    const account = resolveAccount(store, userId, scheduleMatch[1])
    if (!account) {
      fail(req, res, 404, 'not_found', '账号不存在')
      return
    }
    if (req.method === 'GET') {
      json(req, res, 200, scheduleView(account.row))
      return
    }
    const body = await readJson(req, config.maxBody.json)
    const intervalSec = Math.min(86400, Math.max(30, Math.round(Number(body?.intervalSec) || 300)))
    const mode = body?.mode === 'full' ? 'full' : 'incremental'
    store.saveDsWebSchedule(account.id, { enabled: Boolean(body?.enabled), intervalSec, mode })
    store.audit(userId, 'dsweb.schedule', account.id, `${body?.enabled ? 'on' : 'off'} / ${intervalSec}s / ${mode}`, '')
    json(req, res, 200, scheduleView(store.getDsWebSchedule(account.id)))
    return
  }

  if (url.pathname === '/api/v1/dsweb/async' && (req.method === 'GET' || req.method === 'PUT')) {
    if (req.method === 'GET') {
      const prefs = store.getDsWebPrefs(userId)
      json(req, res, 200, { enabled: Boolean(prefs?.async_enabled), intervalSec: Number(prefs?.async_interval_sec) || 1 })
      return
    }
    const body = await readJson(req, config.maxBody.json)
    const intervalSec = Math.min(3600, Math.max(1, Math.round(Number(body?.intervalSec) || 1)))
    store.saveDsWebPrefs(userId, { enabled: Boolean(body?.enabled), intervalSec })
    store.audit(userId, 'dsweb.async', userId, `${body?.enabled ? 'on' : 'off'} / ${intervalSec}s`, '')
    json(req, res, 200, { enabled: Boolean(body?.enabled), intervalSec })
    return
  }

  if (url.pathname === '/api/v1/dsweb/status' && req.method === 'GET') {
    const account = resolveAccount(store, userId, q.get('account') || '')
    json(req, res, 200, {
      connected: Boolean(account?.row && account.token),
      account: account?.row?.account ?? '',
      accountId: account?.id ?? '',
      label: account?.row?.label ?? '',
      lastSyncAt: Number(account?.row?.last_sync_at) || 0,
      activeJob: account ? (ACTIVE.get(account.id) ?? '') : '',
      schedule: scheduleView(account?.row),
      accounts: listAccounts(store, userId),
      queue: queueView(userId),
      async: (() => {
        const prefs = store.getDsWebPrefs(userId)
        return { enabled: Boolean(prefs?.async_enabled), intervalSec: Number(prefs?.async_interval_sec) || 1 }
      })(),
    })
    return
  }

  if (url.pathname === '/api/v1/dsweb/schedule' && (req.method === 'GET' || req.method === 'PUT')) {
    const account = resolveAccount(store, userId, q.get('account') || '')
    if (!account) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    if (req.method === 'GET') {
      json(req, res, 200, scheduleView(account.row))
      return
    }
    const body = await readJson(req, config.maxBody.json)
    const intervalSec = Math.min(86400, Math.max(30, Math.round(Number(body?.intervalSec) || 300)))
    const mode = body?.mode === 'full' ? 'full' : 'incremental'
    store.saveDsWebSchedule(account.id, { enabled: Boolean(body?.enabled), intervalSec, mode })
    store.audit(userId, 'dsweb.schedule', account.id, `${body?.enabled ? 'on' : 'off'} / ${intervalSec}s / ${mode}`, '')
    json(req, res, 200, scheduleView(store.getDsWebSchedule(account.id)))
    return
  }

  if (url.pathname === '/api/v1/dsweb/login/start' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json).catch(() => ({}))
    try {
      const id = await startBrowserLogin({
        store,
        userId,
        dataDir: config.dataDir,
        label: String(body?.label ?? '').slice(0, 60),
      })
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
      const result = await pushAccount(store, userId, {
        token,
        label: body?.label,
        account: body?.account,
        isDefault: true,
      })
      store.audit(userId, 'dsweb.connect', result.id, `首屏 ${result.firstPage} 条`, '')
      json(req, res, 200, { ok: true, id: result.id, firstPage: result.firstPage, hasMore: false })
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '验证失败')
    }
    return
  }

  // 旧接口：断开默认账号
  if (url.pathname === '/api/v1/dsweb/token' && req.method === 'DELETE') {
    const row = store.getDefaultDsWebAccount(userId)
    if (row) store.deleteDsWebAccount(userId, row.id)
    store.audit(userId, 'dsweb.disconnect', row?.id ?? '', '', '')
    json(req, res, 200, { ok: true })
    return
  }

  if (url.pathname === '/api/v1/dsweb/sessions' && req.method === 'GET') {
    const account = resolveAccount(store, userId, q.get('account') || '')
    if (!account?.token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    try {
      const listed = await listRemoteSessions(account.token, q.get('cursor') ?? '')
      json(req, res, 200, listed)
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '读取失败')
    }
    return
  }

  if (url.pathname === '/api/v1/dsweb/library' && req.method === 'GET') {
    const account = resolveAccount(store, userId, q.get('account') || '')
    if (!account?.token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    try {
      const library = await buildLibrary(ctx, account, { refresh: q.get('refresh') === '1' })
      json(req, res, 200, {
        account: account.id,
        items: library.items,
        total: library.total,
        syncable: library.syncable,
        fetchedAt: library.at,
        activeJob: ACTIVE.get(account.id) ?? '',
      })
    } catch (error) {
      fail(req, res, 400, error?.code || 'dsweb_failed', error?.message ?? '读取失败')
    }
    return
  }

  if (url.pathname === '/api/v1/dsweb/attachments' && req.method === 'GET') {
    // 附件归档情况：给 WebUI 的「补齐缺失附件」按钮用
    const account = resolveAccount(store, userId, q.get('account') || '')
    const summary = attachmentSummary(store, userId, { refresh: q.get('refresh') === '1' })
    json(req, res, 200, {
      ...summary,
      account: account?.id ?? '',
      connected: Boolean(account?.token),
      activeJob: account ? (ACTIVE.get(account.id) ?? '') : '',
    })
    return
  }

  if (url.pathname === '/api/v1/dsweb/backfill' && req.method === 'POST') {
    // 补齐「只有官方 id、没有本地归档」的附件；可传 ids 只处理指定会话
    const body = await readJson(req, config.maxBody.json).catch(() => ({}))
    const account = resolveAccount(store, userId, body?.account || '')
    if (!account?.token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    if (!ctx.files) {
      fail(req, res, 400, 'files_disabled', '附件归档未启用（RELAY_FILES_ENABLED=0）')
      return
    }
    // 允许只补指定会话（调试/单个补拉用），默认扫描全部
    const ids = Array.isArray(body?.ids)
      ? body.ids.filter((id) => typeof id === 'string' && id).slice(0, 2000)
      : []
    const wanted = ids.length ? new Set(ids) : null
    const targets = missingAttachmentSessions(store, userId).filter((target) => !wanted || wanted.has(target.id))
    if (!targets.length) {
      json(req, res, 200, { job: '', total: 0, pendingFiles: 0, nothingTodo: true })
      return
    }
    const pendingFiles = targets.reduce((sum, target) => sum + target.missing, 0)
    // 已有任务在跑（定时拉取/自动补拉）时不报 busy，直接排队，任务结束后自动开始
    if (ACTIVE.has(account.id) || activeJobForUser(userId)) {
      const running = activeJobForUser(userId)
      const entry = enqueue(ctx, {
        userId,
        accountId: account.id,
        scope: 'files',
        items: [],
        syncMode: 'merge',
        withFiles: true,
        origin: 'manual',
      })
      store.audit(userId, 'dsweb.backfill', account.id, `queued sessions=${targets.length} files=${pendingFiles}`, '')
      json(req, res, 202, {
        queued: true,
        id: entry?.id ?? '',
        position: queueView(userId).find((item) => item.id === entry?.id)?.position ?? 1,
        job: running?.id ?? '',
        total: targets.length,
        pendingFiles,
        scope: 'files',
      })
      return
    }
    const items = targets.map((target) => ({ id: target.id, targetId: target.id, backfill: true }))
    const prefs = store.getDsWebPrefs(userId)
    const paceSec = Math.max(1, Number(prefs?.async_interval_sec) || 1)
    const job = startJob(ctx, account, {
      scope: 'files',
      items,
      syncMode: 'merge',
      withFiles: true,
      origin: 'manual',
      paceMs: Math.max(Number(readSetting(store, 'dswebIntervalMs')) || config.dsweb.intervalMs, 400),
      concurrency: 1,
    })
    if (!job) {
      fail(req, res, 409, 'busy', '已有拉取任务在运行')
      return
    }
    job.pendingFiles = pendingFiles
    store.audit(userId, 'dsweb.backfill', account.id, `sessions=${job.items.length} files=${pendingFiles}`, '')
    json(req, res, 202, {
      job: job.id,
      total: job.total,
      pendingFiles,
      scope: job.scope,
    })
    return
  }

  if (url.pathname === '/api/v1/dsweb/pull' && req.method === 'POST') {
    const body = await readJson(req, config.maxBody.json)
    const account = resolveAccount(store, userId, body?.account || '')
    if (!account?.token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    const prefs = store.getDsWebPrefs(userId)
    const asyncEnabled = Boolean(prefs?.async_enabled)
    const firstPull = !Number(account.row.last_sync_at)
    const paceSec = Math.max(1, Number(prefs?.async_interval_sec) || 1)
    const asyncPace = asyncEnabled && firstPull

    const syncMode = body?.mode === 'new' ? 'new' : 'merge'
    // 附件随会话一起下载已是固定行为，不再由调用方关闭
    const withFiles = true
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
      const library = LIBRARY.get(`${userId}:${account.id}`)
      const byId = new Map((library?.items ?? []).map((item) => [item.id, item]))
      items = ids.map((id) => {
        const hit = byId.get(id)
        return { id, targetId: hit?.matchedBy === 'title' ? hit.localId : id }
      })
    }

    const base = { scope, items, syncMode, withFiles }
    // 手动拉取优先：正在跑的自动任务先停下，避免两个任务同时打官方接口
    const runningJob = activeJobForUser(userId)
    if (runningJob && runningJob.origin === 'auto') {
      runningJob.cancelled = true
      log.info('dsweb.auto_preempted', { user: userId, account: account.id, job: runningJob.id })
    }
    const busyManual = runningJob && runningJob.origin !== 'auto' ? runningJob : null
    // 异步模式：首次拉取按自定义间隔逐条跑，已有任务时排队而不是报 busy
    if (asyncPace) {
      if (busyManual) {
        const entry = enqueue(ctx, { ...base, userId, accountId: account.id, origin: 'manual' })
        json(req, res, 202, {
          queued: true,
          id: entry?.id ?? '',
          position: queueView(userId).find((item) => item.id === entry?.id)?.position ?? 0,
          total: items.length,
          scope,
        })
        return
      }
      const job = startJob(ctx, account, {
        ...base,
        origin: 'manual',
        paceMs: paceSec * 1000,
        concurrency: 1,
      })
      if (!job) {
        const entry = enqueue(ctx, { ...base, userId, accountId: account.id, origin: 'manual' })
        json(req, res, 202, { queued: true, id: entry?.id ?? '', position: 1, total: items.length, scope })
        return
      }
      json(req, res, 202, { job: job.id, total: job.total, scope, paceSec })
      return
    }

    if (busyManual) {
      const running = busyManual
      json(req, res, 409, {
        error: '已有拉取任务在运行',
        code: 'busy',
        job: running?.id ?? '',
        total: running?.total ?? 0,
        done: running?.done ?? 0,
      })
      return
    }
    const job = startJob(ctx, account, {
      ...base,
      origin: 'manual',
      paceMs: Number(readSetting(store, 'dswebIntervalMs')) || config.dsweb.intervalMs,
      concurrency: Math.min(8, Math.max(1, Number(readSetting(store, 'dswebConcurrency')) || config.dsweb.concurrency)),
    })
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
    json(req, res, 200, jobView(job))
    return
  }

  const cancelJobMatch = url.pathname.match(/^\/api\/v1\/dsweb\/pull\/([A-Za-z0-9]+)\/cancel$/)
  if (cancelJobMatch && req.method === 'POST') {
    const job = JOBS.get(cancelJobMatch[1])
    if (!job || job.userId !== userId) {
      fail(req, res, 404, 'not_found', '任务不存在或已过期')
      return
    }
    if (job.status === 'running') job.cancelled = true
    json(req, res, 200, jobView(job))
    return
  }

  /* ------------------------------------------------------------ 语音（实验性） */

  if (url.pathname === '/api/v1/dsweb/voice/voices' && req.method === 'GET') {
    const account = resolveAccount(store, userId, q.get('account') || '')
    if (!account?.token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    try {
      const voices = await listVoices(account.token)
      json(req, res, 200, { voices, experimental: true })
    } catch (error) {
      fail(req, res, error?.status || 400, error?.code || 'voice_failed', error?.message ?? '读取失败')
    }
    return
  }

  if (url.pathname === '/api/v1/dsweb/voice/asr' && req.method === 'POST') {
    const account = resolveAccount(store, userId, q.get('account') || '')
    if (!account?.token) {
      fail(req, res, 400, 'not_connected', '还没有连接 DeepSeek 账号')
      return
    }
    let body
    try {
      body = await readRawBody(req, 10 * 1024 * 1024)
    } catch (error) {
      fail(req, res, 413, 'payload_too_large', error.message)
      return
    }
    try {
      const parsed = parsePcm(body)
      const out = await transcribePcm(account.token, parsed.pcm, { rate: parsed.rate })
      json(req, res, 200, out)
    } catch (error) {
      fail(req, res, error?.status || 500, error?.code || 'voice_failed', error?.message ?? '识别失败')
    }
    return
  }

  fail(req, res, 404, 'not_found', '接口不存在')
}

/** 语音上传是裸 PCM/WAV，不走 JSON 解析 */
const readRawBody = (req, limit) =>
  new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('音频超过 10MB 上限'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })

/** 定时拉取：每 10 秒扫描一次，每个账号按自己的间隔触发增量/全量任务 */
export const startDsWebScheduler = (ctx) => {
  const timer = setInterval(() => {
    let rows = []
    try {
      rows = ctx.store.listAutoDsWeb()
    } catch {
      return
    }
    for (const row of rows) {
      if (ACTIVE.has(row.id)) continue
      if (activeJobForUser(row.user_id)) continue
      // 手动拉取在排队时也不要让自动任务插进来（排队任务没有 ACTIVE，单靠上面两行挡不住）
      if (QUEUE.some((entry) => entry.userId === row.user_id)) continue
      const intervalMs = Math.max(30, Number(row.auto_interval_sec) || 300) * 1000
      const lastRun = Number(row.auto_last_run) || 0
      if (Date.now() - lastRun < intervalMs) continue
      let token = ''
      try {
        token = SecretBox.open(row.token_enc, aad(row.user_id))
      } catch {
        continue
      }
      if (!token) continue
      ctx.store.touchDsWebAutoRun(row.id, Date.now())
      const account = { id: row.id, userId: row.user_id, token, row }
      const job = startJob(ctx, account, {
        scope: row.auto_mode === 'full' ? 'all' : 'syncable',
        syncMode: 'merge',
        origin: 'auto',
        paceMs: Number(readSetting(ctx.store, 'dswebIntervalMs')) || config.dsweb.intervalMs,
        concurrency: Math.min(8, Math.max(1, Number(readSetting(ctx.store, 'dswebConcurrency')) || config.dsweb.concurrency)),
      })
      if (job) log.info('dsweb.auto_start', { user: row.user_id, account: row.id, job: job.id, scope: job.scope })
    }
  }, 10_000)
  timer.unref()
  return timer
}



