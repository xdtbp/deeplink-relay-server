/**
 * 验证联网搜索结果在会话详情里渲染成可点击外链。
 * 前置：已通过 HTTP 导入 test zip 到 BASE（含 TOOL_SEARCH results）。
 * 用法：BASE=http://127.0.0.1:18500 CDP_PORT=9233 node test/ui-link-test.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18500'
const PORT = process.env.CDP_PORT || '9233'
const PASSWORD = process.env.RELAY_PASSWORD || 'cors-test'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// 先用 HTTP 导入小包，确保有一条带搜索结果的会话
const cookie = await fetch(`${BASE}/web/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: BASE },
  body: JSON.stringify({ username: 'admin', password: PASSWORD }),
}).then((r) => r.headers.get('set-cookie'))
if (!cookie) throw new Error('登录失败')

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
const errors = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text)
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text)
  return r.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Network.clearBrowserCookies')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(800)
await evaluate(`(async () => {
  await fetch('/web/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: location.origin },
    body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(PASSWORD)} }),
  })
})()`)
await send('Page.reload', { ignoreCache: true })
await sleep(1500)
await evaluate(`document.querySelector('[data-tab="chats"]').click()`)
await sleep(700)
await evaluate(`(() => {
  const items = [...document.querySelectorAll('#chatItems .chat-item')]
  const hit = items.find(n => n.textContent.includes('报销')) || items[0]
  if (hit) hit.click()
})()`)
await sleep(800)
await evaluate(`(() => { const d = document.querySelector('.msg .tool-search'); if (d) d.open = true })()`)
await sleep(400)

const result = await evaluate(`(() => ({
  searchBlocks: document.querySelectorAll('.msg .tool-search').length,
  links: [...document.querySelectorAll('.msg .tool-search-list a')].map(a => ({
    href: a.href,
    text: a.textContent,
    target: a.target,
    rel: a.rel,
  })),
  snippets: document.querySelectorAll('.msg .tool-search-list .snip').length,
}))()`)

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass += 1; console.log(`  ✓ ${label}`) }
  else { fail += 1; console.log(`  ✗ ${label} ${extra}`) }
}
console.log('  result:', JSON.stringify(result))
check(result.searchBlocks > 0, '搜索块渲染')
check(result.links.length > 0, '搜索结果链接存在', String(result.links.length))
check(result.links.some((a) => a.href.indexOf('example.com') >= 0), '链接指向真实 URL')
check(result.links.every((a) => a.target === '_blank' && a.rel.indexOf('noopener') >= 0), '链接带安全属性')
check(result.snippets > 0, '摘要渲染')
check(errors.length === 0, '无脚本异常', JSON.stringify(errors))

const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
writeFileSync('test/ui-search-link.png', Buffer.from(shot.result.data, 'base64'))
console.log('  saved ui-search-link.png')
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
ws.close()
process.exit(fail ? 1 : 0)
