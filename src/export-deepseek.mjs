/**
 * 把服务端会话导出成 DeepSeek 官方客户端的 `deepseek_data-*.zip`（format v3）。
 *
 * 目标：导出包能直接被官方客户端 / 本项目导入器读回去，包含正文、思考、联网搜索、
 * 工具块与附件原件。结构与真实导出包一致：
 *   manifest.json                  { "export_format_version": 3 }
 *   chat_session_index.json        [{ id,title,pinned,message_count,inserted_at,updated_at }]
 *   chat_sessions/{id}.json        { id,title,pinned,current_message_id,inserted_at,updated_at,messages }
 *   chat_sessions/{id}_files/...   附件原件，由 FILE 片段的 export_path 指向
 *
 * 全程流式：会话 JSON 逐条压缩写入，附件边读边写，内存与库大小无关。
 */
import { createReadStream, existsSync } from 'node:fs'
import { log } from './http.mjs'
import { ZipWriter } from './zip-writer.mjs'
import { normalizeMessages } from './session-shape.mjs'

const safeName = (name) =>
  String(name ?? '')
    .replace(/[\r\n\x00]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 150) || 'file'

const iso = (ms) => new Date(Number(ms) || Date.now()).toISOString()

const fileIdOf = (file) => {
  const id = typeof file?.id === 'string' ? file.id : file?.storageId
  return typeof id === 'string' && id.startsWith('file_') ? id : ''
}

/** 一条服务端消息 → 官方格式的 message（id/parent_id 线性递增，时间戳由调用方保证递增） */
const toDeepSeekMessage = (message, id, parentId, atMs) => {
  const at = Number(atMs) || Date.now()
  const fragments = []
  let thinking = false
  let search = false

  if (message?.role === 'user') {
    if (typeof message.content === 'string' && message.content) {
      fragments.push({ type: 'REQUEST', content: message.content })
    }
    const files = []
    let externalIndex = 0
    for (const file of message.files ?? []) {
      const fileId = fileIdOf(file)
      // 没有本地归档 id 的附件（上传未完成）：仍保留 FILE 元数据，
      // 让消息不至于变成空片段；没有 export_path，导入端会跳过该附件
      const id = fileId || `file-external-${externalIndex++}`
      files.push({
        id,
        file_name: String(file.name ?? '附件').slice(0, 160),
        file_size: Number(file.size ?? 0) || 0,
        token_usage: null,
        inserted_at: iso(at),
        is_image: Boolean(file.isImage ?? file.kind === 'image'),
        width: Number(file.width ?? 0) || null,
        height: Number(file.height ?? 0) || null,
        export_path: null,
        _fileId: fileId,
      })
    }
    if (files.length) fragments.push({ type: 'FILE', files })
    // 没有任何内容的提问也要保留一条 REQUEST：官方要求 USER/ASSISTANT 严格交替，
    // 直接丢掉会让前后两条同角色相邻，整条会话被判为「消息树分支无效」
    if (!fragments.length) fragments.push({ type: 'REQUEST', content: '' })
    return {
      message: {
        id, parent_id: parentId, role: 'USER', status: 'FINISHED',
        // 官方校验器对 USER 也要求这三个字段（缺失会整条会话判为无效）
        thinking_enabled: false,
        search_enabled: false,
        accumulated_token_usage: 0,
        inserted_at: iso(at),
        fragments,
      },
      assets: files,
    }
  }

  const blocks = Array.isArray(message?.blocks) ? message.blocks : []
  const thinkTexts = blocks.filter((b) => b?.type === 'thinking' && b.text).map((b) => b.text)
  // 服务端同时存了 thinking 字段与 thinking 块，避免重复输出
  if (typeof message?.thinking === 'string' && message.thinking && !thinkTexts.includes(message.thinking)) {
    thinkTexts.unshift(message.thinking)
  }
  for (const text of thinkTexts) {
    fragments.push({ type: 'THINK', content: text, elapsed_secs: 0 })
    thinking = true
  }

  let hasTextBlock = false
  // 没有 blocks 但有 content 的旧数据：补一个 RESPONSE，避免导出空消息
  if (!blocks.length && typeof message?.content === 'string' && message.content) {
    blocks.push({ type: 'text', text: message.content })
  }
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && block.text) {
      hasTextBlock = true
      fragments.push({ type: block.template ? 'TEMPLATE_RESPONSE' : 'RESPONSE', content: block.text })
    } else if (block.type === 'note' && block.text) {
      fragments.push({ type: block.style === 'WARNING' ? 'CONTENT_RISK' : 'TIP', content: block.text, style: block.style ?? 'INFO' })
    } else if (block.type === 'search') {
      search = true
      const queries = String(block.query ?? '').split(' / ').map((q) => q.trim()).filter(Boolean)
      fragments.push({
        type: 'TOOL_SEARCH',
        queries: queries.length ? queries : ['联网搜索'],
        status: 'FINISHED',
        results: (block.results ?? []).slice(0, 20).map((r) => ({
          url: String(r?.url ?? '').slice(0, 600),
          title: String(r?.title ?? '').slice(0, 200),
          snippet: String(r?.snippet ?? '').slice(0, 400),
          published_at: null,
          site_name: '',
          site_icon: '',
        })),
      })
    } else if (block.type === 'image_search') {
      search = true
      fragments.push({
        type: 'TOOL_IMAGE_SEARCH',
        queries: [String(block.query ?? '图片搜索')],
        status: 'FINISHED',
        results: (block.results ?? []).slice(0, 20).map((r) => ({
          title: String(r?.title ?? '').slice(0, 200),
          source_page_url: String(r?.url ?? '').slice(0, 600),
          snippet: String(r?.snippet ?? '').slice(0, 400),
        })),
      })
    } else if (block.type === 'tool_open') {
      fragments.push({ type: 'TOOL_OPEN', title: String(block.name ?? '打开网页').replace(/^打开：/, '').slice(0, 80) })
    }
  }
  // 兼容只有 content、没有 blocks 的旧数据
  if (!hasTextBlock && typeof message?.content === 'string' && message.content) {
    fragments.push({ type: 'RESPONSE', content: message.content })
  }
  // 空回答同样保留一条空 RESPONSE，避免破坏交替结构
  if (!fragments.length) fragments.push({ type: 'RESPONSE', content: String(message?.content ?? '') })

  return {
    message: {
      id,
      parent_id: parentId,
      role: 'ASSISTANT',
      status: 'FINISHED',
      thinking_enabled: thinking,
      search_enabled: search,
      accumulated_token_usage: 0,
      inserted_at: iso(at),
      fragments,
    },
    assets: [],
  }
}

