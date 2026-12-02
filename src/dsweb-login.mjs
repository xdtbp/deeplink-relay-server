/**
 * DeepSeek 网页版「登录弹窗」：拉起本机浏览器（Chrome / Edge），
 * 用户正常登录，服务端通过 Chrome DevTools Protocol 读取 localStorage.userToken。
 *
 * 为什么不用 iframe / window.open + postMessage：
 *   chat.deepseek.com 与中继不同源，浏览器禁止读取对方的 localStorage；
 *   唯一合规又不需要用户装扩展的办法，就是在本机开一个受控的浏览器实例。
 *
 * 安全：
 *   - 调试端口只绑 127.0.0.1，随机端口，用完即关；
 *   - 独立的临时用户目录，登录完成 / 取消 / 超时后删除；
 *   - 令牌只经本地 CDP 读取一次，加密落库，不回传前端。
 */
import { spawn } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { SecretBox } from './crypto.mjs'
import { config } from './config.mjs'
import { listRemoteSessions } from './dsweb.mjs'
import { log } from './http.mjs'

const LOGINS = new Map()
const cleanup = setInterval(() => {
  const cutoff = Date.now() - 15 * 60_000
  for (const [id, job] of LOGINS) {
    if (job.finishedAt && job.finishedAt < cutoff) LOGINS.delete(id)
  }
}, 5 * 60_000)
cleanup.unref()

const CANDIDATES = () => {
  const list = []
  if (process.env.RELAY_LOGIN_BROWSER) list.push(process.env.RELAY_LOGIN_BROWSER)
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
    for (const root of roots.filter(Boolean)) {
      list.push(path.join(root, 'Google/Chrome/Application/chrome.exe'))
      list.push(path.join(root, 'Microsoft/Edge/Application/msedge.exe'))
    }
    list.push('C:/Program Files/Google/Chrome/Application/chrome.exe')
    list.push('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
  } else if (process.platform === 'darwin') {
    list.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    list.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
  } else {
    list.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge')
  }
  return [...new Set(list)]
}

export const findBrowser = () => CANDIDATES().find((file) => {
  try {
    return existsSync(file)
  } catch {
    return false
  }
})

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

const httpJson = async (port, route, timeoutMs = 1500) => {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(timeoutMs) })
  if (!res.ok) throw new Error(`CDP HTTP ${res.status}`)
  return res.json()
}

const waitForCdp = async (port, deadline) => {
  while (Date.now() < deadline) {
    try {
      const version = await httpJson(port, '/json/version')
      if (version?.webSocketDebuggerUrl) return true
    } catch {
      /* 浏览器还没起来 */
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  return false
}

/** 在页面里执行一段 JS，返回 JSON 值；失败返回 undefined */
const evaluate = async (wsUrl, expression) => {
  const ws = new WebSocket(wsUrl)
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 连接超时')), 3000)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP 连接失败')) }, { once: true })
    })
    const id = 1
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP 执行超时')), 3000)
      ws.addEventListener('message', (event) => {
        let msg
        try { msg = JSON.parse(String(event.data)) } catch { return }
        if (msg.id !== id) return
        clearTimeout(timer)
        resolve(msg)
      })
      ws.send(JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: false },
      }))
    })
    return result?.result?.result?.value
  } finally {
    try { ws.close() } catch { /* 已关闭 */ }
  }
}

const readTokenFromTarget = async (target) => {
  const raw = await evaluate(target.webSocketDebuggerUrl, "localStorage.getItem('userToken')")
  if (typeof raw !== 'string' || !raw) return ''
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed?.value === 'string') return parsed.value
  } catch {
    /* 不是 JSON 就按原始串 */
  }
  return raw
}

const stopBrowser = (pid) => {
  if (!pid) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    } else {
      process.kill(pid, 'SIGTERM')
    }
  } catch {
    /* 已经退出 */
  }
}

const finish = (job, patch) => {
  Object.assign(job, patch, { finishedAt: Date.now() })
  LOGINS.set(job.id, job)
  stopBrowser(job.browser?.pid)
  // 浏览器退出后文件可能还被占用，延迟清理
  const dir = job.profileDir
  setTimeout(() => {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 下次启动维护会清 */ }
  }, 1500).unref()
}

