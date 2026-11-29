import { writeFileSync, readFileSync } from 'node:fs'
const PORT = '9260'
const BASE = 'http://127.0.0.1:8443'
const token = readFileSync('C:/Users/a4830/AppData/Local/Temp/laytoken.txt', 'utf8').trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
const errs = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails
    if (!String(d.url || '').includes('chrome-extension')) errs.push(d.exception?.description || d.text)
  }
})
const send = (method, params = {}) => new Promise((r) => {
  const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params }))
})
const ev = async (exp) => {
  const r = await send('Runtime.evaluate', { expression: exp, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) return 'ERR:' + String(r.result.exceptionDetails.exception?.description).slice(0, 200)
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
}
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Network.clearBrowserCookies')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE + '/?v=' + Date.now() })
await sleep(1200)
await shot('lay-login')
await send('Network.setCookie', { name: 'dshr', value: token, domain: '127.0.0.1', path: '/', httpOnly: true })
await send('Page.reload', { ignoreCache: true })
await sleep(2200)
for (const tab of ['dashboard', 'chats', 'sync', 'settings', 'devices']) {
  await ev(`document.querySelector('[data-tab=${tab}]').click()`)
  await sleep(tab === 'chats' ? 2000 : 800)
  await shot('lay-' + tab)
  const info = await ev(`(() => {
    const sec = document.querySelector('[data-view="${tab}"]')
    const pg = sec.querySelector('.page')
    const r = pg.getBoundingClientRect()
    return { x: Math.round(r.x), w: Math.round(r.width), scrollH: pg.scrollHeight, clientH: pg.clientHeight, canScroll: pg.scrollHeight > pg.clientHeight }
  })()`)
  console.log(tab, JSON.stringify(info))
}
console.log('JS 异常:', errs.length ? errs.slice(0, 2) : '无')
ws.close()
