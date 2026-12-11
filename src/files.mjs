/**
 * 文件原件归档（移植自 auth-demo，零依赖 ESM）。
 *
 *  - 内容寻址：<filesDir>/blobs/<sha256[0:2]>/<sha256>，同内容自动去重；
 *  - 原子落盘：先写 tmp/ 再 fsync + rename，避免半截文件；
 *  - 票据访问：<img>/<a download> 在分域部署下带不了令牌，用 HMAC 短期票据；
 *  - 安全响应头：nosniff + CSP sandbox，伪装成 SVG 的内容降级为二进制。
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.mjs'
import { runtimeSecret } from './crypto.mjs'
import { compressImage } from './image-codec.mjs'

const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const TEXT_EXT = new Set(['txt', 'md', 'csv', 'json', 'xml', 'log'])

/** 按文件头嗅探 MIME，避免信任客户端声明的类型 */
export function sniffMime(buffer) {
  const b = buffer.subarray(0, 16)
  if (b[0] === 0x89 && b.toString('ascii', 1, 4) === 'PNG') return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.toString('ascii', 0, 3) === 'GIF') return 'image/gif'
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf'
  if (b[0] === 0x50 && b[1] === 0x4b) return 'application/zip'
  return ''
}

const safeName = (name) =>
  String(name ?? '')
    .replace(/[\r\n\x00]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 200)

export class FileArchive {
  constructor(store) {
    this.store = store
    this.dir = path.resolve(config.files.dir)
    this.blobsDir = path.join(this.dir, 'blobs')
    this.tmpDir = path.join(this.dir, 'tmp')
    mkdirSync(this.blobsDir, { recursive: true })
    mkdirSync(this.tmpDir, { recursive: true })
    // 未显式配置时复用进程级 data/secret.key；绝不回退到硬编码公开串，否则票据可被跨实例伪造。
    this.secret = config.files.tokenSecret || config.secret || runtimeSecret()
  }

  blobPath(sha) {
    return path.join(this.blobsDir, sha.slice(0, 2), sha)
  }

  /** 落盘并返回元数据；相同 sha256 只写一次 */
  async save(userId, data, { name = '', mime = '', remoteId = '' } = {}) {
    const size = data.length
    if (!size) throw Object.assign(new Error('空文件'), { status: 400, code: 'invalid_input' })
    if (size > config.files.maxBytes) {
      throw Object.assign(new Error('文件超过上限'), { status: 413, code: 'payload_too_large' })
    }
    const sha = createHash('sha256').update(data).digest('hex')
    const detected = sniffMime(data)
    const finalMime = detected || (IMAGE_MIME.has(mime) ? mime : 'application/octet-stream')
    const isImage = IMAGE_MIME.has(finalMime) ? 1 : 0
    const target = this.blobPath(sha)

    if (!existsSync(target)) {
      mkdirSync(path.dirname(target), { recursive: true })
      const tmp = path.join(this.tmpDir, `${randomUUID()}.tmp`)
      await writeFile(tmp, data)
      renameSync(tmp, target)
    }

    const id = `file_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    this.store.insertAppFile({
      id,
      userId,
      sha,
      storageKey: sha,
      size,
      mime: finalMime,
      name: safeName(name),
      isImage,
      remoteId,
    })
    return {
      id,
      sha256: sha,
      size,
      mime: finalMime,
      name: safeName(name),
      is_image: Boolean(isImage),
    }
  }

  get(userId, fileId) {
    return this.store.getAppFile(userId, fileId)
  }

  /**
   * save() 的同步版本：导入聊天记录时在同步循环里逐张落图，
   * 逻辑与 save() 保持一致（同样的去重与嗅探），只是不 await。
   */
  saveSync(userId, data, { name = '', mime = '', remoteId = '' } = {}) {
    const size = data.length
    if (!size) throw Object.assign(new Error('空文件'), { status: 400, code: 'invalid_input' })
    if (size > config.files.maxBytes) {
      throw Object.assign(new Error('文件超过上限'), { status: 413, code: 'payload_too_large' })
    }
    const sha = createHash('sha256').update(data).digest('hex')
    const detected = sniffMime(data)
    const finalMime = detected || (IMAGE_MIME.has(mime) ? mime : 'application/octet-stream')
    const isImage = IMAGE_MIME.has(finalMime) ? 1 : 0
    const target = this.blobPath(sha)
    if (!existsSync(target)) {
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, data)
    }
    const id = `file_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    this.store.insertAppFile({
      id,
      userId,
      sha,
      storageKey: sha,
      size,
      mime: finalMime,
      name: safeName(name),
      isImage,
      remoteId,
    })
    return { id, sha256: sha, size, mime: finalMime, name: safeName(name), is_image: Boolean(isImage) }
  }

