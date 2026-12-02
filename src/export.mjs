/**
 * 批量导出会话（迁移 / 新设备首次拉取用）。
 *
 * 设计目标：
 *   - 一次请求拿一页（默认 50 条）完整 payload，而不是「索引 1 次 + 每条 1 次」；
 *   - 游标按不可变的会话 id 做 keyset 扫描，断点续传不会漏读/重复；
 *   - 每页按解码后的字节数封顶，避免一条 24MB 的会话把手机撑爆；
 *   - 附件直接在返回里带下载票据，省掉「每个文件先签票」的往返；
 *   - 可选 NDJSON + gzip 流式输出，客户端可以边收边写库。
 *
 * 兼容性：只新增接口，不改现有 /sync/* 与 /files/* 的行为。
 */
import { createGzip } from 'node:zlib'
import { config } from './config.mjs'
import { fail, json } from './http.mjs'

const CURSOR_PREFIX = 'v1:'
const FILE_BASE = '/api/v1/files/content'

const clamp = (value, min, max, fallback) => {
  // Number(null) === 0，不能直接 Number()；缺省时必须用默认值
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** 游标对客户端不透明：base64url("v1:<lastId>")，将来换排序方式也不会破坏旧客户端 */
const encodeCursor = (id) => Buffer.from(`${CURSOR_PREFIX}${id}`).toString('base64url')
const decodeCursor = (raw) => {
  if (!raw) return ''
  try {
    const text = Buffer.from(String(raw), 'base64url').toString('utf8')
    if (!text.startsWith(CURSOR_PREFIX)) return null
    return text.slice(CURSOR_PREFIX.length)
  } catch {
    return null
  }
}

/** 收集 payload 里引用到的归档附件 id（兼容 id / storageId 两种写法） */
const collectFileIds = (payload) => {
  const ids = new Set()
  for (const message of payload?.messages ?? []) {
    for (const file of message?.files ?? []) {
      const id = typeof file?.id === 'string' ? file.id : file?.storageId
      if (typeof id === 'string' && id.startsWith('file_')) ids.add(id)
    }
  }
  return ids
}

/** 把票据写回每条消息的 files[]，客户端不需要再做 id → url 的映射 */
const attachFileUrls = (payload, metaById, archive, userId) => {
  const issued = new Map()
  for (const message of payload?.messages ?? []) {
    for (const file of message?.files ?? []) {
      const id = typeof file?.id === 'string' ? file.id : file?.storageId
      if (typeof id !== 'string' || !id.startsWith('file_')) continue
      const meta = metaById.get(id)
      if (!meta) {
        // 归档里没有原件（旧占位/已删除），明确告诉客户端，避免它一直重试
        file.archived = false
        continue
      }
      const ticket = archive.sign(userId, id, 'r')
      const url = `${FILE_BASE}?file_id=${encodeURIComponent(id)}&p=${ticket.p}&t=${ticket.t}&ty=${ticket.ty}`
      file.url = url
      file.expiresAt = ticket.t
      file.archived = true
      issued.set(id, { url, expiresAt: ticket.t })
      // 占位条目常常 size=0 / mime 为空，用归档元数据补齐
      if (!file.size) file.size = meta.size
      if (!file.name) file.name = meta.name
      if (!file.mime && !file.mimeType) file.mimeType = meta.mime
    }
  }
  return issued
}

const sendNdjson = async (req, res, metaLine, items, endLine) => {
  const useGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] ?? ''))
  const sink = useGzip ? createGzip({ level: 5 }) : res
  const headers = {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
    Vary: 'Accept-Encoding',
  }
  if (useGzip) headers['Content-Encoding'] = 'gzip'
  res.writeHead(200, headers)
  if (useGzip) {
    sink.on('error', () => {})
    sink.pipe(res)
  }
  let closed = false
  res.on('close', () => {
    closed = true
    if (useGzip) sink.destroy()
  })
  const write = (obj) =>
    new Promise((resolve) => {
      if (closed || res.writableEnded) return resolve()
      const line = `${JSON.stringify(obj)}\n`
      if (sink.write(line)) return resolve()
      sink.once('drain', resolve)
    })

  await write(metaLine)
  for (const item of items) {
    if (closed) break
    await write(item)
  }
  if (!closed) await write(endLine)
  if (useGzip) sink.end()
  else if (!res.writableEnded) res.end()
}

