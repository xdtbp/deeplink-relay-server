/**
 * 重启/恢复助手（由 src/restart.mjs 拉起，生命周期独立于旧进程）。
 *
 * 用法：
 *   node scripts/relaunch.mjs --pid 1234 --cwd E:/中继 [--restore 备份.db --snapshot 当前库快照.db]
 *
 * 步骤：等旧进程退出 →（可选）备份并替换数据库 → 启动新进程。
 */
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, renameSync, rmSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const args = process.argv.slice(2)
const opt = (name, fallback = '') => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const pid = Number(opt('--pid', '0'))
const cwd = path.resolve(opt('--cwd', process.cwd()))
const restoreFrom = opt('--restore', '')
const snapshot = opt('--snapshot', '')

const alive = () => {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// 旧进程退出前不要碰数据库文件（Windows 上文件锁会直接失败）
const deadline = Date.now() + 15_000
while (alive() && Date.now() < deadline) {
  await sleep(200)
}
// 端口释放再等一拍
await sleep(600)

if (restoreFrom) {
  const dataDir = path.resolve(cwd, process.env.RELAY_DATA_DIR || 'data')
  const dbFile = path.join(dataDir, 'relay.db')
  try {
    if (existsSync(dbFile) && snapshot) copyFileSync(dbFile, snapshot)
    for (const suffix of ['-wal', '-shm']) {
      const extra = dbFile + suffix
      if (existsSync(extra)) rmSync(extra, { force: true })
    }
    copyFileSync(restoreFrom, dbFile)
    console.log('restored', restoreFrom, '->', dbFile)
  } catch (error) {
    console.error('restore failed:', error?.message ?? String(error))
  }
}

const child = spawn(process.execPath, [
  ...(existsSync(path.join(cwd, '.env')) ? ['--env-file=.env'] : []),
  'src/server.mjs',
], {
  cwd,
  env: process.env,
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
})
child.unref()
console.log('relaunched pid', child.pid)
process.exit(0)
