/**
 * 更新执行器（独立于被更新的旧进程）。
 *
 * 由 src/self-update.mjs 在预下载/预检完成后拉起：
 *   等旧进程退出 → 快照程序文件 → 覆盖白名单文件 → 启动新进程
 *   → 轮询 /healthz 与 /readyz → 成功收尾；失败恢复快照/数据库并拉起旧版本。
 *
 * 只用 Node 内置模块，不依赖被更新的代码；日志写到 data/updates/update.log。
 */
import { spawn, spawnSync } from 'node:child_process'
import {
  closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const args = process.argv.slice(2)
const opt = (name) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : ''
}

const pendingFile = opt('--pending')
if (!pendingFile) {
  console.error('missing --pending')
  process.exit(2)
}

const pending = JSON.parse(readFileSync(pendingFile, 'utf8'))
const ROOT = path.resolve(pending.cwd || process.cwd())
const DATA = path.resolve(ROOT, process.env.RELAY_DATA_DIR || 'data')
const UPDATES = path.join(DATA, 'updates')
const STATE_FILE = pending.stateFile || path.join(UPDATES, 'state.json')
const LOG_FILE = path.join(UPDATES, 'update.log')
const PID_FILE = path.join(DATA, 'relay.pid')
const PORT = Number(pending.port) || 8443
const HEALTH_TIMEOUT = Math.max(15_000, Number(pending.healthTimeoutMs) || 90_000)

mkdirSync(UPDATES, { recursive: true })
mkdirSync(path.join(DATA, 'logs'), { recursive: true })

const timestamp = () => new Date().toISOString()
const logLine = (level, message, extra = {}) => {
  try {
    writeFileSync(
      LOG_FILE,
      JSON.stringify({ t: timestamp(), level, message, ...extra }) + '\n',
      { flag: 'a' }
    )
  } catch { /* ignore */ }
}

const readState = () => {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')) } catch { return {} }
}

const writeState = (patch) => {
  try {
    const next = { ...readState(), ...patch }
    writeFileSync(STATE_FILE, JSON.stringify(next, null, 2), 'utf8')
  } catch { /* ignore */ }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const alive = (pid) => {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

const waitExit = async (pid, timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!alive(pid)) return true
    await sleep(200)
  }
  return !alive(pid)
}

const portFree = (port) => new Promise((resolve) => {
  const server = net.createServer()
  server.once('error', () => resolve(false))
  server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
    server.close(() => resolve(true))
  })
})

const waitPortFree = async (port, timeoutMs) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await portFree(port)) return true
    await sleep(300)
  }
  return portFree(port)
}

const killTree = (pid) => {
  if (!pid) return
  try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* ignore */ }
  try { process.kill(pid, 'SIGKILL') } catch { /* ignore */ }
}

/* ---------------- 程序文件快照 / 覆盖 ---------------- */

const ALLOWED = [
  /^src\//,
  /^public\//,
  /^scripts\//,
  /^docs\//,
  /^test\//,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^start-[A-Za-z0-9_-]+\.(bat|sh)$/,
  /^关闭中继\.vbs$/,
  /^启动-无窗口\.vbs$/,
]

const walk = (dir, rel = '') => {
  const out = []
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    // 统一用 / 作为相对路径分隔符；Windows 的 path.join 会生成 \，
    // 后面的白名单正则（^src/ 等）会全部匹配失败。
    const relPath = rel ? `${rel}/${entry.name}` : entry.name
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, relPath))
    else out.push(relPath)
  }
  return out
}

const allowed = (rel) => ALLOWED.some((rule) => rule.test(rel))

