/**
 * 附件压缩：把归档里的图片重新编码，减小磁盘占用。
 *
 * 设计要点：
 *  - 只处理图片（PNG / JPEG / WebP / BMP）；GIF 可能带动画，跳过；PDF/ZIP 再压缩没有意义；
 *  - 依赖外部 ffmpeg（含 libwebp），启动时探测；没有就明确报错，不静默降级；
 *  - 压缩前先把受影响的 blob 硬链接到 data/backups/attachments-*（不占额外空间），
 *    再把新内容写到 blobs/<newSha>，最后把 app_files 里同 sha 的引用一起改过去；
 *  - 所有替换都是「先写新文件、再改库、最后删旧文件」，中途失败最多留下孤儿 blob，不会丢数据。
 */
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import {
  copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import { log } from './http.mjs'
import { detectImageLib, compressImage } from './image-codec.mjs'

const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp'])

export const CPU_COUNT = Math.max(1, os.cpus()?.length || 4)

/**
 * 处理速度档位 = 纯并发数，不参与编码参数：
 *   快速   → 全部核心
 *   标准   → 1/4 核心（至少 1）
 *   省资源 → 单核
 *
 * 早期版本把「并发」和「压缩级别 / 缩放滤镜」绑在一起，于是「快速」出的文件更大，
 * 看起来像「处理速度影响文件大小」。现在三档用同一套编码参数，产出体积完全一致，
 * 只有耗时不同。threads 按「核数 / 并发」分配，避免多个子进程抢满所有核心反而更慢。
 */
export const SPEEDS = {
  fast: { key: 'fast', label: '快速', concurrency: CPU_COUNT, compressionLevel: 4, scaleFlags: 'bicubic', cores: 'all' },
  normal: { key: 'normal', label: '标准', concurrency: Math.max(1, Math.round(CPU_COUNT / 4)), compressionLevel: 4, scaleFlags: 'bicubic', cores: 'quarter' },
  eco: { key: 'eco', label: '省资源', concurrency: 1, compressionLevel: 4, scaleFlags: 'bicubic', cores: 'one' },
}

export const PRESETS = {
  balanced: {
    key: 'balanced',
    speed: 'normal',
    label: '均衡',
    desc: '画质优先，截图与照片几乎看不出差别，适合日常存档。',
    maxDim: 1920,
    quality: 80,
    format: 'webp',
    minBytes: 80 * 1024,
  },
  extreme: {
    key: 'extreme',
    speed: 'normal',
    label: '极限',
    desc: '体积优先，细节有损失，适合只读的历史记录。',
    maxDim: 1280,
    quality: 62,
    format: 'webp',
    minBytes: 40 * 1024,
  },
  custom: {
    key: 'custom',
    speed: 'normal',
    label: '自定义',
    desc: '自己决定最长边、质量、输出格式与最小处理体积。',
    maxDim: 1600,
    quality: 75,
    format: 'webp',
    minBytes: 64 * 1024,
  },
}

const clamp = (value, min, max, fallback) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** 允许只传 mode；custom 时读取其余字段 */
export const resolveOptions = (input = {}) => {
  const mode = Object.hasOwn(PRESETS, input?.mode) ? input.mode : 'balanced'
  const preset = PRESETS[mode]
  const speed = Object.hasOwn(SPEEDS, input?.speed) ? input.speed : preset.speed
  if (mode !== 'custom') {
    return { ...preset, speed }
  }
  return {
    key: 'custom',
    label: '自定义',
    desc: preset.desc,
    speed,
    maxDim: clamp(input?.maxDim, 320, 4096, preset.maxDim),
    quality: clamp(input?.quality, 30, 95, preset.quality),
    format: input?.format === 'jpeg' ? 'jpeg' : 'webp',
    minBytes: clamp(input?.minBytes, 0, 50 * 1024 * 1024, preset.minBytes),
  }
}

/** 体积预估：质量越低，收益越高；只用来给用户一个量级 */
const estimateRatio = (quality) => Math.min(0.8, Math.max(0.12, 0.75 - (quality - 30) * 0.0075))

let ffmpegCache = null

export const detectFfmpeg = () => {
  if (ffmpegCache) return ffmpegCache
  const candidates = [
    config.files.ffmpeg,
    'ffmpeg',
    'ffmpeg.exe',
    'C:/ffmpeg/bin/ffmpeg.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft/WinGet/Links/ffmpeg.exe'),
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      const r = spawnSync(candidate, ['-version'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
      if (r.status === 0) {
        const line = String(r.stdout || '').split('\n')[0].trim()
        ffmpegCache = { available: true, path: candidate, version: line }
        return ffmpegCache
      }
    } catch {
      /* 继续找下一个 */
    }
  }
  ffmpegCache = { available: false, path: '', version: '' }
  return ffmpegCache
}

/** 扫描候选：按 DB 里的 sha 聚合，实际大小以磁盘为准 */
export const scanCandidates = (ctx, options) => {
  const archive = ctx.files
  const rows = ctx.store.listBlobStats()
  const stats = {
    blobs: 0, bytes: 0, imageBlobs: 0, imageBytes: 0,
    candidates: 0, candidateBytes: 0, missing: 0, small: 0, unsupported: 0,
  }
  const candidates = []
  for (const row of rows) {
    const file = archive.blobPath(row.sha256)
    let size = 0
    try {
      size = statSync(file).size
    } catch {
      stats.missing += 1
      continue
    }
    stats.blobs += 1
    stats.bytes += size
    const isImage = Boolean(row.is_image) && IMAGE_MIME.has(String(row.mime))
    if (!isImage) continue
    stats.imageBlobs += 1
    stats.imageBytes += size
    if (String(row.mime) === 'image/gif') {
      stats.unsupported += 1
      continue
    }
    if (size < options.minBytes) {
      stats.small += 1
      continue
    }
    candidates.push({ sha: row.sha256, size, mime: String(row.mime), refs: Number(row.refs) || 1 })
    stats.candidates += 1
    stats.candidateBytes += size
  }
  const ratio = estimateRatio(options.quality)
  return {
    stats,
    candidates,
    estimate: {
      ratio,
      savedBytes: Math.round(stats.candidateBytes * ratio),
      afterBytes: stats.bytes - Math.round(stats.candidateBytes * ratio),
    },
  }
}

/* ------------------------------------------------------------ 备份 */

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

const backupCandidates = (ctx, candidates, options) => {
  const dir = path.join(config.backup.dir, `attachments-${stamp()}`)
  const blobs = path.join(dir, 'blobs')
  mkdirSync(blobs, { recursive: true })
  const manifest = { createdAt: Date.now(), preset: options.key, options, blobs: [] }
  let linked = 0
  let copied = 0
  for (const item of candidates) {
    const src = ctx.files.blobPath(item.sha)
    const dst = path.join(blobs, item.sha)
    if (existsSync(dst)) continue
    try {
      linkSync(src, dst)
      linked += 1
    } catch {
      copyFileSync(src, dst)
      copied += 1
    }
    manifest.blobs.push({ sha256: item.sha, size: item.size, mime: item.mime })
  }
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  return { dir, linked, copied, count: manifest.blobs.length }
}

/* ------------------------------------------------------------ 任务 */

const JOBS = new Map()
let ACTIVE = ''

const view = (job) => ({
  id: job.id,
  status: job.status,
  mode: job.options.key,
  label: job.options.label,
  speed: job.options.speed,
  speedLabel: job.speedCfg?.label ?? '',
  engine: job.engine ?? '',
  codec: job.codec ?? '',
  concurrency: job.concurrency,
  options: job.options,
  total: job.total,
  done: job.done,
  compressed: job.compressed,
  skipped: job.skipped,
  failed: job.failed,
  savedBytes: job.savedBytes,
  beforeBytes: job.beforeBytes,
  backupDir: job.backupDir,
  backupLinked: job.backupLinked,
  backupCopied: job.backupCopied,
  startedAt: job.startedAt,
  finishedAt: job.finishedAt,
  error: job.error,
  log: job.log.slice(-80),
})

/**
 * 后处理：收益校验 → 写新 blob → 更新 app_files → 清理旧 blob。
 * sharp 与 ffmpeg 两条编码路径共用。
 */
const finishOne = (job, item, out, mime) => {
  try {
    let size = 0
    try { size = statSync(out).size } catch { size = 0 }
    if (!size) {
      try { unlinkSync(out) } catch { /* 忽略 */ }
      return { ok: false, reason: '输出为空' }
    }
    // 收益不足 2% 就放弃，避免为了几十字节折腾
    if (size >= item.size * 0.98) {
      try { unlinkSync(out) } catch { /* 忽略 */ }
      return { ok: false, reason: '收益不足', skipped: true }
    }
    const data = readFileSync(out)
    const nextSha = createHash('sha256').update(data).digest('hex')
    const target = job.files.blobPath(nextSha)
    if (!existsSync(target)) {
      mkdirSync(path.dirname(target), { recursive: true })
      renameSync(out, target)
    } else {
      try { unlinkSync(out) } catch { /* 忽略 */ }
    }
    job.store.updateAppFileBlob(item.sha, nextSha, size, mime)
    const src = job.files.blobPath(item.sha)
    if (job.store.countAppFilesBySha(item.sha) === 0) {
      try { unlinkSync(src) } catch { /* 已被别的任务处理 */ }
    }
    return { ok: true, size, nextSha }
  } catch (error) {
    try { unlinkSync(out) } catch { /* 忽略 */ }
    return { ok: false, reason: error.message }
  }
}

const outPathOf = (job) => path.join(job.files.tmpDir, `${randomUUID()}.${job.options.format === 'jpeg' ? 'jpg' : 'webp'}`)

/** 内置 sharp：纯进程内编码，不启动子进程 */
const runOneSharp = async (job, item) => {
  const out = outPathOf(job)
  try {
    const input = readFileSync(job.files.blobPath(item.sha))
    // effort 固定，不随「处理速度」变化：档位只改并发，产出的文件大小一致
    const got = await compressImage(input, {
      maxDim: job.options.maxDim,
      quality: job.options.quality,
      format: job.options.format,
      effort: 4,
    })
    writeFileSync(out, got.data)
    return finishOne(job, item, out, got.mime)
  } catch (error) {
    try { unlinkSync(out) } catch { /* 忽略 */ }
    return { ok: false, reason: 'sharp 编码失败：' + (error?.message ?? String(error)).slice(0, 160) }
  }
}

/** 兜底：外部 ffmpeg（用户自己装了、或 sharp 装不上时） */
const runOneFfmpeg = (job, item) => new Promise((resolve) => {
  const src = job.files.blobPath(item.sha)
  const out = outPathOf(job)
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', src,
    '-map_metadata', '-1',
    '-vf', `scale=w=min(iw\\,${job.options.maxDim}):h=-2:flags=${job.speedCfg.scaleFlags}`,
    '-threads', String(job.threads),
  ]
  if (job.options.format === 'jpeg') {
    // JPEG 无透明通道：透明区域会变黑，自定义里会提示
    args.push('-c:v', 'mjpeg', '-q:v', String(Math.max(2, Math.round(31 - job.options.quality * 0.29))))
  } else {
    args.push('-c:v', 'libwebp', '-quality', String(job.options.quality), '-compression_level', String(job.speedCfg.compressionLevel))
  }
  args.push('-frames:v', '1', out)

  const child = spawn(job.ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 2000) stderr += String(chunk)
  })
  child.on('error', (error) => {
    try { unlinkSync(out) } catch { /* 忽略 */ }
    resolve({ ok: false, reason: error.message })
  })
  child.on('close', (code) => {
    if (code !== 0) {
      try { unlinkSync(out) } catch { /* 忽略 */ }
      resolve({ ok: false, reason: stderr.trim().slice(0, 200) || `ffmpeg 退出码 ${code}` })
      return
    }
    resolve(finishOne(job, item, out, job.options.format === 'jpeg' ? 'image/jpeg' : 'image/webp'))
  })
})

