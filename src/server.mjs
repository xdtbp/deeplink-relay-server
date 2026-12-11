/**
 * 进程入口：装配存储、限速、路由与 HTTP(S) 服务。
 *
 * 运行：node src/server.mjs
 * 首次启动会建库并打印管理员密码（只打印一次）。
 */
import http from 'node:http'
import https from 'node:https'
import { readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { config, secure } from './config.mjs'
import { startHttpsBridge } from './https-bridge.mjs'
import { Store } from './store.mjs'
import {
  applyCors,
  applySecurityHeaders,
  clientIp,
  fail,
  log,
  originAllowed,
  RateLimiter,
  requestId,
  Semaphore,
} from './http.mjs'
import { createRouter } from './routes.mjs'
import { sweepDsh } from './dsh.mjs'
import { retentionPolicy } from './settings.mjs'
import { FileArchive } from './files.mjs'
import { repairSessions } from './session-repair.mjs'
import { createDshBalanceTimer } from './dsh-balance.mjs'
import { createUpstreamBalanceTimer } from './upstream-balance.mjs'
import { announceUpdate } from './update.mjs'
import { checkForUpdate } from './update.mjs'
import { applyUpdate, inUpdateWindow, recoverPendingUpdate, updateState } from './self-update.mjs'
import { startDsWebScheduler } from './dsweb-routes.mjs'

const store = new Store()
const files = config.files.enabled ? new FileArchive(store) : null

const ctx = {
  store,
  files,
  limiter: {
    ip: new RateLimiter(),
    user: new RateLimiter(),
    api: new RateLimiter(),
    proxy: new RateLimiter(),
  },
  // 限制同时打到上游的请求，避免慢上游把连接和内存吃满
  proxyGate: new Semaphore(64),
}

const bootstrap = async () => {
  const count = store.listUsers().length
  if (count > 0) return null
  // 容器化部署可用 RELAY_ADMIN_PASSWORD 指定初始密码；未设置则随机生成并只打印一次
  const password = process.env.RELAY_ADMIN_PASSWORD || randomBytes(9).toString('base64url')
  const admin = await store.createUser('admin', password, true)
  store.audit(admin.id, 'bootstrap.admin', admin.id, '首次启动自动创建')
  return { username: 'admin', password, generated: !process.env.RELAY_ADMIN_PASSWORD }
}

const handler = async (req, res) => {
  const id = requestId(req)
  res.setHeader('X-Request-Id', id)
  applySecurityHeaders(req, res)
  applyCors(req, res)

  const origin = String(req.headers.origin ?? '')
  if (origin && !originAllowed(req, origin)) {
    fail(req, res, 403, 'origin_blocked', '来源不在允许列表内')
    return
  }

  let url
  try {
    url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`)
  } catch {
    fail(req, res, 400, 'bad_request', '请求地址不合法')
    return
  }

  const started = Date.now()
  try {
    await createRouter(ctx)(req, res, url)
  } catch (error) {
    const status = Number.isInteger(error?.status) ? error.status : 500
    const code = error?.code ?? (status === 500 ? 'internal_error' : 'request_failed')
    if (status >= 500) {
      log.error('request.failed', {
        id,
        method: req.method,
        path: url.pathname,
        status,
        message: error?.message ?? String(error),
        stack: error?.stack?.split('\n').slice(0, 4),
      })
    }
    if (!res.headersSent) {
      fail(req, res, status, code, status >= 500 ? '服务器内部错误' : (error?.message ?? '请求失败'), error?.details)
    } else if (!res.writableEnded) {
      res.end()
    }
  } finally {
    const ms = Date.now() - started
    if (!url.pathname.startsWith('/healthz')) {
      log.debug('request', {
        id,
        method: req.method,
        path: url.pathname,
        status: res.statusCode,
        ms,
        ip: clientIp(req),
      })
    }
  }
}

const createServer = () => {
  const options = {
    maxHeaderSize: config.limits.maxHeaderSize,
    requestTimeout: 0, // SSE / 长回答不能被默认超时掐断
    headersTimeout: 60_000,
    keepAliveTimeout: 65_000,
  }
  if (!secure) return http.createServer(options, handler)
  return https.createServer(
    {
      ...options,
      cert: readFileSync(config.tlsCert),
      key: readFileSync(config.tlsKey),
    },
    handler
  )
}

const server = createServer()

/** TLS 启用时，可另开一个 HTTP 端口做 301 跳转 */
let redirectServer = null
if (secure && config.httpsRedirectPort > 0) {
  redirectServer = http.createServer((req, res) => {
    const host = String(req.headers.host ?? 'localhost').split(':')[0]
    const port = Number(config.port) === 443 ? '' : `:${config.port}`
    res.writeHead(301, {
      Location: `https://${host}${port}${req.url || '/'}`,
      'Cache-Control': 'no-store',
    })
    res.end()
  })
  redirectServer.on('error', (error) => log.warn('https.redirect_failed', { message: error.message }))
  redirectServer.listen(config.httpsRedirectPort, config.host, () => {
    log.info('https.redirect', { from: config.httpsRedirectPort, to: config.port })
  })
}