const listProgramFiles = () => {
  const files = []
  for (const dir of ['src', 'public', 'scripts', 'docs', 'test']) {
    const base = path.join(ROOT, dir)
    if (!existsSync(base)) continue
    for (const rel of walk(base, dir)) if (allowed(rel)) files.push(rel)
  }
  try {
    for (const entry of readdirSync(ROOT, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (allowed(entry.name)) files.push(entry.name)
    }
  } catch { /* ignore */ }
  return files
}

const snapshot = (dest) => {
  mkdirSync(dest, { recursive: true })
  let count = 0
  for (const rel of listProgramFiles()) {
    const source = path.join(ROOT, rel)
    const target = path.join(dest, rel)
    try {
      if (!statSync(source).isFile()) continue
      mkdirSync(path.dirname(target), { recursive: true })
      copyFileSync(source, target)
      count += 1
    } catch { /* 单个文件失败不阻断 */ }
  }
  return count
}

const applyFrom = (staging) => {
  let count = 0
  for (const rel of walk(staging)) {
    if (!allowed(rel)) continue
    const source = path.join(staging, rel)
    const target = path.join(ROOT, rel)
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(source, target)
    count += 1
  }
  return count
}

const restoreFrom = (backup) => {
  let count = 0
  for (const rel of walk(backup)) {
    if (!allowed(rel)) continue
    const source = path.join(backup, rel)
    const target = path.join(ROOT, rel)
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(source, target)
    count += 1
  }
  return count
}

/* ---------------- 启动与健康检查 ---------------- */

const startServer = () => {
  const envFile = path.join(ROOT, '.env')
  const argv = existsSync(envFile) ? ['--env-file=.env', 'src/server.mjs'] : ['src/server.mjs']
  const outLog = path.join(DATA, 'logs', 'server.out.log')
  const errLog = path.join(DATA, 'logs', 'server.err.log')
  const out = openSync(outLog, 'a')
  const err = openSync(errLog, 'a')
  const child = spawn(process.execPath, argv, {
    cwd: ROOT,
    env: process.env,
    detached: true,
    stdio: ['ignore', out, err],
    windowsHide: true,
  })
  child.unref()
  try { closeSync(out) } catch { /* ignore */ }
  try { closeSync(err) } catch { /* ignore */ }
  if (child.pid) {
    try { writeFileSync(PID_FILE, String(child.pid), 'ascii') } catch { /* ignore */ }
  }
  return child.pid || 0
}

const fetchJson = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) })
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch { json = null }
  return { ok: response.ok, status: response.status, json }
}

const waitHealthy = async (pid, target) => {
  const deadline = Date.now() + HEALTH_TIMEOUT
  let last = ''
  while (Date.now() < deadline) {
    if (pid && !alive(pid)) return { ok: false, error: '新进程已退出' }
    try {
      const health = await fetchJson(`http://127.0.0.1:${PORT}/healthz`)
      const version = String(health.json?.version || '')
      if (health.ok && version === String(target)) {
        const ready = await fetchJson(`http://127.0.0.1:${PORT}/readyz`)
        if (ready.ok) return { ok: true, version }
        last = `readyz HTTP ${ready.status}`
      } else {
        last = `healthz version=${version || '?'} status=${health.status}`
      }
    } catch (error) {
      last = error?.message || String(error)
    }
    await sleep(1000)
  }
  return { ok: false, error: `等待新版本健康检查超时（${Math.round(HEALTH_TIMEOUT / 1000)} 秒）：${last}` }
}

const cleanupStaging = () => {
  try { rmSync(pending.staging, { recursive: true, force: true }) } catch { /* ignore */ }
  try { rmSync(pending.zipFile, { force: true }) } catch { /* ignore */ }
}

const finish = (patch) => {
  writeState(patch)
  try { rmSync(pendingFile, { force: true }) } catch { /* ignore */ }
  logLine(patch.status === 'success' ? 'info' : 'warn', patch.message || '', patch)
  process.exit(patch.status === 'success' ? 0 : 1)
}

/* ---------------- 主流程 ---------------- */

