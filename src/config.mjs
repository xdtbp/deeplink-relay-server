/**
 * 集中配置：只从环境变量读取，便于容器化与多平台部署。
 * 所有默认值都偏向「安全」：默认拒绝未知来源、默认限制请求体、默认不信任代理头。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

/** 版本号只有一个来源：package.json。启动横幅、健康检查、更新比较都读它 */
const pkg = (() => {
  try {
    return JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  } catch {
    return {}
  }
})()

const str = (value, fallback = '') => (value === undefined ? fallback : String(value))
const num = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}
const bool = (value, fallback = false) =>
  value === undefined ? fallback : /^(1|true|yes|on)$/i.test(String(value).trim())
const list = (value, fallback = []) =>
  value === undefined || String(value).trim() === ''
    ? fallback
    : String(value)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)

const dataDir = path.resolve(str(process.env.RELAY_DATA_DIR, path.join(ROOT, 'data')))

export const config = {
  root: ROOT,
  version: str(pkg.version, '0.0.0'),
  name: str(process.env.RELAY_NAME, '中继服务器'),

  host: str(process.env.RELAY_HOST, '0.0.0.0'),
  port: num(process.env.RELAY_PORT, 8443),
  tlsCert: str(process.env.RELAY_TLS_CERT),
  tlsKey: str(process.env.RELAY_TLS_KEY),
  publicOrigin: str(process.env.RELAY_PUBLIC_ORIGIN).replace(/\/+$/, ''),
  /**
   * 内置 HTTPS 桥端口（0 = 关闭）。
   * 场景：公网 HTTPS → frp/隧道 → 本地明文。隧道通常不会带 X-Forwarded-Proto，
   * 中继就以为自己是 HTTP。把 frpc 的 localPort 指向这个端口，桥会补上
   * X-Forwarded-Proto: https 再转给主端口，协议识别与 Cookie Secure 就正确了。
   */
  httpsBridgePort: num(process.env.RELAY_HTTPS_BRIDGE_PORT, 0),

  dataDir,
  dbFile: path.resolve(str(process.env.RELAY_DATA, path.join(dataDir, 'relay.db'))),

  /** 用于加密 DSH 令牌 / 上游 Key；留空则自动生成 data/secret.key */
  secret: str(process.env.RELAY_SECRET),

  /** 只有确实在 Nginx/Caddy 后面才打开，否则伪造 X-Forwarded-For 可绕过限速 */
  trustProxy: bool(process.env.RELAY_TRUST_PROXY, false),

  /** 逗号分隔；* 表示任意来源（不带 Cookie 的令牌请求） */
  allowedOrigins: list(process.env.RELAY_ALLOWED_ORIGINS),
  /** Android WebView 可能发 Origin: null */
  allowNullOrigin: bool(process.env.RELAY_ALLOW_NULL_ORIGIN, true),
  /** Android WebView 本地资源的固定 Origin；默认放行，仍要求 x-relay-token */
  allowWebviewOrigin: bool(process.env.RELAY_ALLOW_WEBVIEW_ORIGIN, true),
  /** 允许局域网 / 回环来源，方便本机客户端直连 */
  allowLanOrigins: bool(process.env.RELAY_ALLOW_LAN_ORIGINS, true),

  upstream: str(process.env.RELAY_UPSTREAM, 'https://api.deepseek.com').replace(/\/+$/, ''),
  upstreamKey: str(process.env.RELAY_UPSTREAM_KEY),
  /** 没有任何 Key 时，自动使用该用户默认的 DSH 账号（仅限 DeepSeek 上游） */
  autoDshDefault: bool(process.env.RELAY_AUTO_DSH_DEFAULT, true),
  platform: str(process.env.RELAY_PLATFORM, 'https://platform.deepseek.com').replace(/\/+$/, ''),
  /** DSH 授权回调；平台通常只接受回环地址，公网部署需显式配置并确认平台放行 */
  dshRedirectUri: str(process.env.RELAY_DSH_REDIRECT_URI).replace(/\/+$/, ''),
  allowPrivateUpstream: bool(process.env.RELAY_ALLOW_PRIVATE_UPSTREAM, false),

  /** 默认放行 DeepSeek 官方已知前缀；新增能力时用环境变量追加 */
  proxyPrefixes: list(process.env.RELAY_PROXY_PREFIXES, [
    '/anthropic/',
    '/chat/',
    '/user/',
    '/models',
    '/v1/',
    '/beta/',
  ]),

  maxBody: {
    auth: num(process.env.RELAY_MAX_AUTH_BODY, 64 * 1024),
    json: num(process.env.RELAY_MAX_JSON_BODY, 4 * 1024 * 1024),
    sync: num(process.env.RELAY_MAX_SYNC_BODY, 32 * 1024 * 1024),
    proxy: num(process.env.RELAY_MAX_PROXY_BODY, 256 * 1024 * 1024),
  },

  limits: {
    /** 单次批量同步最多条数 */
    // 单次批量同步上限。客户端一次同步可能有上千条，200 会导致 8 次往返；
    // 提高后配合客户端分批，1471 条只需 3 次请求。
    batch: num(process.env.RELAY_BATCH_LIMIT, 500),
    /** changes 单页最多条数 */
    // 一次能取多少条变更。2000 条约 200KB，绝大多数库一次就能拉完；
    // 客户端仍按 hasMore 循环，只是往返次数从「几千/500」降到 1 次。
    changesPage: num(process.env.RELAY_CHANGES_PAGE, 2000),
    /** 每用户最多保留的 DSH 账号 */
    dshAccounts: num(process.env.RELAY_DSH_LIMIT, 20),
    /** 请求头最大字节数 */
    maxHeaderSize: num(process.env.RELAY_MAX_HEADER_SIZE, 32 * 1024),
  },

  rate: {
    loginPerIp: num(process.env.RELAY_LOGIN_PER_IP, 10),
    loginWindowMs: num(process.env.RELAY_LOGIN_WINDOW_MS, 10 * 60_000),
    // 同步/管理类接口：批量同步一次可能拉几十条，阈值要给足。
    // 之前 600/分钟会被「1471 条逐条 PUT」的客户端瞬间打爆，表现为「请求过多请重试」。
    apiPerMinute: num(process.env.RELAY_API_PER_MINUTE, 6000),
    proxyPerMinute: num(process.env.RELAY_PROXY_PER_MINUTE, 120),
  },

  /** SSE 断点续推缓冲（纯内存） */
  stream: {
    enabled: bool(process.env.RELAY_STREAM_RESUME, true),
    ttlMs: num(process.env.RELAY_STREAM_TTL_MS, 30 * 60_000),
    maxFrames: num(process.env.RELAY_STREAM_MAX_FRAMES, 20_000),
    sweepMs: num(process.env.RELAY_STREAM_SWEEP_MS, 30_000),
    tailPollMs: num(process.env.RELAY_STREAM_TAIL_POLL_MS, 500),
    heartbeatMs: num(process.env.RELAY_STREAM_HEARTBEAT_MS, 15_000),
    orphanTimeoutMs: num(process.env.RELAY_STREAM_ORPHAN_MS, 90_000),
  },

  /** 上游熔断：滑动窗口内失败达阈值即开路，冷却后半开试探 */
  breaker: {
    failureThreshold: num(process.env.RELAY_BREAKER_THRESHOLD, 5),
    windowMs: num(process.env.RELAY_BREAKER_WINDOW_MS, 60_000),
    cooldownMs: num(process.env.RELAY_BREAKER_COOLDOWN_MS, 30_000),
    maxAttempts: num(process.env.RELAY_RETRY_MAX_ATTEMPTS, 2),
    baseBackoffMs: num(process.env.RELAY_RETRY_BASE_MS, 200),
    maxBackoffMs: num(process.env.RELAY_RETRY_MAX_MS, 2000),
    /** 小于该字节数的请求体会缓冲，使重试可重放；大文件保持流式 */
    replayBodyMax: num(process.env.RELAY_RETRY_BODY_MAX, 2 * 1024 * 1024),
  },

  sync: {
    /** 变更流水保留天数；过期且已确认的流水会被清理 */
    retentionDays: num(process.env.RELAY_SYNC_RETENTION_DAYS, 180),
    /** 回收站保留天数：软删除的会话在此期间可恢复 */
    trashRetentionDays: num(process.env.RELAY_TRASH_RETENTION_DAYS, 7),
    /** 单会话 payload 上限，超过直接拒绝，避免一条记录拖垮库 */
    maxPayload: num(process.env.RELAY_MAX_PAYLOAD, 24 * 1024 * 1024),
    /** 大于该字节数才压缩（gzip），0 表示关闭 */
    compressAbove: num(process.env.RELAY_COMPRESS_ABOVE, 4096),
  },

  /** 文件原件归档：保持客户端 IndexedDB 之外的一份服务端副本 */
  files: {
    enabled: bool(process.env.RELAY_FILES_ENABLED, true),
    dir: path.resolve(str(process.env.RELAY_FILES_DIR, path.join(dataDir, 'files'))),
    maxBytes: num(process.env.RELAY_FILES_MAX_BYTES, 64 * 1024 * 1024),
    textMaxBytes: num(process.env.RELAY_FILES_TEXT_MAX_BYTES, 16 * 1024 * 1024),
    tokenTtlMs: num(process.env.RELAY_FILES_TOKEN_TTL_MS, 30 * 60_000),
    tokenSecret: str(process.env.RELAY_FILES_TOKEN_SECRET),
    maxRefs: num(process.env.RELAY_FILES_MAX_REFS, 4000),
    /** 附件压缩用的 ffmpeg 路径；空则从 PATH / 常见位置自动探测 */
    ffmpeg: str(process.env.RELAY_FFMPEG),
  },

  backup: {
    /** 备份目录；默认放在 data/backups，便于一起打包带走 */
    dir: path.resolve(str(process.env.RELAY_BACKUP_DIR, path.join(dataDir, 'backups'))),
    /** 自动备份间隔（小时）；0 表示关闭自动备份 */
    intervalHours: num(process.env.RELAY_BACKUP_INTERVAL_HOURS, 24),
    /** 最多保留多少份，超出自动删除最旧的 */
    keep: num(process.env.RELAY_BACKUP_KEEP, 14),
  },

  /** 启用 TLS 后，可另开一个 HTTP 端口做 301 跳转（如 80） */
  httpsRedirectPort: num(process.env.RELAY_HTTPS_REDIRECT_PORT, 0),

  /** 会话搜索：全库扫描 + 抽取文本缓存 */
  search: {
    /** 单次最多扫多少条（防止几十万条会话把请求拖死；正常库远小于此值） */
    maxScan: num(process.env.RELAY_SEARCH_MAX_SCAN, 20000),
    /** 缓存字符数上限；超出按写入顺序淘汰 */
    cacheChars: num(process.env.RELAY_SEARCH_CACHE_CHARS, 24_000_000),
  },

  /** DeepSeek 网页版账号（官方历史记录拉取） */
  dsweb: {
    /** 官方站点；测试可指向本地 mock */
    base: str(process.env.RELAY_DSWEB_BASE, 'https://chat.deepseek.com').replace(/\/+$/, ''),
    timeoutMs: num(process.env.RELAY_DSWEB_TIMEOUT_MS, 20000),
    /** PoW WASM 地址；留空自动从官网前端发现（hash 会变） */
    wasmUrl: str(process.env.RELAY_DSWEB_WASM_URL),
    /** 拉取并发与请求间隔，避免触发官方限流 */
    concurrency: num(process.env.RELAY_DSWEB_CONCURRENCY, 2),
    intervalMs: num(process.env.RELAY_DSWEB_INTERVAL_MS, 300),
    /**
     * 附件原件下载域名。官方前端的文件服务与主站不同域：
     *   files.deepseek.com/api + signed_path + &ty=p（图片预览）/ &ty=r（原文件）
     */
    filesBase: str(process.env.RELAY_DSWEB_FILES_BASE, 'https://files.deepseek.com/api').replace(/\/+$/, ''),
  },

  /** 版本更新检查：只读远端元数据，不下载、不替换文件 */
  update: {
    enabled: bool(process.env.RELAY_UPDATE_CHECK, true),
    repo: str(process.env.RELAY_UPDATE_REPO, 'xdtbp/deeplink-relay-server'),
    /** 自定义 JSON 清单地址；设置后优先于 GitHub，便于内网 / 镜像部署 */
    url: str(process.env.RELAY_UPDATE_URL),
    /** 仓库公开后可以留空；私有时需只读令牌，避免检查更新变成 404 */
    token: str(process.env.RELAY_UPDATE_TOKEN),
    timeoutMs: num(process.env.RELAY_UPDATE_TIMEOUT_MS, 8000),
    /** 检查结果缓存时长；GitHub 未认证只有 60 次/小时，别查太勤 */
    ttlMs: num(process.env.RELAY_UPDATE_TTL_MS, 6 * 3600_000),
    /** 发布包没有 SHA256 时是否仍允许自动更新（默认拒绝，避免被投毒包覆盖代码） */
    allowUnsigned: bool(process.env.RELAY_UPDATE_ALLOW_UNSIGNED, false),
    /** 自动更新：检查到新版本后自动下载并重启；默认关闭，需显式开启 */
    auto: bool(process.env.RELAY_UPDATE_AUTO, false),
    /** 自动检查间隔（毫秒），默认 6 小时 */
    autoIntervalMs: Math.max(10 * 60_000, num(process.env.RELAY_UPDATE_INTERVAL_MS, 6 * 3600_000)),
    /** 允许执行更新的时间窗（HH:MM-HH:MM，支持跨天）；为空表示不限制 */
    autoWindow: str(process.env.RELAY_UPDATE_WINDOW),
    /** 优先使用的资产后缀；默认 -src.zip（仅代码，体积小），没有时回退任意 zip */
    assetSuffix: str(process.env.RELAY_UPDATE_ASSET_SUFFIX, '-src.zip'),
    /** 更新后等待 /healthz 正常的最长时间 */
    healthTimeoutMs: Math.max(15_000, num(process.env.RELAY_UPDATE_HEALTH_TIMEOUT_MS, 90_000)),
    /** 更新失败时是否自动恢复旧版本（程序文件 + 更新前数据库） */
    rollback: bool(process.env.RELAY_UPDATE_ROLLBACK, true),
  },

  logLevel: str(process.env.RELAY_LOG_LEVEL, 'info'),
  /** 调用流水保留天数 */
  callRetentionDays: num(process.env.RELAY_CALL_RETENTION_DAYS, 90),
}

export const secure = Boolean(config.tlsCert && config.tlsKey)
