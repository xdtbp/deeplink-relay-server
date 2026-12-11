/**
 * 版本更新检查（只读）。
 *
 * 数据源：
 *   1. RELAY_UPDATE_URL   自定义 JSON 清单（内网 / 镜像 / 自建发布页）
 *   2. GitHub Releases    REPO 的最新正式版
 *
 * 设计约束：
 *   - 只比较版本号，不下载、不替换文件、不重启进程。检查更新一旦能执行代码，
 *     就成了「远程代码执行」入口，所以这里永远只返回元数据。
 *   - 网络失败不抛错，全部转成 { ok:false, error, hint }，避免拖垮启动流程。
 *   - 结果缓存 config.update.ttlMs，WebUI 反复打开不会反复打 GitHub（限流 60 次/小时）。
 */
import { config } from './config.mjs'
import { log } from './http.mjs'

/** 版本号解析：支持 v1.2.3 / 1.2.3-beta.1 / 1.2.3+build */
export const parseVersion = (input) => {
  const text = String(input ?? '')
    .trim()
    .replace(/^[vV]/, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.').filter(Boolean) : [],
  }
}

/** 预发布标识比较，遵循 semver：数字段按数值比，数字段小于字母段 */
const comparePre = (left, right) => {
  // 没有预发布标识的版本更高（1.0.0 > 1.0.0-rc.1）
  if (!left.length && !right.length) return 0
  if (!left.length) return 1
  if (!right.length) return -1
  const max = Math.max(left.length, right.length)
  for (let i = 0; i < max; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a === undefined) return -1
    if (b === undefined) return 1
    const na = /^\d+$/.test(a)
    const nb = /^\d+$/.test(b)
    if (na && nb) {
      const diff = Number(a) - Number(b)
      if (diff !== 0) return diff > 0 ? 1 : -1
      continue
    }
    if (na !== nb) return na ? -1 : 1
    if (a !== b) return a > b ? 1 : -1
  }
  return 0
}

/**
 * 比较两个版本号：a > b 返回 1，a < b 返回 -1，相等返回 0。
 * 无法解析时返回 0（宁可不提醒，也不要天天误报）。
 */
export const compareVersions = (left, right) => {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  return comparePre(a.pre, b.pre)
}

const CACHE = { at: 0, value: null }

const truncate = (text, max = 4000) => {
  const value = String(text ?? '')
  return value.length > max ? `${value.slice(0, max)}\n…（说明已截断，完整内容见发布页）` : value
}

const baseInfo = () => ({
  current: config.version,
  latest: '',
  hasUpdate: false,
  releaseName: '',
  releaseUrl: '',
  downloadUrl: '',
  sha256: '',
  publishedAt: 0,
  notes: '',
  repo: config.update.repo,
  source: config.update.url ? 'manifest' : 'github',
  tokenConfigured: Boolean(config.update.token),
  auto: Boolean(config.update.auto),
  assetSuffix: config.update.assetSuffix,
  window: config.update.autoWindow || '',
  checkedAt: Date.now(),
})

/** 发布包摘要：只接受 64 位十六进制，兼容 GitHub 的 `sha256:...` 写法 */
const normalizeSha256 = (value) => {
  const text = String(value ?? '').trim().toLowerCase().replace(/^sha256:/, '')
  return /^[a-f0-9]{64}$/.test(text) ? text : ''
}

/** 自定义清单：{ version, url, notes, name, publishedAt } */
const readManifest = async () => {
  const res = await fetch(config.update.url, {
    headers: { accept: 'application/json', 'user-agent': `deeplink-relay-server/${config.version}` },
    redirect: 'follow',
    signal: AbortSignal.timeout(config.update.timeoutMs),
  })
  if (!res.ok) {
    const error = new Error(`清单返回 HTTP ${res.status}`)
    error.status = res.status
    throw error
  }
  const body = await res.json()
  const version = body.version ?? body.latest ?? body.tag_name ?? ''
  if (!parseVersion(version)) throw new Error('清单里的版本号无法解析')
  return {
    latest: String(version).replace(/^[vV]/, ''),
    releaseName: String(body.name ?? ''),
    releaseUrl: String(body.url ?? body.html_url ?? ''),
    downloadUrl: String(body.downloadUrl ?? body.zip ?? body.url ?? ''),
    sha256: normalizeSha256(body.sha256 ?? body.digest ?? body.assetSha256 ?? body.checksum),
    publishedAt: Date.parse(body.publishedAt ?? body.published_at ?? '') || 0,
    notes: truncate(body.notes ?? body.body ?? ''),
  }
}