server.on('clientError', (error, socket) => {
  log.warn('client.error', { message: error.message })
  if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
})

server.on('error', (error) => {
  log.error('server.error', { message: error.message, code: error.code })
})

/* ------------------------------------------------------------------ 维护 */

const maybeBackup = () => {
  const policy = store.getBackupPolicy()
  if (!policy.enabled) return null
  try {
    // 只看自动备份：手动备份不计入间隔，也不会被清理
    const latest = store.listBackups().find((item) => !item.manual)
    const age = latest ? Date.now() - latest.createdAt : Number.POSITIVE_INFINITY
    if (age < policy.intervalHours * 3600_000) return null
    const backup = store.backup()
    const pruned = store.pruneAutoBackups(policy.keep)
    // 附件原件一起镜像，否则换机恢复会丢图片
    let blobs = null
    try {
      blobs = store.backupBlobs()
    } catch (error) {
      log.warn('backup.blobs_failed', { message: error.message })
    }
    log.info('backup.auto', { name: backup.name, size: backup.size, pruned, blobs })
    return backup
  } catch (error) {
    log.warn('backup.failed', { message: error.message })
    return null
  }
}

/**
 * 清理导入遗留的临时包。
 *
 * 导入是「上传到 files/tmp → 解析 → finally 删除」，但进程被强杀时 finally 不执行，
 * 一个 200MB 的包就永久留在盘里（实测两次中断留下 450MB）。启动时扫一遍，
 * 超过 2 小时的 imp_*.zip 一律删除；正在导入的包 mtime 很新，不会被误删。
 */
const cleanupImportTmp = () => {
  try {
    const dir = path.join(config.files.dir, 'tmp')
    let names
    try {
      names = readdirSync(dir)
    } catch {
      return { removed: 0, bytes: 0 }
    }
    let removed = 0
    let bytes = 0
    const cutoff = Date.now() - 2 * 3600_000
    for (const name of names) {
      if (!/^imp_[A-Za-z0-9]+\.zip$/.test(name)) continue
      const full = path.join(dir, name)
      try {
        const stat = statSync(full)
        if (stat.mtimeMs > cutoff) continue
        unlinkSync(full)
        removed += 1
        bytes += stat.size
      } catch {
        /* 单个失败忽略 */
      }
    }
    if (removed) log.warn('import.tmp_cleaned', { removed, bytes })
    return { removed, bytes }
  } catch (error) {
    log.warn('import.tmp_cleanup_failed', { message: error.message })
    return { removed: 0, bytes: 0 }
  }
}

const maintenance = () => {
  try {
    ctx.limiter.ip.sweep()
    ctx.limiter.user.sweep()
    ctx.limiter.api.sweep()
    ctx.limiter.proxy.sweep()
    sweepDsh()
    // 保留期全部现读设置，WebUI 改完下一个周期（≤10 分钟）就生效
    const policy = retentionPolicy(store)
    store.pruneCalls(Date.now() - policy.callsDays * 86400_000)
    store.pruneChanges(Date.now() - policy.syncDays * 86400_000)
    const purged = store.pruneTrash(Date.now() - policy.trashDays * 86400_000)
    if (purged > 0) {
      log.info('trash.pruned', { count: purged, retentionDays: policy.trashDays })
      // 回收站清掉后，附件记录已删；顺手清没有引用的 blob，避免磁盘只增不减
      try { files.pruneOrphanBlobs() } catch (error) { log.warn('files.prune_failed', { message: error.message }) }
    }
    store.optimize()
    cleanupImportTmp()
    maybeBackup()
  } catch (error) {
    log.warn('maintenance.failed', { message: error.message })
  }
}

