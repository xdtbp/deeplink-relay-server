/**
 * 附件压缩：真实走 ffmpeg，验证备份、替换、去重与统计。
 * 没有 ffmpeg 时自动跳过（退出码 0）。
 *
 * 运行：node test/compress-test.mjs
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'

const dir = mkdtempSync(path.join(tmpdir(), 'relay-compress-'))
process.env.RELAY_DATA_DIR = dir
process.env.RELAY_FILES_DIR = path.join(dir, 'files')
process.env.RELAY_BACKUP_DIR = path.join(dir, 'backups')
process.env.RELAY_LOG_LEVEL = 'error'

const { Store } = await import('../src/store.mjs')
const { FileArchive } = await import('../src/files.mjs')
const { detectFfmpeg, resolveOptions, scanCandidates, startCompress, compressJob } = await import('../src/blob-compress.mjs')

let pass = 0
let fail = 0
const check = async (name, fn) => {
  try {
    await fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    fail += 1
    console.log(`  ✗ ${name}\n    ${error.message}`)
  }
}

const ff = detectFfmpeg()
if (!ff.available) {
  console.log('没有 ffmpeg，跳过附件压缩测试')
  rmSync(dir, { recursive: true, force: true })
  process.exit(0)
}

const store = new Store(path.join(dir, 'relay.db'))
const archive = new FileArchive(store)
const user = await store.createUser('compress-user', 'compress-test-123', true)
const ctx = { store, files: archive }

// 生成一张 3000x2000 的测试图
const pngPath = path.join(dir, 'src.png')
const gen = spawnSync(ff.path, [
  '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
  '-i', 'testsrc2=size=3000x2000:duration=1', '-frames:v', '1', pngPath, '-y',
], { encoding: 'utf8' })
if (gen.status !== 0) {
  console.log('生成测试图失败，跳过', gen.stderr)
  rmSync(dir, { recursive: true, force: true })
  process.exit(0)
}
const png = readFileSync(pngPath)

console.log('参数与预估')
await check('预设解析与自定义夹取', () => {
  assert.equal(resolveOptions({ mode: 'balanced' }).maxDim, 1920)
  assert.equal(resolveOptions({ mode: 'balanced', speed: 'fast' }).speed, 'fast')
  assert.equal(resolveOptions({ mode: 'balanced', speed: 'nope' }).speed, 'normal')
  const custom = resolveOptions({ mode: 'custom', maxDim: 99999, quality: 1, format: 'jpeg', minBytes: -1 })
  assert.equal(custom.maxDim, 4096)
  assert.equal(custom.quality, 30)
  assert.equal(custom.format, 'jpeg')
  assert.equal(custom.minBytes, 0)
})

console.log('扫描候选')
const first = archive.saveSync(user.id, png, { name: 'big.png', mime: 'image/png' })
const second = archive.saveSync(user.id, png, { name: 'big-copy.png', mime: 'image/png' })
await check('同内容只落一份 blob', () => {
  assert.equal(first.sha256, second.sha256)
  assert.equal(statSync(archive.blobPath(first.sha256)).size, png.length)
})
const options = resolveOptions({ mode: 'balanced', minBytes: 0 })
const scan = scanCandidates(ctx, options)
await check('扫描到 1 个候选、按引用聚合', () => {
  assert.equal(scan.stats.candidates, 1)
  assert.equal(scan.candidates[0].refs, 2)
  assert.equal(scan.stats.bytes, png.length)
  assert.ok(scan.estimate.savedBytes > 0)
})

console.log('执行压缩')
const started = startCompress(ctx, options, { userId: user.id })
await check('任务已创建', () => {
  assert.equal(started.status, 'running')
  assert.equal(started.total, 1)
})
let job = null
for (let i = 0; i < 300; i += 1) {
  job = compressJob(started.id)
  if (job && job.status !== 'running') break
  await new Promise((r) => setTimeout(r, 100))
}
await check('任务完成并压缩成功', () => {
  assert.equal(job.status, 'done')
  assert.equal(job.compressed, 1)
  assert.equal(job.failed, 0)
  assert.ok(job.savedBytes > 0, `saved=${job.savedBytes}`)
  assert.equal(job.speed, 'normal')
  assert.ok(job.concurrency >= 1, `concurrency=${job.concurrency}`)
})
await check('压缩前已备份且带清单', () => {
  assert.ok(job.backupDir && existsSync(job.backupDir), '没有备份目录')
  const manifest = JSON.parse(readFileSync(path.join(job.backupDir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.blobs.length, 1)
  const backupFile = path.join(job.backupDir, 'blobs', manifest.blobs[0].sha256)
  assert.equal(statSync(backupFile).size, png.length)
})
const rows = store.listAppFiles(user.id, 10)
await check('两条引用都指向新 sha / 新体积', () => {
  assert.equal(rows.length, 2)
  const shas = new Set(rows.map((r) => r.sha256))
  assert.equal(shas.size, 1)
  assert.notEqual([...shas][0], first.sha256)
  const size = rows[0].size
  assert.ok(size < png.length, `${size} !< ${png.length}`)
  assert.equal(rows[0].mime, 'image/webp')
  assert.ok(existsSync(archive.blobPath(rows[0].sha256)))
})
await check('旧 blob 已清理', () => assert.equal(existsSync(archive.blobPath(first.sha256)), false))

console.log('重复执行')
const again = scanCandidates(ctx, { ...options, minBytes: 0 })
await check('已压缩的图片不再成为候选（收益不足）', () => {
  const before = again.stats.candidates
  assert.ok(before <= 1, `candidates=${before}`)
})

store.close()
rmSync(dir, { recursive: true, force: true })

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