/** 构造单条会话的官方 JSON + 需要落进 zip 的附件清单 */
export const buildDeepSeekSession = (payload, metaById) => {
  // 导出前一定规整：官方客户端只接受「提问在前」的线性链，顺序错或重复会整包导入失败
  const messages = normalizeMessages(payload?.messages)
  const sessionKey = safeName(payload?.id || 'session')
  const baseAt = Number(payload?.createdAt) || Date.now()
  const assets = []
  const out = []
  let parentId = null
  let lastMs = 0
  messages.forEach((message, index) => {
    // inserted_at 必须在会话内严格递增：个别消息的时间戳本来就不对（回答比提问还早），
    // 客户端导入时可能按时间校验，这里统一捋顺
    const atMs = Math.max(Number(message?.createdAt) || baseAt + index, lastMs + 1)
    lastMs = atMs
    const result = toDeepSeekMessage(message, index + 1, parentId, atMs)
    if (!result.message) return
    for (const file of result.assets) {
      const meta = metaById.get(file._fileId)
      if (meta) {
        const path = `chat_sessions/${sessionKey}_files/${file._fileId}_${safeName(file.file_name)}`
        file.export_path = path
        assets.push({ path, meta })
      }
      delete file._fileId
    }
    out.push(result.message)
    parentId = result.message.id
  })

  const createdAt = Number(payload?.createdAt) ||
    Date.parse(out[0]?.inserted_at ?? '') ||
    baseAt
  const updatedAt = Number(payload?.updatedAt) || createdAt
  const session = {
    id: payload.id,
    title: String(payload.title ?? '').slice(0, 255) || '未命名会话',
    pinned: Boolean(payload.pinned),
    current_message_id: out.length ? out[out.length - 1].id : null,
    inserted_at: iso(createdAt),
    updated_at: iso(updatedAt),
    messages: out,
  }
  return { session, assets }
}