const maintenanceTimer = setInterval(maintenance, 10 * 60_000)
maintenanceTimer.unref()
// 启动即清一次：上次进程被强杀留下的临时导入包不会等到下一个 10 分钟
cleanupImportTmp()

const checkpointTimer = setInterval(() => {
  try {
    store.checkpoint()
  } catch (error) {
    log.warn('checkpoint.failed', { message: error.message })
  }
}, 30 * 60_000)
checkpointTimer.unref()

/** 自动更新：只在显式开启时执行；下载/预检期间服务仍在线，最后才短暂重启 */
const updateBusy = () => ['preparing', 'downloading', 'extracting', 'restarting', 'applying', 'verifying'].includes(String(updateState().status))
const autoUpdateTick = async () => {
  if (!config.update.enabled || !config.update.auto) return
  if (!inUpdateWindow()) {
    log.debug('update.auto_outside_window', { window: config.update.autoWindow })
    return
  }
  if (updateBusy()) return
  try {
    const info = await checkForUpdate({ force: false })
    if (!info.ok || !info.hasUpdate) return
    const result = await applyUpdate({ force: false, store })
    if (result?.started) log.info('update.auto_started', { target: updateState().target })
  } catch (error) {
    log.warn('update.auto_failed', { message: error?.message ?? String(error) })
  }
}

let updateTimer = null
let autoUpdateTimer = null
if (config.update.enabled && config.update.auto) {
  // 启动后留出 60 秒让服务完全就绪，再检查一次；之后按配置间隔检查
  setTimeout(() => { void autoUpdateTick() }, 60_000).unref()
  autoUpdateTimer = setInterval(() => { void autoUpdateTick() }, config.update.autoIntervalMs)
  autoUpdateTimer.unref()
} else if (config.update.enabled) {
  updateTimer = setInterval(() => {
    void announceUpdate({ quiet: true })
  }, 6 * 3600_000)
  updateTimer.unref()
}

// 官方聊天记录定时拉取：每 10 秒扫描一次，按账号自己的间隔触发
startDsWebScheduler({ store })

/* ------------------------------------------------------------------ 启动 */

/** 列出可用于访问的地址：监听 0.0.0.0 时浏览器不能直接访问 0.0.0.0，要给具体 IP */
const accessUrls = () => {
  const scheme = secure ? 'https' : 'http'
  const port = Number(config.port) === (secure ? 443 : 80) ? '' : `:${config.port}`
  if (config.host && config.host !== '0.0.0.0' && config.host !== '::') {
    return [`${scheme}://${config.host}${port}`]
  }
  const urls = [`${scheme}://127.0.0.1${port}`]
  for (const list of Object.values(networkInterfaces())) {
    for (const item of list ?? []) {
      if (item.family === 'IPv4' && !item.internal) urls.push(`${scheme}://${item.address}${port}`)
    }
  }
  return urls
}

const banner = (bootstrapInfo) => {
  const scheme = secure ? 'https' : 'http'
  const urls = accessUrls()
  log.info('relay.started', {
    version: config.version,
    listen: `${scheme}://${config.host}:${config.port}`,
    urls,
    data: config.dbFile,
    upstream: config.upstream,
    serverKey: Boolean(config.upstreamKey),
    trustProxy: config.trustProxy,
    publicOrigin: config.publicOrigin || '(auto)',
  })
  console.log('')
  console.log(`${config.name}已启用 ${config.version}`)
  console.log(`监听：${config.host}:${config.port}`)
  console.log('访问：')
  for (const url of urls) console.log(`  ${url}`)
  if (config.host === '0.0.0.0' || config.host === '::') {
    console.log('  提示：0.0.0.0 只表示「监听所有网卡」，不能直接当网址输入，请用上面的地址。')
  }
  console.log(`数据：${config.dbFile}`)
  console.log(`上游：${config.upstream}${config.upstreamKey ? '（使用服务端 API Key）' : '（默认透传客户端 Key）'}`)
  console.log(`DSH 回调：${config.dshRedirectUri || `${config.publicOrigin || `http://127.0.0.1:${config.port}`}/oauth/callback`}`)
  console.log(`备份：${config.backup.dir}（每 ${config.backup.intervalHours} 小时自动备份，保留 ${config.backup.keep} 份）`)
  if (!secure) {
    console.log('提示：当前是 HTTP。公网部署请用 Nginx/Caddy 终止 TLS，或设置 RELAY_TLS_CERT / RELAY_TLS_KEY。')
  }
  if (bootstrapInfo) {
    console.log('')
    console.log('首次启动，已创建管理员：')
    console.log(`  用户名：${bootstrapInfo.username}`)
    console.log(`  密码：${bootstrapInfo.password}`)
    console.log('请登录 WebUI 后立即修改密码（密码只显示这一次）。')
  }
  console.log('')
}