const runOne = (job, item) => (job.engine === 'sharp' ? runOneSharp(job, item) : runOneFfmpeg(job, item))


export const startCompress = (ctx, options, { userId = '' } = {}) => {
  if (ACTIVE && JOBS.get(ACTIVE)?.status === 'running') {
    throw Object.assign(new Error('已有压缩任务在运行'), { status: 409, code: 'busy' })
  }
  const lib = detectImageLib()
  const ff = detectFfmpeg()
  const engine = lib.available ? 'sharp' : ff.available ? 'ffmpeg' : ''
  if (!engine) {
    throw Object.assign(
      new Error('没有可用的图片编码器：内置 sharp 未安装，也没找到 ffmpeg。源码版请先运行「安装依赖」；或安装 ffmpeg 并设置 RELAY_FFMPEG'),
      { status: 400, code: 'codec_missing' }
    )
  }
  const codec = engine === 'sharp' ? 'sharp ' + (lib.version || '') : 'ffmpeg ' + (ff.version || '')
  const { stats, candidates } = scanCandidates(ctx, options)
  const speedCfg = SPEEDS[options.speed] ?? SPEEDS.normal
  const concurrency = Math.max(1, Math.min(speedCfg.concurrency, CPU_COUNT))
  const job = {
    id: randomUUID().replace(/-/g, '').slice(0, 12),
    userId,
    status: 'running',
    options,
    speedCfg,
    engine,
    codec,
    concurrency,
    threads: Math.max(1, Math.floor(CPU_COUNT / concurrency)),
    ffmpeg: ff.path,
    files: ctx.files,
    store: ctx.store,
    total: candidates.length,
    done: 0,
    compressed: 0,
    skipped: 0,
    failed: 0,
    savedBytes: 0,
    beforeBytes: stats.candidateBytes,
    backupDir: '',
    backupLinked: 0,
    backupCopied: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    error: '',
    cancelled: false,
    log: [],
  }
  JOBS.set(job.id, job)
  ACTIVE = job.id
  const push = (text) => job.log.push({ at: Date.now(), text })
  push(`开始：${options.label} · ${speedCfg.label}（并发 ${concurrency}）· 最长边 ${options.maxDim} · 质量 ${options.quality} · ${options.format.toUpperCase()} · 引擎 ${codec}`)
  push(`候选 ${candidates.length} 个，共 ${(stats.candidateBytes / 1048576).toFixed(1)} MB`)

  void (async () => {
    try {
      if (!candidates.length) {
        push('没有需要压缩的图片')
        job.status = 'done'
        job.finishedAt = Date.now()
        ACTIVE = ''
        return
      }
      // 1. 先备份
      push('正在备份受影响的附件…')
      const backup = backupCandidates(ctx, candidates, options)
      job.backupDir = backup.dir
      job.backupLinked = backup.linked
      job.backupCopied = backup.copied
      push(`备份完成：${backup.dir}（硬链接 ${backup.linked} / 复制 ${backup.copied}）`)

      // 2. 并发压缩
      let index = 0
      const worker = async () => {
        while (index < candidates.length && !job.cancelled) {
          const item = candidates[index++]
          const result = await runOne(job, item)
          job.done += 1
          if (result.ok) {
            job.compressed += 1
            job.savedBytes += item.size - result.size
          } else if (result.skipped) {
            job.skipped += 1
          } else {
            job.failed += 1
            if (job.log.length < 200) push(`失败 ${item.sha.slice(0, 10)}：${result.reason}`)
          }
        }
      }
      await Promise.all(Array.from({ length: concurrency }, worker))
      job.status = job.cancelled ? 'cancelled' : 'done'
      job.finishedAt = Date.now()
      push(
        (job.cancelled ? '已取消' : '完成') +
        `：压缩 ${job.compressed}，跳过 ${job.skipped}，失败 ${job.failed}，` +
        `释放 ${(job.savedBytes / 1048576).toFixed(1)} MB`
      )
      log.info('files.compress_done', {
        user: userId, mode: options.key, total: job.total, compressed: job.compressed,
        failed: job.failed, savedBytes: job.savedBytes, backup: job.backupDir,
      })
    } catch (error) {
      job.status = 'error'
      job.error = error?.message ?? String(error)
      job.finishedAt = Date.now()
      push(`任务失败：${job.error}`)
      log.warn('files.compress_failed', { user: userId, message: job.error })
    } finally {
      if (ACTIVE === job.id) ACTIVE = ''
    }
  })()

  return view(job)
}

export const compressJob = (id) => {
  const job = JOBS.get(id)
  return job ? view(job) : null
}

export const cancelCompress = (id) => {
  const job = JOBS.get(id)
  if (!job) return null
  if (job.status === 'running') job.cancelled = true
  return view(job)
}

export const listAttachmentBackups = () => {
  const root = config.backup.dir
  if (!existsSync(root)) return []
  const out = []
  for (const name of readdirSync(root)) {
    if (!name.startsWith('attachments-')) continue
    const dir = path.join(root, name)
    let count = 0
    let bytes = 0
    try {
      const manifest = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
      count = Array.isArray(manifest.blobs) ? manifest.blobs.length : 0
      bytes = (manifest.blobs ?? []).reduce((sum, item) => sum + (Number(item.size) || 0), 0)
    } catch {
      /* 老目录没有清单 */
    }
    out.push({ name, dir, count, bytes, createdAt: statSync(dir).mtimeMs })
  }
  return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)
}

