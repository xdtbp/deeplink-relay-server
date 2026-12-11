/**
 * 程序内自动更新：GitHub Release → 预下载/校验/预检 → 外部更新器 → 健康验证/回滚。
 *
 * 设计要点：
 *   - 下载、解压、SHA256、版本与依赖预检都在服务运行期间完成（不占停机时间）；
 *   - 真正覆盖文件由独立的 scripts/update-supervisor.mjs 在旧进程退出后执行，
 *     它会健康检查，失败时恢复程序快照（以及更新前数据库备份）并拉起旧版本；
 *   - data / node_modules / node 运行时永不覆盖；依赖或 Node 版本变化时拒绝自动更新；
 *   - 更新状态持久化到 data/updates/state.json，重启后仍可查询。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs'
import { Readable } from 'node:stream'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { config } from './config.mjs'
import { openZipFile } from './archive-import.mjs'
import { checkForUpdate } from './update.mjs'
import { log } from './http.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORK = path.join(config.dataDir, 'updates')
const STATE_FILE = path.join(WORK, 'state.json')
const PENDING_FILE = path.join(WORK, 'pending.json')
const MAX_ZIP = 200 * 1024 * 1024
const RUNNING = new Set(['preparing', 'downloading', 'extracting', 'restarting', 'applying', 'verifying'])

const DEFAULT_STATE = {
  status: 'idle',
  message: '',
  progress: 0,
  current: config.version,
  target: '',
  startedAt: 0,
  finishedAt: 0,
  rolledBack: false,
  error: '',
}

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

const loadState = () => {
  const saved = readJson(STATE_FILE)
  return saved && typeof saved === 'object' ? saved : {}
}

let state = { ...DEFAULT_STATE, ...loadState(), current: config.version }

const persist = () => {
  try {
    mkdirSync(WORK, { recursive: true })
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8')
  } catch { /* 状态写失败不影响更新本身 */ }
}

const setState = (patch) => {
  Object.assign(state, patch)
  persist()
}

export const updateState = () => ({ ...state, current: config.version })

/** 流式计算文件 SHA256，避免把 200MB 包一次性读进内存 */
const fileSha256 = (file) => new Promise((resolve, reject) => {
  const hash = createHash('sha256')
  createReadStream(file)
    .on('data', (chunk) => hash.update(chunk))
    .on('end', () => resolve(hash.digest('hex')))
    .on('error', reject)
})

/** 只覆盖这些路径，其它条目（node_modules、data 等）一律跳过 */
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

const ensureDirs = () => {
  mkdirSync(WORK, { recursive: true })
}

const download = async (url, dest) => {
  const headers = {
    // GitHub API 资产端点要求 application/octet-stream；普通下载也接受 zip
    accept: 'application/octet-stream, application/zip, */*',
    'user-agent': `deeplink-relay-server/${config.version}`,
  }
  if (/^https:\/\/api\.github\.com\//i.test(String(url)) && config.update.token) {
    headers.authorization = `Bearer ${config.update.token}`
  }
  let lastError = null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 1200 * attempt))
    try {
      const response = await fetch(url, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(300_000),
      })
      if (!response.ok || !response.body) {
        const error = new Error(`下载失败：HTTP ${response.status}`)
        error.status = response.status
        // 404/401/403 之类换网络也没用；5xx / 429 才重试
        if (![429, 500, 502, 503, 504].includes(response.status)) throw error
        lastError = error
        continue
      }
      const length = Number(response.headers.get('content-length') || 0)
      if (length > MAX_ZIP) throw new Error('发布包超过 200 MB，已拒绝')
      let written = 0
      const file = createWriteStream(dest)
      try {
        for await (const chunk of Readable.fromWeb(response.body)) {
          written += chunk.length
          if (written > MAX_ZIP) {
            file.destroy()
            throw new Error('发布包超过 200 MB，已拒绝')
          }
          if (!file.write(chunk)) {
            await new Promise((resolve) => file.once('drain', resolve))
          }
          if (length) setState({ progress: Math.min(45, Math.round((written / length) * 45)) })
        }
        await new Promise((resolve, reject) => {
          file.end(() => resolve())
          file.on('error', reject)
        })
      } catch (error) {
        try { file.destroy() } catch { /* ignore */ }
        throw error
      }
      return written
    } catch (error) {
      lastError = error
      const cause = error?.cause?.code || error?.cause?.message || ''
      log.warn('update.download_failed', {
        attempt: attempt + 1,
        message: String(error?.message ?? error),
        cause,
      })
      // 明确的 4xx（鉴权/不存在）重试无意义，直接失败
      if (error?.status && ![429, 500, 502, 503, 504].includes(error.status)) throw error
    }
  }
  const cause = lastError?.cause?.code || lastError?.cause?.message || ''
  throw new Error(`下载发布包失败${cause ? `（${cause}）` : ''}：${lastError?.message ?? 'unknown'}`)
}