const fileName = () => {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `deepseek_data-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.zip`
}

export const handleDeepSeekExport = async (req, res, url, ctx, auth) => {
  const { store } = ctx
  const archive = ctx.files
  const user = auth.user

  const manifest = { export_format_version: 3 }
  const indexRows = []

  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': `attachment; filename="${fileName()}"`,
    'Cache-Control': 'no-store',
    'X-Accel-Buffering': 'no',
  })
  const zip = new ZipWriter(res)

  try {
    await zip.addBuffer('manifest.json', JSON.stringify(manifest))
  } catch (error) {
    log.warn('export.deepseek_client_gone', { message: error.message })
    return
  }

  let cursor = ''
  let sessions = 0
  let files = 0
  try {
    for (;;) {
      const rows = store.exportSessionsAfter(user.id, cursor, 25)
      if (!rows.length) break
      for (const row of rows) {
        const payload = store.sessionPayload({ ...row, deleted: 0 })?.payload
        if (!payload) continue
        // 老数据的 payload 不一定带 id/title，用行上的值补齐
        if (!payload.id) payload.id = row.id
        if (!payload.title) payload.title = row.title
        const ids = new Set()
        for (const message of payload.messages ?? []) {
          for (const file of message.files ?? []) {
            const id = fileIdOf(file)
            if (id) ids.add(id)
          }
        }
        const meta = ids.size ? new Map(store.appFilesByIds(user.id, [...ids]).map((m) => [m.id, m])) : new Map()
        const built = buildDeepSeekSession(payload, meta)
        // 归档行存在但物理文件可能已丢：把 export_path 撤掉，避免导出包引用不存在的条目
        if (archive) {
          const missing = new Set()
          built.assets = built.assets.filter((asset) => {
            if (existsSync(archive.blobPath(asset.meta.storage_key))) return true
            missing.add(asset.path)
            return false
          })
          if (missing.size) {
            for (const message of built.session.messages) {
              for (const fragment of message.fragments ?? []) {
                for (const file of fragment.files ?? []) {
                  if (file.export_path && missing.has(file.export_path)) delete file.export_path
                }
              }
            }
          }
        }
        await zip.addBuffer(`chat_sessions/${safeName(payload.id)}.json`, JSON.stringify(built.session))
        indexRows.push({
          id: payload.id,
          title: built.session.title,
          pinned: built.session.pinned,
          message_count: built.session.messages.length,
          inserted_at: built.session.inserted_at,
          updated_at: built.session.updated_at,
        })
        sessions += 1
        if (archive) {
          for (const asset of built.assets) {
            const blob = archive.blobPath(asset.meta.storage_key)
            if (!existsSync(blob)) continue
            await zip.addStream(asset.path, createReadStream(blob), {
              mtime: new Date(Number(asset.meta.created_at) || Date.now()),
            })
            files += 1
          }
        }
      }
      cursor = rows[rows.length - 1].id
      if (rows.length < 25) break
    }
    // 索引放最后：message_count 要等每条会话真正展开后才有准确值；
    // ZIP 条目顺序不影响读取，官方导入器按条目名查找。
    await zip.addBuffer('chat_session_index.json', JSON.stringify(indexRows))
    const result = await zip.end()
    log.info('export.deepseek_done', { user: user.id, sessions, files, bytes: result.bytes })
  } catch (error) {
    log.warn('export.deepseek_failed', { message: error.message, sessions })
    try {
      // 已经写出半个 zip，正常 end 会得到一个能下载但打不开的文件；
      // 直接断开连接，让客户端明确感知失败。
      if (!res.writableEnded) res.destroy()
    } catch {
      /* 已断开 */
    }
  }
}
