/**
 * 导入客户端导出的聊天记录（deepseek_data-*.zip）。
 *
 * 真实导出包可能有 200MB+、上千个条目、图片单张 5MB，
 * 因此这里**只索引中央目录，按条目按需解压**，绝不整包读进内存。
 *
 * 导出结构（format version 3）：
 *   manifest.json             { export_format_version }
 *   chat_session_index.json   [{ id, title, pinned, message_count, inserted_at, updated_at }]
 *   chat_sessions/{id}.json   { id, title, current_message_id, messages: [ { id, parent_id, role, fragments } ] }
 *   chat_sessions/{id}_files/…  由 FileEntry.export_path 指向的图片条目
 *
 * 消息是棵树（分支靠 parent_id），按 current_message_id 回溯得到当前线性路径，
 * 与服务端会话 payload 的 messages 数组一一对应。
 */
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'

const EOCD_SIG = 0x06054b50
const CEN_SIG = 0x02014b50
const LOC_SIG = 0x04034b50

/** 从文件尾部找到 EOCD，读出中央目录并建索引（不解压任何条目） */
export const openZipFile = (filePath) => {
  const fd = openSync(filePath, 'r')
  try {
    const size = fstatSync(fd).size
    if (size < 22) throw new Error('文件太小，不是有效的 zip')
    // 防 zip 炸弹：条目数、中央目录体积、单条解压体积与总解压体积都有上限
    const MAX_ENTRIES = 200_000
    const MAX_CD = 64 * 1024 * 1024
    const MAX_ENTRY = 256 * 1024 * 1024
    const MAX_TOTAL = 2 * 1024 * 1024 * 1024
    let totalOut = 0

    const tailLen = Math.min(size, 65558)
    const tail = Buffer.allocUnsafe(tailLen)
    readSync(fd, tail, 0, tailLen, size - tailLen)

    let eocd = -1
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === EOCD_SIG) {
        eocd = i
        break
      }
    }
    if (eocd < 0) throw new Error('找不到 zip 目录结尾，可能不是 zip 文件')

    const count = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 zip64 归档')
    if (count > MAX_ENTRIES) throw new Error('zip 条目过多，已拒绝')
    if (cdSize > MAX_CD) throw new Error('zip 中央目录过大，已拒绝')

    const cd = Buffer.allocUnsafe(cdSize)
    readSync(fd, cd, 0, cdSize, cdOffset)

    const entries = new Map()
    let p = 0
    for (let i = 0; i < count; i += 1) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== CEN_SIG) break
      const method = cd.readUInt16LE(p + 10)
      const compSize = cd.readUInt32LE(p + 20)
      const rawSize = cd.readUInt32LE(p + 24)
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      const localOffset = cd.readUInt32LE(p + 42)
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen)
      p += 46 + nameLen + extraLen + commentLen
      // 只记本地头偏移；真正读取时再算 dataStart（本地头的 name/extra 长度与中央目录可能不同）
      entries.set(name, { method, compSize, rawSize, localOffset })
    }

    return {
      size,
      entries,
      read(name) {
        const entry = entries.get(name)
        if (!entry) return null
        if (entry.compSize > MAX_ENTRY || entry.rawSize > MAX_ENTRY) {
          throw new Error('zip 内单个文件过大，已拒绝')
        }
        const head = Buffer.allocUnsafe(30)
        readSync(fd, head, 0, 30, entry.localOffset)
        if (head.readUInt32LE(0) !== LOC_SIG) return null
        const lNameLen = head.readUInt16LE(26)
        const lExtraLen = head.readUInt16LE(28)
        const start = entry.localOffset + 30 + lNameLen + lExtraLen
        const raw = Buffer.allocUnsafe(entry.compSize)
        readSync(fd, raw, 0, entry.compSize, start)
        let data = null
        if (entry.method === 0) data = raw
        else if (entry.method === 8) data = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY })
        if (!data) return null
        totalOut += data.length
        if (totalOut > MAX_TOTAL) throw new Error('zip 解压总量超过上限，已拒绝')
        return data
      },
      close() {
        try {
          closeSync(fd)
        } catch {
          /* 已关闭 */
        }
      },
    }
  } catch (error) {
    try {
      closeSync(fd)
    } catch {
      /* ignore */
    }
    throw error
  }
}

/** 内存缓冲版本：测试与小包用，接口与 openZipFile 一致 */
export const openZipBuffer = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('文件太小，不是有效的 zip')
  const entries = new Map()
  let eocd = -1
  const floor = Math.max(0, buf.length - 65558)
  for (let i = buf.length - 22; i >= floor; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('找不到 zip 目录结尾，可能不是 zip 文件')
  const count = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 zip64 归档')
  let p = cdOffset
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CEN_SIG) break
    const method = buf.readUInt16LE(p + 10)
    const compSize = buf.readUInt32LE(p + 20)
    const rawSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + commentLen
    entries.set(name, { method, compSize, rawSize, localOffset })
  }
  return {
    size: buf.length,
    entries,
    read(name) {
      const entry = entries.get(name)
      if (!entry) return null
      const lNameLen = buf.readUInt16LE(entry.localOffset + 26)
      const lExtraLen = buf.readUInt16LE(entry.localOffset + 28)
      const start = entry.localOffset + 30 + lNameLen + lExtraLen
      const raw = buf.subarray(start, start + entry.compSize)
      if (entry.method === 0) return Buffer.from(raw)
      if (entry.method === 8) return inflateRawSync(raw)
      return null
    },
    close() {},
  }
}

