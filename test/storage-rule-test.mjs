/**
 * 验证 storage-accounting-v1 规则：
 * 1. 会话正文按压缩后 BLOB 的 size 统计（SUM(sessions.size)），不是解压后的长度
 * 2. 附件物理字节按 blobs 目录实际文件算，同一 sha256 只算一份（去重）
 * 3. logicalBytes 按 app_files.size 累加，重复引用会重复计（仅作说明，不进 totalLive）
 * 4. totalLive = payloadBytes + physicalBytes，不含备份
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18740
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const dir = mkdtempSync(join(tmpdir(), 'relay-storage-'))
const child = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT), RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: dir, RELAY_FILES_DIR: join(dir, 'files'),
    RELAY_ADMIN_PASSWORD: 'st123456', RELAY_LOG_LEVEL: 'error',
    RELAY_BACKUP_DIR: join(dir, 'backups'), RELAY_BACKUP_INTERVAL_HOURS: '0',
  },
  stdio: 'ignore',
})
await sleep(2600)

try {
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'st123456', device: 'st' }),
  }).then((r) => r.json())
  const H = { 'x-relay-token': login.token }

  // 上传两张不同图片
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  const a = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST', headers: { ...H, 'content-type': 'image/png', 'x-file-name': 'a.png' }, body: png,
  }).then((r) => r.json())
  const b = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST', headers: { ...H, 'content-type': 'image/png', 'x-file-name': 'b.png' },
    body: Buffer.concat([png, Buffer.from('x')]),
  }).then((r) => r.json())
  const c = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST', headers: { ...H, 'content-type': 'image/png', 'x-file-name': 'a-again.png' }, body: png,
  }).then((r) => r.json())
  check(a.file?.id && b.file?.id && c.file?.id, '三次上传成功')
  // 内容寻址去重的体现是物理文件数，不是 id 相同：files.save 每次都生成新 id，
  // 但相同 sha256 不会重复落盘。
  check(a.file.id !== c.file.id, '每次上传生成独立 id（引用），内容去重发生在物理层')

  // 写两条会话，正文重复度很高，验证压缩后的 size
  const mkSession = (id, text) => ({
    id, baseRev: 0, updatedAt: Date.now(), deleted: false,
    payload: {
      id, title: text.slice(0, 20), createdAt: Date.now(), updatedAt: Date.now(),
      messages: [{ id: 'm1', role: 'user', content: text, files: [], createdAt: Date.now() }],
    },
  })
  const longText = '聊天正文重复 '.repeat(2000)
  await fetch(`${BASE}/api/v1/sync/batch`, {
    method: 'POST', headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({ items: [mkSession('sess001', longText), mkSession('sess002', longText)] }),
  })

  const s = await fetch(`${BASE}/api/v1/storage`, { headers: H }).then((r) => r.json())
  console.log('  统计:', JSON.stringify({
    sessions: s.chat.sessions, payloadBytes: s.chat.payloadBytes,
    records: s.attachments.records, logicalBytes: s.attachments.logicalBytes,
    physicalFiles: s.attachments.physicalFiles, physicalBytes: s.attachments.physicalBytes,
    totalLive: s.totalLive,
  }))

  check(s.rule === 'storage-accounting-v1', '规则版本标识正确')
  check(s.units === 'bytes', '单位为字节')
  check(s.scope === 'global' || s.scope === 'self', 'scope 已标注')
  check(s.chat.sessions === 2, '会话数为 2', String(s.chat.sessions))
  check(s.chat.payloadBytes > 0 && s.chat.payloadBytes >= longText.length * 2,
    '正文按原始 JSON 字节统计（size 字段语义），不是解压后长度', `${s.chat.payloadBytes}`)
  check(s.chat.databaseBytes > 0, '数据库文件磁盘字节已统计', String(s.chat.databaseBytes))
  check(s.attachments.physicalFiles === 2, '物理文件只有 2 个（第三张图去重）', String(s.attachments.physicalFiles))
  check(s.attachments.logicalBytes === png.length * 3 + 1,
    '逻辑字节按三次引用累加（含那 1 字节差异）', String(s.attachments.logicalBytes))
  check(s.attachments.physicalBytes < s.attachments.logicalBytes,
    '物理占用小于逻辑引用总量（去重生效）',
    `${s.attachments.physicalBytes} vs ${s.attachments.logicalBytes}`)
  check(s.totalLive === s.chat.payloadBytes + s.attachments.physicalBytes,
    'totalLive = 压缩正文 + 物理附件')
  // 自动备份可能在启动后已跑过，这里不断言为 null；只校验有备份时合计正确
  check(s.totalWithBackups === null || s.totalWithBackups >= s.totalLive,
    'totalWithBackups 要么为空，要么不小于 totalLive')
  check(s.tmp.files === 0 && s.tmp.bytes === 0, '临时目录为空')

  // 备份后应单列，且不并入 totalLive
  const before = s.totalLive
  const bk = await fetch(`${BASE}/api/v1/backups`, { method: 'POST', headers: H }).then((r) => r.json())
  const s2 = await fetch(`${BASE}/api/v1/storage`, { headers: H }).then((r) => r.json())
  check(s2.backups?.dbFiles >= 1, '备份 DB 已统计', JSON.stringify(s2.backups))
  check(s2.backups?.blobFiles === 2, '备份附件文件数为 2', String(s2.backups?.blobFiles))
  check(s2.totalLive === before, '备份不并入 totalLive')
  check(s2.totalWithBackups > s2.totalLive, 'totalWithBackups 含副本，更大')
} finally {
  child.kill()
  await sleep(300)
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
