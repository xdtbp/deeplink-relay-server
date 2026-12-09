/**
 * 程序内自动更新：从 GitHub Release 拉取发布包，解压后覆盖程序文件，再自动重启。
 *
 * 安全边界：
 *   - 只接受 .zip，大小上限 200 MB
 *   - 只覆盖程序目录白名单（src / public / scripts / docs / package.json / 启动脚本），
 *     永不触碰 data、backup、node_modules
 *   - 覆盖前把现有文件复制到 data/updates/backup-<版本>，失败可人工回滚
 *   - 只有 package.json 的版本与远端一致才继续，避免拿到半截包
 *
 * 真正的重启交给 scripts/relaunch.mjs（等本进程退出后再拉起）。
 */
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openZipFile } from './archive-import.mjs'
import { checkForUpdate } from './update.mjs'
import { relaunch } from './restart.mjs'
import { log } from './http.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORK = path.join(ROOT, 'data', 'updates')
const MAX_ZIP = 200 * 1024 * 1024

/** 只覆盖这些路径，其它条目（node_modules、data 等）一律跳过 */
const ALLOWED = [
  /^src\//,
  /^public\//,
  /^scripts\//,
  /^docs\//,
  /^test\//,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^LICENSE$/,
  /^README\.md$/,
  /^start-[A-Za-z0-9_-]+\.(bat|sh)$/,
  /^关闭中继\.vbs$/,
  /^启动-无窗口\.vbs$/,
]

const state = {
  status: 'idle',
  message: '',
  progress: 0,
  current: '',
  target: '',
  startedAt: 0,
  finishedAt: 0,
}

const setState = (patch) => {
  Object.assign(state, patch)
}

export const updateState = () => ({ ...state })

const ensureDirs = () => {
  mkdirSync(WORK, { recursive: true })
}

const download = async (url, dest) => {
  const response = await fetch(url, {
    headers: {
      accept: 'application/zip,application/octet-stream,*/*',
      'user-agent': `deeplink-relay-server/${state.current}`,
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(300_000),
  })
  if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_ZIP) throw new Error('发布包超过 200 MB，已拒绝')
  let written = 0
  const file = createWriteStream(dest)
  for await (const chunk of Readable.fromWeb(response.body)) {
    written += chunk.length
    if (written > MAX_ZIP) {
      file.destroy()
      throw new Error('发布包超过 200 MB，已拒绝')
    }
    if (!file.write(chunk)) {
      await new Promise((resolve) => file.once('drain', resolve))
    }
    if (length) setState({ progress: Math.min(55, Math.round((written / length) * 55)) })
  }
  await new Promise((resolve, reject) => {
    file.end(() => resolve())
    file.on('error', reject)
  })
  return written
}

const extract = (zipFile, staging) => {
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  const zip = openZipFile(zipFile)
  try {
    const names = [...zip.entries.keys()]
    // 识别外层包装目录（如 relay-server/、repo-v1.2.3/），但不要把 src/ 当成包装层
    const tops = new Set(names.map((name) => name.split('/')[0]).filter(Boolean))
    const only = tops.size === 1 ? [...tops][0] : ''
    const root = only && !['src', 'public', 'scripts', 'docs', 'test'].includes(only) && !only.includes('.')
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

const walk = (dir, rel = '') => {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const relPath = rel ? path.join(rel, entry.name) : entry.name
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full, relPath))
    else out.push(relPath)
  }
  return out
}

const snapshotCurrent = () => {
  const dest = path.join(WORK, `backup-${state.current}-${Date.now()}`)
  let count = 0
  for (const dir of ['src', 'public', 'scripts', 'docs']) {
    for (const rel of walk(path.join(ROOT, dir), dir)) {
      const target = path.join(dest, rel)
      mkdirSync(path.dirname(target), { recursive: true })
      try {
        copyFileSync(path.join(ROOT, rel), target)
        count += 1
      } catch {
        /* 单个文件失败不阻断 */
      }
    }
  }
  for (const file of ['package.json', 'package-lock.json', 'README.md', 'LICENSE']) {
    const source = path.join(ROOT, file)
    if (!existsSync(source)) continue
    try {
      copyFileSync(source, path.join(dest, file))
      count += 1
    } catch {
      /* ignore */
    }
  }
  return { dir: dest, count }
}