const asText = (fragment) => (typeof fragment?.content === 'string' ? fragment.content : '')

/** 一条导出消息 → 服务端 payload 的一条消息 */
const toMessage = (item, resolveImage) => {
  const fragments = Array.isArray(item?.fragments) ? item.fragments : []
  const at = Date.parse(item?.inserted_at ?? '') || 0
  if (item?.role === 'USER') {
    const text = fragments.filter((f) => f?.type === 'REQUEST').map(asText).join('\n')
    const files = []
    for (const f of fragments) {
      if (f?.type !== 'FILE' || !Array.isArray(f.files)) continue
      for (const entry of f.files) {
        const stored = resolveImage?.(entry) ?? null
        files.push({
          id: stored?.id ?? '',
          kind: entry?.is_image ? 'image' : 'file',
          name: String(entry?.file_name ?? '附件').slice(0, 160),
          mime: stored?.mime ?? '',
          size: Number(entry?.file_size ?? 0) || 0,
          width: Number(entry?.width ?? 0) || 0,
          height: Number(entry?.height ?? 0) || 0,
        })
      }
    }
    return { role: 'user', content: text, files, createdAt: at || undefined }
  }

  const blocks = []
  for (const f of fragments) {
    const body = asText(f)
    if (f?.type === 'THINK' && body) blocks.push({ type: 'thinking', text: body })
    else if (f?.type === 'RESPONSE' && body) blocks.push({ type: 'text', text: body })
    // 服务端模板（超限/过载）不是模型回答，单独标出来，避免和正文混在一起
    else if (f?.type === 'TEMPLATE_RESPONSE' && body) blocks.push({ type: 'text', text: body, template: true })
    else if (f?.type === 'TIP' && body) blocks.push({ type: 'note', text: body, style: f.style ?? 'INFO' })
    else if (f?.type === 'CONTENT_RISK' && body) blocks.push({ type: 'note', text: body, style: f.style ?? 'WARNING' })
    else if (f?.type === 'TOOL_SEARCH') {
      blocks.push({
        type: 'search',
        query: Array.isArray(f.queries) ? f.queries.join(' / ').slice(0, 200) : '',
        results: Array.isArray(f.results)
          ? f.results.slice(0, 12).map((r) => ({
              title: String(r?.title ?? '').slice(0, 160),
              url: String(r?.url ?? '').slice(0, 600),
              snippet: String(r?.snippet ?? '').slice(0, 240),
            }))
          : [],
      })
    } else if (f?.type === 'TOOL_IMAGE_SEARCH') {
      blocks.push({
        type: 'image_search',
        query: '',
        results: Array.isArray(f.results)
          ? f.results.slice(0, 12).map((r) => ({
              title: String(r?.title ?? '').slice(0, 160),
              url: String(r?.source_page_url ?? r?.url ?? '').slice(0, 600),
              snippet: String(r?.snippet ?? '').slice(0, 240),
            }))
          : [],
      })
    } else if (f?.type === 'TOOL_OPEN') {
      blocks.push({ type: 'tool_open', name: f.title ? `打开：${String(f.title).slice(0, 40)}` : '打开网页' })
    }
  }
  const thinking = blocks.filter((b) => b.type === 'thinking').map((b) => b.text).join('')
  return {
    role: 'assistant',
    blocks,
    thinking: thinking || null,
    status: 'done',
    model: null,
    createdAt: at || undefined,
  }
}

/** 沿 parent_id 回溯 current_message_id，得到当前分支的线性消息序列 */
export const linearize = (session) => {
  const list = Array.isArray(session?.messages) ? session.messages : []
  const byId = new Map()
  for (const m of list) byId.set(Number(m?.id), m)
  const chain = []
  const seen = new Set()
  let cursor = byId.get(Number(session?.current_message_id))
  // 兜底：没有 current_message_id 时按数组顺序全收
  if (!cursor) return list
  while (cursor && !seen.has(Number(cursor.id))) {
    seen.add(Number(cursor.id))
    chain.unshift(cursor)
    cursor = cursor.parent_id == null ? null : byId.get(Number(cursor.parent_id))
  }
  return chain
}