const extract = (zipFile, staging) => {
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  const zip = openZipFile(zipFile)
  try {
    const names = [...zip.entries.keys()]
    const tops = new Set(names.map((name) => name.split('/')[0]).filter(Boolean))
    const only = tops.size === 1 ? [...tops][0] : ''
    // 单一顶层目录通常是包的包装目录（如 deeplink-relay-server-2.20.3-src/）；
    // 不能因为目录名带版本号里的点就排除，否则实际 Release zip 会一个文件都找不到。
    const root = only && !['src', 'public', 'scripts', 'docs', 'test'].includes(only) && names.some((name) => name.startsWith(only + '/'))
      ? only + '/'
      : ''
    let count = 0
    for (const name of names) {
      if (root && !name.startsWith(root)) continue
      const rel = root ? name.slice(root.length) : name
      if (!rel || rel.endsWith('/')) continue
      if (!ALLOWED.some((rule) => rule.test(rel))) continue
      const data = zip.read(name)
      if (!data) continue
      const target = path.join(staging, rel)
      if (!target.startsWith(staging + path.sep)) continue
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, data)
      count += 1
    }
    if (!count) throw new Error('发布包里没有找到程序文件')
    return count
  } finally {
    zip.close?.()
  }
}

const packageOf = (dir) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'))

