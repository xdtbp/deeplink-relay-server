/**
 * 离线恢复备份。必须先停止中继，再执行：
 *
 *   node scripts/restore.mjs <备份文件名>
 *   node scripts/restore.mjs <备份文件名> --force   # 明确知道服务已停时跳过 WAL 提示
 *
 * 脚本会先校验备份完整性，再把当前库另存为 pre-restore-*.db，最后覆盖 relay.db。
 */
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, existsSync, unlinkSync, mkdirSync, statSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { config } from '../src/config.mjs'

const args = process.argv.slice(2)
const force = args.includes('--force')
const name = args.find((item) => !item.startsWith('--'))

const dir = config.backup.dir
mkdirSync(dir, { recursive: true })

const fail = (message) => {
  console.error(`错误：${message}`)
  process.exit(1)
}

if (!name) {
  console.log('用法：node scripts/restore.mjs <备份文件名> [--force]')
  console.log(`备份目录：${dir}`)
  const list = existsSync(dir)
    ? readdirSync(dir).filter((item) => item.endsWith('.db'))
    : []
  if (list.length) console.log('可用备份：\n  ' + list.join('\n  '))
  process.exit(1)
}

const fileName = path.basename(name)
if (!/^[A-Za-z0-9._-]{1,120}\.db$/.test(fileName)) fail('备份文件名不合法')
const backupFile = path.resolve(dir, fileName)
if (!backupFile.startsWith(path.resolve(dir) + path.sep) || !existsSync(backupFile)) {
  fail(`备份不存在：${backupFile}`)
}

// 服务在运行时会持有 relay.db-wal；发现 WAL 时默认拒绝，避免覆盖正在写入的库
if (existsSync(`${config.dbFile}-wal`) && !force) {
  fail('检测到 relay.db-wal，中继可能仍在运行。请先停止服务；确认已停止可加 --force。')
}

console.log(`校验备份：${fileName}`)
const db = new DatabaseSync(backupFile, { readOnly: true })
let integrity
try {
  integrity = db.prepare('PRAGMA integrity_check').get()?.integrity_check
} finally {
  db.close()
}
if (integrity !== 'ok') fail(`备份完整性检查失败：${integrity}`)

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
if (existsSync(config.dbFile)) {
  const safety = path.join(dir, `pre-restore-${stamp}.db`)
  copyFileSync(config.dbFile, safety)
  console.log(`当前库已另存：${safety}`)
}

copyFileSync(backupFile, config.dbFile)
for (const suffix of ['-wal', '-shm']) {
  const file = `${config.dbFile}${suffix}`
  if (existsSync(file)) {
    try {
      unlinkSync(file)
    } catch {
      /* ignore */
    }
  }
}

console.log('')
console.log(`恢复完成：${config.dbFile}`)
console.log(`来源备份：${backupFile}（${statSync(backupFile).size} 字节）`)
console.log('现在可以重新启动中继。')