const titleOf = (session, messages) => {
  const explicit = typeof session?.title === 'string' ? session.title.trim() : ''
  if (explicit) return explicit.slice(0, 255)
  const firstUser = messages.find((m) => m.role === 'user' && m.content)
  if (!firstUser) return '导入的会话'
  const text = firstUser.content.replace(/\s+/g, ' ').trim()
  return text.length > 48 ? `${text.slice(0, 48)}…` : text || '导入的会话'
}

/** 列出归档里的会话条目名（不含图片等附属条目） */
export const listSessionEntries = (archive) =>
  [...archive.entries.keys()].filter((n) => /^chat_sessions\/[^/]+\.json$/.test(n))

/**
 * 执行导入。archive 来自 openZipFile / openZipBuffer。
 * onProgress 每处理完一条调用一次，用于 WebUI 进度条。
 */
export const importArchive = async (
  archive,
  { store, files, userId, includeImages = true, overwrite = false, floorUpdatedAt = null, onProgress }
) => {
  const manifest = archive.read('manifest.json')
  if (!manifest) throw new Error('缺少 manifest.json，这不是聊天记录导出包')

  const index = new Map()
  const indexRaw = archive.read('chat_session_index.json')
  if (indexRaw) {
    try {
      for (const entry of JSON.parse(indexRaw.toString('utf8'))) {
        if (entry?.id) index.set(String(entry.id), entry)
      }
    } catch {
      /* 索引坏了不致命，逐文件解析即可 */
    }
  }

  const sessionFiles = listSessionEntries(archive)
  if (!sessionFiles.length) throw new Error('归档里没有 chat_sessions/*.json')

  const result = { imported: 0, skipped: 0, failed: 0, images: 0, total: sessionFiles.length, sessions: [], errors: [] }

  for (let i = 0; i < sessionFiles.length; i += 1) {
    const name = sessionFiles[i]
    const tick = (extra) => onProgress?.({ done: i + 1, total: sessionFiles.length, stage: 'importing', ...extra })
    let session
    try {
      const buf = archive.read(name)
      if (!buf) throw new Error('条目读取失败')
      session = JSON.parse(buf.toString('utf8'))
    } catch {
      result.failed += 1
      if (result.errors.length < 30) result.errors.push(`${name}: JSON 解析失败`)
      tick()
      continue
    }

    const id = String(session?.id ?? name.replace(/^chat_sessions\/|\.json$/g, ''))
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) {
      result.failed += 1
      if (result.errors.length < 30) result.errors.push(`${name}: 会话 id 不合法`)
      tick()
      continue
    }

    // 默认「全部导入」：同名也覆盖。只有显式关闭覆盖时才做 LWW 跳过，
    // 否则用户拿历史归档恢复时会发现一大半记录被跳过。
    const current = store.getSession(userId, id)
    const incomingUpdated = Date.parse(session?.updated_at ?? index.get(id)?.updated_at ?? '') || 0
    if (!overwrite && current && Number(current.updated_at) >= incomingUpdated) {
      result.skipped += 1
      tick({ title: '(服务端副本更新，跳过)' })
      continue
    }

    try {
      const chain = linearize(session)
      // 图片导出条目顺便落到文件归档，之后 WebUI 才能显示缩略图
      const resolveImage = (entry) => {
        if (!includeImages) return null
        if (!entry?.export_path || !entry.is_image) return null
        const data = archive.read(String(entry.export_path))
        if (!data || !data.length) return null
        try {
          const stored = files ? files.saveSync(userId, data, { name: entry.file_name, mime: '' }) : null
          if (stored) result.images += 1
          return stored
        } catch {
          return null
        }
      }
      const messages = chain.map((m) => toMessage(m, resolveImage)).filter((m) => {
        if (m.role === 'user') return Boolean(m.content) || m.files.length > 0
        return m.blocks.length > 0
      })

      // 客户端用 updatedAt 做 LWW：如果本地副本比归档新，它会拒绝采纳导入内容。
      // 同 id 且服务端原本有更新的副本时，把导入时间抬到「原时间 + 1ms」，
      // 既保证客户端愿意覆盖，又不至于把历史时间改成当前时刻。
      const floor = floorUpdatedAt && typeof floorUpdatedAt.get === 'function'
        ? Number(floorUpdatedAt.get(id) ?? 0) || 0
        : 0
      const finalUpdated = Math.max(incomingUpdated, floor > 0 ? floor + 1 : 0) || Date.now()
      const payload = {
        id,
        title: titleOf(session, messages),
        createdAt: Date.parse(session?.inserted_at ?? '') || finalUpdated || Date.now(),
        updatedAt: finalUpdated,
        messages,
      }
      store.upsertSessionFromServer(userId, id, payload)
      result.imported += 1
      if (result.sessions.length < 20) {
        result.sessions.push({ id, title: payload.title, messages: messages.length })
      }
      tick({ title: payload.title })
    } catch (error) {
      result.failed += 1
      if (result.errors.length < 30) result.errors.push(`${name}: ${error?.message ?? String(error)}`)
      tick()
    }
  }
  return result
}