export const handleSyncExport = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const user = auth.user
  const archive = ctx.files
  if (!archive && url.searchParams.get('withFiles') !== '0') {
    fail(req, res, 503, 'files_disabled', '文件归档未启用；可加 withFiles=0 只导出文字')
    return
  }

  const limit = clamp(url.searchParams.get('limit'), 1, 200, 50)
  const maxBytes = clamp(url.searchParams.get('maxBytes'), 64 * 1024, 32 * 1024 * 1024, 8 * 1024 * 1024)
  const withFiles = url.searchParams.get('withFiles') !== '0'
  const format = url.searchParams.get('format') === 'ndjson' ? 'ndjson' : 'json'
  const afterId = decodeCursor(url.searchParams.get('cursor'))
  if (afterId === null) {
    fail(req, res, 400, 'invalid_cursor', 'cursor 不合法，请从上一页原样带回')
    return
  }

  const started = Date.now()
  // 多取一条用来判断 hasMore，避免额外 count 查询
  const rows = store.exportSessionsAfter(user.id, afterId, limit + 1)
  const page = []
  let bytes = 0
  for (const row of rows) {
    if (page.length >= limit) break
    const size = Number(row.size ?? 0)
    // 至少返回一条，否则超大单条会永远无法推进游标
    if (page.length > 0 && bytes + size > maxBytes) break
    page.push(row)
    bytes += size
  }
  const hasMore = rows.length > page.length

  const items = []
  const fileTtlAt = Date.now() + config.files.tokenTtlMs
  for (const row of page) {
    const payload = store.sessionPayload({ ...row, deleted: 0 })?.payload ?? null
    let fileMeta = []
    if (payload && withFiles) {
      const ids = collectFileIds(payload)
      if (ids.size) {
        const meta = new Map(store.appFilesByIds(user.id, [...ids]).map((item) => [item.id, item]))
        const issued = attachFileUrls(payload, meta, archive, user.id)
        fileMeta = [...ids].map((id) => {
          const item = meta.get(id)
          if (!item) return { id, archived: false }
          const ticket = issued.get(id) ?? {}
          return {
            id,
            name: item.name,
            mime: item.mime,
            size: item.size,
            isImage: Boolean(item.is_image),
            archived: true,
            url: ticket.url,
            expiresAt: ticket.expiresAt,
          }
        })
      }
    }
    items.push({
      id: row.id,
      rev: row.rev,
      updatedAt: row.updated_at,
      title: payload?.title || row.title || '',
      pinned: Boolean(row.pinned),
      size: Number(row.size ?? 0),
      payload,
      files: fileMeta,
      // payload 解码失败时也要告诉客户端，而不是悄悄少一条
      unreadable: payload === null,
    })
  }

  const last = items[items.length - 1]
  const cursor = last ? encodeCursor(last.id) : ''
  const total = store.countSessions(user.id)
  const response = {
    version: 1,
    items,
    cursor,
    hasMore,
    count: items.length,
    bytes,
    total,
    fileTtlMs: config.files.tokenTtlMs,
    serverTime: Date.now(),
    ms: Date.now() - started,
  }

  if (format === 'ndjson') {
    await sendNdjson(
      req,
      res,
      { type: 'meta', version: 1, total, fileTtlMs: config.files.tokenTtlMs, serverTime: response.serverTime },
      items.map((item) => ({ type: 'session', ...item })),
      { type: 'end', cursor, hasMore, count: items.length, bytes, ms: response.ms, fileExpiresAt: fileTtlAt }
    )
    return
  }
  json(req, res, 200, response)
}
