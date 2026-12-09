/**
 * 进程内重启。
 *
 * 真正的替换/拉起由 scripts/relaunch.mjs 完成：
 *   - 它先等当前进程退出（释放端口与数据库锁）
 *   - 需要恢复备份时，先把当前库另存一份再覆盖
 *   - 最后用相同的 cwd / 环境变量启动新进程
 *
 * 这里只负责拉起脚本并退出自己。调用前请先 `store.close()`，避免 WAL 未落盘。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { log } from './http.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const relaunch = ({ restoreFrom = '', snapshot = '' } = {}) => {
  const script = path.join(ROOT, 'scripts', 'relaunch.mjs')
  const args = [script, '--pid', String(process.pid), '--cwd', ROOT]
  if (restoreFrom) args.push('--restore', restoreFrom)
  if (snapshot) args.push('--snapshot', snapshot)
  try {
    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: process.env,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
    child.unref()
    log.info('relay.relaunch', { pid: process.pid, restore: Boolean(restoreFrom) })
  } catch (error) {
    log.error('relay.relaunch_failed', { message: error?.message ?? String(error) })
    return false
  }
  // 给响应留出写出的时间，然后退出；新进程由 relaunch 接管
  setTimeout(() => process.exit(0), 120).unref()
  return true
}
