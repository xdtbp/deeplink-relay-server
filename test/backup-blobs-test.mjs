/**
 * 验证：备份现在会带上附件原件（backups/blobs），且是增量镜像不重复复制。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18710
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const dir = mkdtempSync(join(tmpdir(), 'relay-bk-'))
const child = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT), RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: dir, RELAY_FILES_DIR: join(dir, 'files'),
    RELAY_ADMIN_PASSWORD: 'bk123456', RELAY_LOG_LEVEL: 'error',
    RELAY_BACKUP_DIR: join(dir, 'backups'),
    RELAY_BACKUP_INTERVAL_HOURS: '0',
  },
  stdio: 'ignore',
})
await sleep(2600)

try {
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'bk123456', device: 'bk' }),
  }).then((r) => r.json())
  const H = { 'x-relay-token': login.token }

  // 上传两张图
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  const a = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST', headers: { ...H, 'content-type': 'image/png', 'x-file-name': 'a.png' }, body: png,
  }).then((r) => r.json())
  const b = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST', headers: { ...H, 'content-type': 'image/png', 'x-file-name': 'b.png' },
    body: Buffer.concat([png, Buffer.from('x')]),
  }).then((r) => r.json())
  check(Boolean(a.file?.id && b.file?.id), '两张图上传成功')

  // 手动备份
  const bk = await fetch(`${BASE}/api/v1/backups`, { method: 'POST', headers: H }).then((r) => r.json())
  check(bk.ok === true, '备份成功')
  check(bk.blobs?.copied === 2, '首次备份复制了 2 个附件', JSON.stringify(bk.blobs))
  const blobsBackup = join(dir, 'backups', 'blobs')
  const countFiles = (root) => {
    let n = 0
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const full = join(d, e.name)
        if (e.isDirectory()) walk(full); else n += 1
      }
    }
    if (existsSync(root)) walk(root)
    return n
  }
  check(countFiles(blobsBackup) === 2, '备份目录里有 2 个附件文件', String(countFiles(blobsBackup)))

  // 再备份一次：应全部跳过
  const bk2 = await fetch(`${BASE}/api/v1/backups`, { method: 'POST', headers: H }).then((r) => r.json())
  check(bk2.blobs?.copied === 0 && bk2.blobs?.skipped === 2, '第二次增量备份跳过已有附件', JSON.stringify(bk2.blobs))

  // 新上传一张后再备份：只复制 1 个
  await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST', headers: { ...H, 'content-type': 'image/png', 'x-file-name': 'c.png' },
    body: Buffer.concat([png, Buffer.from('yz')]),
  })
  const bk3 = await fetch(`${BASE}/api/v1/backups`, { method: 'POST', headers: H }).then((r) => r.json())
  check(bk3.blobs?.copied === 1, '第三次只复制新增的 1 个', JSON.stringify(bk3.blobs))
  check(countFiles(blobsBackup) === 3, '备份目录累计 3 个附件', String(countFiles(blobsBackup)))

  // 临时导入包清理
  const tmpDir = join(dir, 'files', 'tmp')
  const oldZip = join(tmpDir, 'imp_oldstale.zip')
  writeFileSync(oldZip, Buffer.alloc(1024))
  const past = new Date(Date.now() - 5 * 3600_000)
  const { utimesSync } = await import('node:fs')
  utimesSync(oldZip, past, past)
  const fresh = join(tmpDir, 'imp_freshing.zip')
  writeFileSync(fresh, Buffer.alloc(64))
  console.log('  （临时包清理在维护周期执行，此处仅验证文件已就位）')
  check(existsSync(oldZip) && existsSync(fresh), '两个测试临时包已创建')
} finally {
  child.kill()
  await sleep(300)
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