const readGitHub = async () => {
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': `deeplink-relay-server/${config.version}`,
    'x-github-api-version': '2022-11-28',
  }
  // 仓库公开后不需要令牌；仍为私有时必须给（只读的 fine-grained PAT 即可）
  if (config.update.token) headers.authorization = `Bearer ${config.update.token}`
  const url = `https://api.github.com/repos/${config.update.repo}/releases/latest`
  const res = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(config.update.timeoutMs),
  })
  if (!res.ok) {
    const error = new Error(`GitHub 返回 HTTP ${res.status}`)
    error.status = res.status
    error.rate = res.headers.get('x-ratelimit-remaining') === '0'
    throw error
  }
  const body = await res.json()
  const version = body.tag_name ?? body.name ?? ''
  if (!parseVersion(version)) throw new Error('发布页的 tag 不是合法版本号')
  // 优先按配置的后缀选资产（默认 -src.zip：只更新代码，体积最小）；
  // 没有匹配再退回任意 zip。自动更新会校验 SHA256，不受下载顺序影响。
  const assets = Array.isArray(body.assets) ? body.assets : []
  const usable = assets.filter((item) => /\.zip$/i.test(String(item?.name ?? '')) && Number(item?.size ?? 0) > 0)
  const suffix = String(config.update.assetSuffix || '').toLowerCase()
  const asset =
    (suffix ? usable.find((item) => String(item?.name ?? '').toLowerCase().endsWith(suffix)) : null) ||
    usable[0] ||
    null
  // 资产走 api.github.com 端点：github.com/release-assets 在部分网络会超时/重置，
  // API 端点配合 Accept: application/octet-stream 可稳定拿到同一份资产。
  const apiAssetUrl = asset?.id
    ? `https://api.github.com/repos/${config.update.repo}/releases/assets/${encodeURIComponent(String(asset.id))}`
    : ''
  return {
    latest: String(version).replace(/^[vV]/, ''),
    releaseName: String(body.name ?? ''),
    releaseUrl: String(body.html_url ?? ''),
    downloadUrl: apiAssetUrl || String(asset?.browser_download_url ?? '') ||
      String(body.zipball_url ?? '') ||
      `https://github.com/${config.update.repo}/archive/refs/tags/${body.tag_name}.zip`,
    assetName: String(asset?.name ?? ''),
    assetSize: Number(asset?.size) || 0,
    sha256: normalizeSha256(asset?.digest ?? asset?.sha256 ?? ''),
    publishedAt: Date.parse(body.published_at ?? '') || 0,
    notes: truncate(body.body ?? ''),
  }
}

const describeFailure = (error) => {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return {
      error: `连接超时（${Math.round(config.update.timeoutMs / 1000)} 秒）`,
      hint: '服务器访问不了 GitHub，可设置 RELAY_UPDATE_URL 指向自建清单，或设置代理。',
    }
  }
  if (error?.status === 404) {
    return {
      error: '找不到发布页（HTTP 404）',
      hint: config.update.token
        ? '仓库名或令牌权限不对：令牌需要该仓库的 Contents / Releases 只读权限。'
        : '仓库可能仍是私有的；私有仓库需要配置 RELAY_UPDATE_TOKEN（只读令牌）。',
    }
  }
  if (error?.status === 401) {
    return { error: '令牌无效（HTTP 401）', hint: '检查 RELAY_UPDATE_TOKEN 是否过期或被撤销。' }
  }
  if (error?.status === 403 && error?.rate) {
    return { error: 'GitHub 接口限流（HTTP 403）', hint: '未认证请求每小时只有 60 次；配置 RELAY_UPDATE_TOKEN 可提高到 5000 次。' }
  }
  if (error?.status === 403) {
    return { error: '被 GitHub 拒绝（HTTP 403）', hint: '令牌缺少仓库读取权限，或该仓库未授权给这个令牌。' }
  }
  return { error: error?.message ?? String(error), hint: '稍后重试，或检查服务器的出网 / DNS 设置。' }
}

const runCheck = async () => {
  const base = baseInfo()
  if (!config.update.enabled) {
    return { ...base, ok: false, error: '更新检查已关闭', hint: '设置 RELAY_UPDATE_CHECK=1 后重启即可开启。' }
  }
  try {
    const remote = config.update.url ? await readManifest() : await readGitHub()
    return {
      ...base,
      ...remote,
      ok: true,
      // 只有远端严格大于本地才算「有新版本」：同版本、降级、非法版本都不提醒
      hasUpdate: compareVersions(remote.latest, config.version) > 0,
    }
  } catch (error) {
    const failure = describeFailure(error)
    return { ...base, ok: false, ...failure }
  }
}

/**
 * 检查更新。force=false 时走缓存（默认 6 小时）。
 * 注意：返回值永远包含 current，前端只读展示。
 */
export const checkForUpdate = async ({ force = false } = {}) => {
  const now = Date.now()
  if (!force && CACHE.value && now - CACHE.at < config.update.ttlMs) {
    return { ...CACHE.value, cached: true }
  }
  const value = await runCheck()
  CACHE.at = now
  CACHE.value = value
  return { ...value, cached: false }
}

/**
 * 启动时后台检查并打印到控制台：有新版本才醒目提示，其余只留一行。
 * quiet=true 用于定时轮询——只有真的发现新版本才出声，避免日志刷屏。
 */
export const announceUpdate = async ({ quiet = false } = {}) => {
  const info = await checkForUpdate()
  if (!info.ok) {
    if (quiet) {
      log.debug('update.check_failed', { error: info.error, hint: info.hint })
      return info
    }
    console.log(`检查更新：${info.error}${info.hint ? `（${info.hint}）` : ''}`)
    log.debug('update.check_failed', { error: info.error, hint: info.hint })
    return info
  }
  if (!info.hasUpdate) {
    if (!quiet) console.log(`检查更新：已是最新版本 v${info.current}`)
    return info
  }
  console.log('')
  console.log(`发现新版本：v${info.current} → v${info.latest}`)
  if (info.releaseName) console.log(`  发布：${info.releaseName}`)
  if (info.releaseUrl) console.log(`  下载：${info.releaseUrl}`)
  if (info.notes) {
    const firstLines = info.notes.split(/\r?\n/).filter(Boolean).slice(0, 4)
    for (const line of firstLines) console.log(`  ${line}`)
  }
  console.log('  提示：替换程序文件后重启进程即可，数据目录无需迁移。')
  console.log('')
  log.info('update.available', { current: info.current, latest: info.latest, url: info.releaseUrl })
  return info
}