const main = async () => {
  const fromVersion = String(pending.fromVersion || readState().current || '')
  writeState({ status: 'applying', message: '正在等待旧进程退出…', progress: 85, target: pending.target, current: fromVersion })
  logLine('info', 'supervisor started', { pid: pending.pid, target: pending.target, from: fromVersion })

  if (!(await waitExit(pending.pid, 20_000))) {
    finish({ status: 'error', message: '旧进程 20 秒内未退出，已取消更新', progress: 0, error: 'old_pid_alive', current: fromVersion })
    return
  }
  if (!(await waitPortFree(PORT, 20_000))) {
    finish({ status: 'error', message: `端口 ${PORT} 未释放，已取消更新`, progress: 0, error: 'port_in_use', current: fromVersion })
    return
  }

  writeState({ status: 'applying', message: '正在备份当前程序文件…', progress: 86 })
  let snapshotCount = 0
  try {
    snapshotCount = snapshot(pending.backupDir)
  } catch (error) {
    finish({ status: 'error', message: `备份当前程序文件失败：${error?.message || error}`, progress: 0, error: 'snapshot_failed', current: fromVersion })
    return
  }

  writeState({ status: 'applying', message: '正在应用新版本文件…', progress: 88 })
  try {
    const applied = applyFrom(pending.staging)
    logLine('info', 'files applied', { applied, snapshot: snapshotCount, backup: pending.backupDir })
  } catch (error) {
    logLine('error', 'apply failed', { message: String(error?.message || error) })
    try { restoreFrom(pending.backupDir) } catch { /* ignore */ }
    finish({ status: 'error', message: `覆盖文件失败：${error?.message || error}`, progress: 0, error: 'apply_failed', current: fromVersion })
    return
  }

  writeState({ status: 'verifying', message: '正在启动新版本并等待健康检查…', progress: 92 })
  const pid = startServer()
  logLine('info', 'new server started', { pid, target: pending.target })
  const health = await waitHealthy(pid, pending.target)
  if (health.ok) {
    cleanupStaging()
    writeState({
      status: 'success',
      message: `已更新到 v${pending.target}（健康检查通过）`,
      progress: 100,
      current: String(pending.target),
      target: String(pending.target),
      finishedAt: Date.now(),
      rolledBack: false,
      error: '',
    })
    finish({ status: 'success', message: `已更新到 v${pending.target}`, current: String(pending.target) })
    return
  }

  // 失败：停新进程 → 恢复程序快照 → 可选恢复数据库 → 拉起旧版本
  logLine('warn', 'health failed, rolling back', { error: health.error, pid })
  writeState({ status: 'verifying', message: `新版本启动失败，正在回滚：${health.error}`, progress: 95, error: health.error })
  killTree(pid)
  await waitExit(pid, 10_000)
  await waitPortFree(PORT, 10_000)

  let restored = 0
  try { restored = restoreFrom(pending.backupDir) } catch (error) {
    logLine('error', 'restore files failed', { message: String(error?.message || error) })
  }
  if (pending.rollback && pending.dbBackup && existsSync(pending.dbBackup)) {
    try {
      const db = path.join(DATA, 'relay.db')
      for (const suffix of ['', '-wal', '-shm']) {
        try { rmSync(db + suffix, { force: true }) } catch { /* ignore */ }
      }
      copyFileSync(pending.dbBackup, db)
      logLine('info', 'database restored', { backup: pending.dbBackup })
    } catch (error) {
      logLine('error', 'database restore failed', { message: String(error?.message || error) })
    }
  }
  const oldPid = startServer()
  logLine('warn', 'old version restarted', { pid: oldPid, restoredFiles: restored, from: fromVersion })
  finish({
    status: 'error',
    message: `更新到 v${pending.target} 失败，已回滚到 v${fromVersion}：${health.error}`,
    progress: 0,
    current: fromVersion,
    target: String(pending.target),
    finishedAt: Date.now(),
    rolledBack: true,
    error: 'health_failed',
  })
}

main().catch((error) => {
  logLine('error', 'supervisor crashed', { message: String(error?.stack || error) })
  finish({
    status: 'error',
    message: `更新器异常：${error?.message || error}`,
    progress: 0,
    error: 'supervisor_crashed',
  })
})
