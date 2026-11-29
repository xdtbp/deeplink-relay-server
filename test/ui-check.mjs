/** 用无头浏览器的 CDP 验证 WebUI 能登录、切页、无脚本异常，并截图 */
import { writeFileSync } from 'node:fs'

const PORT = Number(process.env.CDP_PORT || 9223)
const BASE = process.env.BASE || 'http://127.0.0.1:18443'
const USER = process.env.RELAY_USER || 'admin'
const PASS = process.env.RELAY_PASSWORD || 'smoke-test-123'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json())
const page = targets.find((t) => t.type === 'page' && t.url.startsWith(BASE))
if (!page) throw new Error('找不到 WebUI 页面，已打开：' + targets.map((t) => t.url).join(', '))

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.onopen = resolve
  ws.onerror = reject
})

let seq = 0
const pending = new Map()
const errors = []
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) reject(new Error(msg.error.message))
    else resolve(msg.result)
    return
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push('exception: ' + (msg.params.exceptionDetails?.text ?? 'unknown'))
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push('console: ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    const text = msg.params.entry.text
    // 未登录时 /web/state 与用量轮询返回 401 是预期行为，不算脚本错误
    if (!/status of 401|Unauthorized/.test(text)) errors.push('log: ' + text)
  }
}

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
  return result.result.value
}

const waitFor = async (expression, timeout = 8000) => {
  const started = Date.now()
  while (Date.now() - started < timeout) {
    if (await evaluate(expression)) return true
    await sleep(200)
  }
  throw new Error('等待超时：' + expression)
}

const shot = async (file) => {
  const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
  writeFileSync(file, Buffer.from(result.data, 'base64'))
}

await send('Page.enable')
await send('Runtime.enable')
await send('Log.enable')
await send('Network.enable')
await send('Network.clearBrowserCookies')
await send('Page.reload', { ignoreCache: true })

await waitFor("!document.getElementById('loginView').classList.contains('hidden')")
await shot('test/ui-login.png')
console.log('PASS  登录页渲染')

await evaluate(`
  document.getElementById('lu').value = ${JSON.stringify(USER)};
  document.getElementById('lp').value = ${JSON.stringify(PASS)};
  document.getElementById('loginBtn').click();
  true
`)
await waitFor("!document.getElementById('dash').classList.contains('hidden')", 10000)
console.log('PASS  登录并进入面板')

const summary = await evaluate(`({
  who: document.getElementById('whoText').textContent,
  sessions: document.getElementById('sSessions').textContent,
  bytes: document.getElementById('sBytes').textContent,
  tabs: [...document.querySelectorAll('#tabs button')].map(b => b.textContent),
  bg: getComputedStyle(document.body).backgroundColor,
  text: getComputedStyle(document.body).color
})`)
console.log('  用户:', summary.who)
console.log('  会话:', summary.sessions, '数据量:', summary.bytes)
console.log('  标签:', summary.tabs.join(' / '))
console.log('  主题:', summary.bg, summary.text)

const views = ['upstream', 'dsh', 'access', 'backup', 'settings']
for (const tab of views) {
  await evaluate(`document.querySelector('#tabs button[data-tab="${tab}"]').click(); true`)
  await sleep(400)
  const visible = await evaluate(`!document.querySelector('[data-view="${tab}"]').classList.contains('hidden')`)
  if (!visible) throw new Error(`标签 ${tab} 未切换`)
  console.log('PASS  标签切换', tab)
}

// 已吊销令牌应显示「删除」与「清理已吊销」
await evaluate(`document.querySelector('#tabs button[data-tab="access"]').click(); true`)
await sleep(500)
const tokens = await evaluate(`({
  del: [...document.querySelectorAll('#tokenList button')].filter(b => b.textContent === '删除').length,
  purge: !document.getElementById('tokenPurge').classList.contains('hidden')
})`)
if (tokens.del < 1) throw new Error('已吊销令牌没有删除按钮')
if (!tokens.purge) throw new Error('清理已吊销按钮未显示')
console.log('PASS  已吊销令牌可删除', `删除按钮 ${tokens.del} 个`)
await shot('test/ui-access.png')

// 设置页应有 HTTPS 状态与启用指引
await evaluate(`document.querySelector('#tabs button[data-tab="settings"]').click(); true`)
await sleep(400)
const httpsText = await evaluate(`document.getElementById('httpsStatus').textContent`)
if (!httpsText) throw new Error('HTTPS 状态为空')
console.log('PASS  HTTPS 状态', httpsText.slice(0, 40))
await shot('test/ui-settings.png')

// 备份页应有实际数据，而不是空壳
await evaluate(`document.querySelector('#tabs button[data-tab="backup"]').click(); true`)
await sleep(1200)
const backupInfo = await evaluate(`({
  count: document.getElementById('bkCount').textContent,
  dir: document.getElementById('bkDir').textContent,
  rows: document.querySelectorAll('#backupList .item').length,
  ops: document.querySelectorAll('#opsList .item').length
})`)
if (backupInfo.rows < 1) throw new Error('备份列表没有数据')
if (backupInfo.ops < 4) throw new Error('维护项未渲染')
console.log('PASS  备份页数据', `备份 ${backupInfo.count} 份 / 列表 ${backupInfo.rows} 行 / 维护 ${backupInfo.ops} 项`)
await shot('test/ui-backup.png')

await evaluate(`document.querySelector('#tabs button[data-tab="overview"]').click(); true`)
await sleep(1200)
await shot('test/ui-dashboard.png')
console.log('PASS  面板截图 test/ui-dashboard.png')

if (errors.length) {
  console.log('\n发现脚本错误：')
  for (const item of errors) console.log('  -', item)
  process.exit(1)
}
console.log('\n无脚本异常')
ws.close()