const start = async () => {
  const info = await bootstrap()
  server.listen(config.port, config.host, () => {
    banner(info)
    // 上次更新若在重启窗口中被中断，启动后先对账 pending/state
    setTimeout(() => { try { recoverPendingUpdate() } catch (error) { log.warn('update.recover_failed', { message: error?.message ?? String(error) }) } }, 1200).unref()
    // 隧道出口指向这个端口时，会自动补 X-Forwarded-Proto: https
    bridgeServer = startHttpsBridge({
      port: config.httpsBridgePort,
      targetPort: config.port,
      targetHost: '127.0.0.1',
    })
    if (bridgeServer) {
      console.log(`HTTPS 桥已监听 127.0.0.1:${config.httpsBridgePort}（把隧道出口指向这里）`)
    }
    // 首次启动或距上次备份超过间隔时，后台补一份，不阻塞启动
    setTimeout(() => {
      maybeBackup()
    }, 3000).unref()
    createDshBalanceTimer(store)
    createUpstreamBalanceTimer(store)
    // 启动后后台自愈一遍历史数据（缺消息 id / 时间被误改），幂等，不阻塞启动
    setTimeout(() => {
      for (const user of store.listUsers()) {
        try {
          const repaired = repairSessions(store, user.id)
          if (repaired.changed || repaired.fixedIds || repaired.restoredAt) {
            log.info('sessions.auto_repair', { user: user.id, ...repaired })
          }
        } catch (error) {
          log.warn('sessions.auto_repair_failed', { user: user.id, message: error?.message ?? String(error) })
        }
      }
    }, 12_000).unref()
    // 检查更新：只读 GitHub 元数据，1.5 秒后跑，避免和启动日志抢屏（自动模式由 autoUpdateTick 负责）
    if (config.update.enabled && !config.update.auto) {
      setTimeout(() => {
        void announceUpdate()
      }, 1500).unref()
    }
  })
}

/* ------------------------------------------------------------------ 退出 */

/** 内置 HTTPS 桥（RELAY_HTTPS_BRIDGE_PORT>0 时才创建） */
let bridgeServer = null
let closing = false
const shutdown = (signal) => {
  if (closing) return
  closing = true
  log.info('shutdown', { signal })
  clearInterval(maintenanceTimer)
  clearInterval(checkpointTimer)
  if (updateTimer) clearInterval(updateTimer)
  if (autoUpdateTimer) clearInterval(autoUpdateTimer)
  if (redirectServer) {
    try {
      redirectServer.close()
    } catch {
      /* ignore */
    }
  }
  if (bridgeServer) {
    try {
      bridgeServer.close()
    } catch {
      /* ignore */
    }
  }
  server.close(() => {
    try {
      store.close()
    } catch {
      /* ignore */
    }
    process.exit(0)
  })
  // 还有长连接（SSE）时最多等 8 秒
  setTimeout(() => {
    try {
      store.close()
    } catch {
      /* ignore */
    }
    process.exit(0)
  }, 8000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('uncaughtException', (error) => {
  log.error('uncaught', { message: error.message, stack: error.stack?.split('\n').slice(0, 6) })
  shutdown('uncaughtException')
})
process.on('unhandledRejection', (reason) => {
  log.error('unhandled_rejection', { message: reason instanceof Error ? reason.message : String(reason) })
})

start().catch((error) => {
  log.error('start.failed', { message: error.message, stack: error.stack })
  process.exit(1)
})