  /** 重建文件引用时只收集合法的 storageId */
  syncRefs(userId, sessionId, storageIds) {
    return this.store.syncAppFileRefs(userId, sessionId, storageIds.slice(0, config.files.maxRefs))
  }

  /**
   * 清理没有任何 app_files 引用的孤儿 blob。
   * 内容寻址可能被多个用户/会话共享，所以必须按全库引用判断，不能按单个用户删。
   */
  pruneOrphanBlobs() {
    const referenced = this.store.allReferencedShas()
    let removed = 0
    let dirs = []
    try {
      dirs = readdirSync(this.blobsDir)
    } catch {
      return 0
    }
    for (const dir of dirs) {
      const sub = path.join(this.blobsDir, dir)
      try {
        if (!statSync(sub).isDirectory()) continue
        for (const name of readdirSync(sub)) {
          if (referenced.has(name)) continue
          try {
            unlinkSync(path.join(sub, name))
            removed += 1
          } catch {
            /* 被占用就下次再清 */
          }
        }
      } catch {
        /* 目录读不到就跳过 */
      }
    }
    return removed
  }

  /** 签发短期票据；ty=i 内联 / r 下载；p 是票据，t 是过期时间 */
  sign(userId, fileId, type = 'i') {
    const expires = Date.now() + config.files.tokenTtlMs
    const payload = `${userId}:${fileId}:${type}:${expires}`
    const sig = createHmac('sha256', this.secret).update(payload).digest('base64url')
    return { p: sig, t: expires, ty: type }
  }

  /**
   * 校验票据并回查归属；跨用户与不存在统一返回 null。
   * 内容接口没有令牌，userId 从票据中提取（票据已用服务端密钥签名，不可伪造）。
   */
  resolve(fileId, token) {
    const expires = Number(token.t)
    const type = token.ty === 'r' ? 'r' : 'i'
    if (!Number.isFinite(expires) || Date.now() > expires) return null
    const suspects = this.store.findAppFileOwners(fileId)
    for (const userId of suspects) {
      const payload = `${userId}:${fileId}:${type}:${expires}`
      const expected = createHmac('sha256', this.secret).update(payload).digest()
      const actual = Buffer.from(String(token.p ?? ''), 'base64url')
      if (actual.length === expected.length && timingSafeEqual(actual, expected)) {
        const row = this.store.getAppFile(userId, fileId)
        return row && !row.deleted ? row : null
      }
    }
    return null
  }

  async content(row, type = 'i') {
    const file = this.blobPath(row.storage_key)
    if (!existsSync(file)) return null
    const data = await readFile(file)
    const isText = TEXT_EXT.has(path.extname(row.name).slice(1).toLowerCase())
    const canInline = type === 'i' && (row.is_image || isText)
    let mime = row.mime
    if (isText && data.length <= config.files.textMaxBytes) {
      mime = 'text/plain; charset=utf-8'
    }
    return {
      data,
      mime: canInline ? mime : 'application/octet-stream',
      disposition: canInline ? 'inline' : 'attachment',
    }
  }

  /**
   * 附件缩略图（附件页用）。
   * 按内容哈希缓存到 files/thumbs，原图被压缩替换后哈希变化会自然生成新缩略图。
   */
  async thumbnail(row, size = 360) {
    if (!row?.is_image) return null
    const sha = String(row.sha256 || row.storage_key || '')
    if (!sha) return null
    const side = Math.min(720, Math.max(120, Number(size) || 360))
    const target = path.join(this.dir, 'thumbs', sha.slice(0, 2), `${sha}-${side}.webp`)
    try {
      return { data: await readFile(target), mime: 'image/webp' }
    } catch { /* 还没生成 */ }
    const src = this.blobPath(sha)
    if (!existsSync(src)) return null
    try {
      const out = await compressImage(await readFile(src), { maxDim: side, quality: 70, format: 'webp', effort: 3 })
      mkdirSync(path.dirname(target), { recursive: true })
      await writeFile(target, out.data)
      return { data: out.data, mime: 'image/webp' }
    } catch {
      return null
    }
  }

  stats() {
    let files = 0
    let bytes = 0
    const walk = (dir) => {
      if (!existsSync(dir)) return
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name)
        if (statSync(full).isDirectory()) walk(full)
        else {
          files += 1
          bytes += statSync(full).size
        }
      }
    }
    walk(this.blobsDir)
    return { files, bytes }
  }
}