/** 依赖/Node 要求签名：变化时不允许“只换代码、不换 node_modules” */
const packageSignature = (pkg) => JSON.stringify({
  dependencies: Object.entries(pkg?.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  engines: pkg?.engines ?? {},
})

/** 预下载 + 校验 + 解压 + 版本/依赖预检 + 更新前数据库备份 */
const prepare = async ({ target, downloadUrl, sha256, store }) => {
  ensureDirs()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const zipFile = path.join(WORK, `update-${target}-${stamp}.zip`)
  const staging = path.join(WORK, `staging-${target}-${stamp}`)
  try {
    setState({
      status: 'downloading',
      message: '正在下载新版本…',
      progress: 0,
      current: config.version,
      target,
      startedAt: Date.now(),
      finishedAt: 0,
      error: '',
      rolledBack: false,
    })
    const bytes = await download(downloadUrl, zipFile)

    const expected = String(sha256 || '').toLowerCase()
    if (!expected && !config.update.allowUnsigned) {
      throw new Error('发布包未提供 SHA256，已拒绝自动更新')
    }
    if (expected && !/^[a-f0-9]{64}$/.test(expected)) {
      throw new Error('发布包 SHA256 格式不合法，已拒绝自动更新')
    }
    if (expected) {
      const actual = await fileSha256(zipFile)
      if (actual !== expected) {
        throw new Error(`发布包 SHA256 校验失败（实际 ${actual.slice(0, 12)}…），已拒绝更新`)
      }
    }

    setState({ status: 'extracting', message: `已下载 ${(bytes / 1048576).toFixed(1)} MB，正在解压…`, progress: 55 })
    const count = extract(zipFile, staging)
    const pkg = packageOf(staging)
    const version = String(pkg.version || '').replace(/^[vV]/, '')
    if (version !== String(target).replace(/^[vV]/, '')) {
      throw new Error(`发布包版本不一致（包内 ${version || '空'}，期望 ${target}）`)
    }
    const currentPkg = packageOf(ROOT)
    if (packageSignature(pkg) !== packageSignature(currentPkg)) {
      throw Object.assign(
        new Error('新版本依赖或 Node 版本要求有变化，已停止自动更新；请下载完整 run 包手动升级'),
        { code: 'deps_changed' }
      )
    }

    let dbBackup = ''
    if (config.update.rollback) {
      if (!store?.backup) throw new Error('更新前数据库备份不可用，已取消自动更新')
      const backup = store.backup(`pre-update-${target}-${stamp}.db`)
      dbBackup = backup?.path || ''
      if (!dbBackup) throw new Error('更新前数据库备份失败，已取消自动更新')
    }

    setState({ status: 'preparing', message: `已校验 ${count} 个文件，正在准备重启…`, progress: 80 })
    return { target, zipFile, staging, dbBackup, count, bytes }
  } catch (error) {
    try { rmSync(staging, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(zipFile, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

const startSupervisor = (prepared) => {
  ensureDirs()
  const backupDir = path.join(
    WORK,
    `backup-${config.version}-${new Date().toISOString().replace(/[:.]/g, '-')}`
  )
  const pending = {
    version: 1,
    pid: process.pid,
    cwd: ROOT,
    target: prepared.target,
    staging: prepared.staging,
    zipFile: prepared.zipFile,
    dbBackup: prepared.dbBackup,
    backupDir,
    port: config.port,
    healthTimeoutMs: config.update.healthTimeoutMs,
    rollback: config.update.rollback,
    stateFile: STATE_FILE,
    startedAt: Date.now(),
    fromVersion: config.version,
  }
  writeFileSync(PENDING_FILE, JSON.stringify(pending, null, 2), 'utf8')
  const supervisor = path.join(ROOT, 'scripts', 'update-supervisor.mjs')
  if (!existsSync(supervisor)) throw new Error('缺少 scripts/update-supervisor.mjs，无法自动更新')
  const child = spawn(process.execPath, [supervisor, '--pending', PENDING_FILE], {
    cwd: ROOT,
    env: process.env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  child.unref()
  setState({
    status: 'restarting',
    message: '已准备完成，正在重启并验证新版本…',
    progress: 90,
    target: prepared.target,
  })
  return child
}

/** 触发一次更新（手动接口或自动调度）；下载/预检期间服务仍在线 */
export const applyUpdate = async ({ force = true, store = null } = {}) => {
  const current = updateState()
  if (RUNNING.has(String(current.status))) {
    return { started: false, state: current }
  }
  const info = await checkForUpdate({ force })
  if (!info.ok) {
    setState({
      status: 'error',
      message: `${info.error}${info.hint ? '：' + info.hint : ''}`,
      finishedAt: Date.now(),
      error: info.error || 'check_failed',
    })
    return { started: false, state: updateState() }
  }
  if (!info.hasUpdate) {
    setState({ status: 'idle', message: '已经是最新版本', progress: 0, target: info.latest, error: '' })
    return { started: false, state: updateState() }
  }
  if (!info.downloadUrl) {
    setState({ status: 'error', message: '发布页没有提供可下载的 zip 包', finishedAt: Date.now(), error: 'no_asset' })
    return { started: false, state: updateState() }
  }

  try {
    const prepared = await prepare({ target: info.latest, downloadUrl: info.downloadUrl, sha256: info.sha256 || '', store })
    startSupervisor(prepared)
    log.info('update.staged', {
      from: config.version,
      to: info.latest,
      asset: info.assetName || '',
      dbBackup: prepared.dbBackup,
    })
    // 让接口把响应写回浏览器，再由 supervisor 等待旧进程退出
    try { store?.close?.() } catch { /* 已关闭 */ }
    setTimeout(() => process.exit(0), 800).unref()
    return { started: true, state: updateState() }
  } catch (error) {
    log.warn('update.apply_failed', { message: error?.message ?? String(error) })
    setState({
      status: 'error',
      message: error?.message ?? String(error),
      progress: 0,
      finishedAt: Date.now(),
      error: String(error?.code || 'apply_failed'),
    })
    return { started: false, state: updateState() }
  }
}

/**
 * 启动时恢复更新状态：
 *  - pending 仍在且当前版本已是目标版本 → 视为成功；
 *  - pending 仍在但版本不一致 → 标记失败，保留现场供排查（不自动再次覆盖，避免启动循环）。
 */
export const recoverPendingUpdate = () => {
  const pending = readJson(PENDING_FILE)
  if (!pending) {
    if (RUNNING.has(String(state.status))) {
      if (state.target && String(state.target) === config.version) {
        setState({ status: 'success', message: `已更新到 v${config.version}`, progress: 100, finishedAt: Date.now(), error: '' })
      } else {
        setState({
          status: 'error',
          message: '上次更新未完成（缺少 pending 记录），请检查 data/updates 后重试',
          finishedAt: Date.now(),
          error: 'update_interrupted',
        })
      }
    }
    return updateState()
  }
  const target = String(pending.target || '').replace(/^[vV]/, '')
  if (target && target === config.version) {
    try { rmSync(pending.staging, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(pending.zipFile, { force: true }) } catch { /* ignore */ }
    try { rmSync(PENDING_FILE, { force: true }) } catch { /* ignore */ }
    setState({
      status: 'success',
      message: `已更新到 v${config.version}`,
      progress: 100,
      target: config.version,
      finishedAt: Date.now(),
      error: '',
      rolledBack: false,
    })
    log.info('update.recovered_ok', { target })
    return updateState()
  }
  try { rmSync(PENDING_FILE, { force: true }) } catch { /* ignore */ }
  setState({
    status: 'error',
    message: `更新未完成：当前 v${config.version}，目标 v${target}；备份在 data/updates，请检查后重试`,
    progress: 0,
    target,
    finishedAt: Date.now(),
    error: 'update_incomplete',
  })
  log.warn('update.recovered_incomplete', { current: config.version, target })
  return updateState()
}

/** 自动更新调度是否在允许的时间窗内 */
export const inUpdateWindow = (windowText = config.update.autoWindow) => {
  const text = String(windowText || '').trim()
  if (!text) return true
  const match = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(text)
  if (!match) return true
  const now = new Date()
  const current = now.getHours() * 60 + now.getMinutes()
  const start = Number(match[1]) * 60 + Number(match[2])
  const end = Number(match[3]) * 60 + Number(match[4])
  if (start === end) return true
  return start < end ? current >= start && current < end : current >= start || current < end
}