const applyFiles = (staging) => {
  let count = 0
  for (const rel of walk(staging)) {
    const source = path.join(staging, rel)
    const target = path.join(ROOT, rel)
    mkdirSync(path.dirname(target), { recursive: true })
    copyFileSync(source, target)
    count += 1
  }
  return count
}

const run = async ({ target, downloadUrl, store }) => {
  ensureDirs()
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const zipFile = path.join(WORK, `update-${stamp}.zip`)
  const staging = path.join(WORK, `staging-${stamp}`)
  try {
    setState({ status: 'downloading', message: '正在下载发布包…', progress: 0, target })
    const bytes = await download(downloadUrl, zipFile)
    setState({ status: 'extracting', message: `已下载 ${(bytes / 1048576).toFixed(1)} MB，正在解压…`, progress: 60 })
    const count = extract(zipFile, staging)
    const pkg = JSON.parse(readFileSync(path.join(staging, 'package.json'), 'utf8'))
    const version = String(pkg.version || '').replace(/^[vV]/, '')
    if (version !== String(target).replace(/^[vV]/, '')) {
      throw new Error(`发布包版本不一致（包内 ${version || '空'}，期望 ${target}）`)
    }
    setState({ status: 'applying', message: `已解压 ${count} 个文件，正在备份当前版本…`, progress: 75 })
    const snapshot = snapshotCurrent()
    const applied = applyFiles(staging)
    setState({ status: 'restarting', message: `已更新 ${applied} 个文件，正在重启…`, progress: 95 })
    log.info('update.applied', { from: state.current, to: target, files: applied, snapshot: snapshot.dir })
    // 先关库让 WAL 落盘，再交给 relaunch 拉起新进程
    try { store?.close?.() } catch { /* 已关闭 */ }
    relaunch()
    setState({ status: 'done', message: '更新完成，正在重启', progress: 100, finishedAt: Date.now() })
  } catch (error) {
    log.warn('update.apply_failed', { message: error?.message ?? String(error) })
    setState({
      status: 'error',
      message: error?.message ?? String(error),
      progress: 0,
      finishedAt: Date.now(),
    })
  } finally {
    try { rmSync(staging, { recursive: true, force: true }) } catch { /* ignore */ }
    try { rmSync(zipFile, { force: true }) } catch { /* ignore */ }
  }
}

/** 触发一次自动更新；返回当前状态（真正的进度靠轮询 updateState） */
export const applyUpdate = async ({ force = true, store = null } = {}) => {
  if (['downloading', 'extracting', 'applying', 'restarting'].includes(state.status)) {
    return { started: false, state: updateState() }
  }
  const info = await checkForUpdate({ force })
  if (!info.ok) {
    setState({ status: 'error', message: `${info.error}${info.hint ? '：' + info.hint : ''}`, finishedAt: Date.now() })
    return { started: false, state: updateState() }
  }
  if (!info.hasUpdate) {
    setState({ status: 'idle', message: '已经是最新版本', progress: 0, target: info.latest })
    return { started: false, state: updateState() }
  }
  if (!info.downloadUrl) {
    setState({ status: 'error', message: '发布页没有提供可下载的 zip 包', finishedAt: Date.now() })
    return { started: false, state: updateState() }
  }
  setState({
    status: 'downloading',
    message: '准备下载…',
    progress: 0,
    current: info.current,
    target: info.latest,
    startedAt: Date.now(),
    finishedAt: 0,
  })
  void run({ target: info.latest, downloadUrl: info.downloadUrl, store })
  return { started: true, state: updateState() }
}