const waitForLogin = async (job, deadline) => {
  let host = 'chat.deepseek.com'
  try { host = new URL(config.dsweb.base).host } catch { /* 保底官方域名 */ }
  while (Date.now() < deadline && !job.cancelled) {
    try {
      const targets = await httpJson(job.port, '/json/list', 1500)
      const pages = (Array.isArray(targets) ? targets : []).filter(
        (t) => t.type === 'page' && typeof t.url === 'string' && t.url.includes(host)
      )
      for (const page of pages) {
        const token = await readTokenFromTarget(page)
        if (!token) continue
        // 先验证令牌再落库，避免把半登录状态的临时值存下来
        await listRemoteSessions(token)
        const sealed = SecretBox.seal(token, `dsweb:${job.userId}`)
        let accountId = ''
        // 同一个 token 重复登录：更新已有账号，不新增
        for (const brief of job.store.listDsWebAccounts(job.userId)) {
          const row = job.store.getDsWebAccount(job.userId, brief.id)
          if (!row) continue
          try {
            if (SecretBox.open(row.token_enc, `dsweb:${job.userId}`) === token) {
              accountId = row.id
              job.store.setDsWebAccountToken(job.userId, row.id, sealed, row.account)
              if (job.label && !row.label) job.store.updateDsWebAccount(job.userId, row.id, { label: job.label })
              break
            }
          } catch {
            /* 解密失败跳过 */
          }
        }
        if (!accountId) {
          accountId = job.store.createDsWebAccount(job.userId, {
            tokenEnc: sealed,
            label: job.label,
            isDefault: true,
          })
        }
        job.store.audit(job.userId, 'dsweb.login', accountId, '浏览器登录', '')
        finish(job, { status: 'done', accountId })
        log.info('dsweb.login_done', { user: job.userId, account: accountId })
        return
      }
    } catch {
      /* 浏览器可能正在跳转，下一轮再试 */
    }
    await new Promise((resolve) => setTimeout(resolve, 1200))
  }
  if (job.cancelled) finish(job, { status: 'cancelled' })
  else finish(job, { status: 'error', error: '登录超时（5 分钟），请重试' })
}

export const startBrowserLogin = async ({ store, userId, dataDir, label = '' }) => {
  // 同一用户重复点击不再开第二个窗口
  for (const job of LOGINS.values()) {
    if (job.userId === userId && job.status === 'waiting' && !job.finishedAt) return job.id
  }
  const browser = findBrowser()
  if (!browser) {
    throw Object.assign(new Error('没有找到 Chrome / Edge，请改用手动粘贴 userToken'), {
      status: 400,
      code: 'browser_not_found',
    })
  }
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    throw Object.assign(new Error('服务器没有图形界面，请改用手动粘贴 userToken'), {
      status: 400,
      code: 'no_display',
    })
  }
  const port = await freePort()
  const id = randomUUID().replace(/-/g, '').slice(0, 12)
  const profileDir = path.join(dataDir, 'dsweb-login', id)
  const job = {
    id,
    userId,
    label,
    store,
    port,
    profileDir,
    browser: null,
    cancelled: false,
    status: 'waiting',
    startedAt: Date.now(),
    finishedAt: 0,
  }
  job.browser = spawn(browser, [
    `--remote-debugging-port=${port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--new-window',
    config.dsweb.base + '/sign_in',
  ], { stdio: 'ignore', windowsHide: false })
  job.browser.on('exit', () => {
    if (!job.finishedAt && job.status === 'waiting') {
      finish(job, { status: 'error', error: '登录窗口已关闭' })
    }
  })
  LOGINS.set(id, job)

  const deadline = Date.now() + 5 * 60_000
  const ready = await waitForCdp(port, Math.min(deadline, Date.now() + 20_000))
  if (!ready) {
    finish(job, { status: 'error', error: '浏览器启动失败或调试端口不可用' })
    throw Object.assign(new Error('浏览器启动失败，请改用手动粘贴 userToken'), { status: 500, code: 'browser_failed' })
  }
  void waitForLogin(job, deadline)
  return id
}

export const loginStatus = (id, userId) => {
  const job = LOGINS.get(id)
  if (!job || job.userId !== userId) return null
  return {
    id: job.id,
    status: job.status,
    error: job.error ?? '',
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    accountId: job.accountId ?? '',
  }
}

export const cancelBrowserLogin = (id, userId) => {
  const job = LOGINS.get(id)
  if (!job || job.userId !== userId) return false
  if (job.status === 'waiting') {
    job.cancelled = true
    finish(job, { status: 'cancelled' })
  }
  return true
}
