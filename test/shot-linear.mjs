import { writeFileSync, readFileSync } from 'node:fs'
// 用 Emulation.setEmulatedMedia 强制 light / dark，分别截图对比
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
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
}
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE + '/?v=' + Date.now() })
await sleep(1200)
await send('Network.setCookie', { name: 'dshr', value: token, domain: '127.0.0.1', path: '/', httpOnly: true })

for (const theme of ['dark', 'light']) {
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
  await send('Page.reload', { ignoreCache: true })
  await sleep(2000)
  await shot('linear-' + theme + '-dash')
  await ev(`document.querySelector('[data-tab=chats]').click()`)
  await sleep(2000)
  await shot('linear-' + theme + '-chats')
  await ev(`document.querySelector('[data-tab=settings]').click()`)
  await sleep(800)
  await shot('linear-' + theme + '-settings')
  await ev(`document.querySelector('[data-tab=sync]').click()`)
  await sleep(700)
  await shot('linear-' + theme + '-sync')
}
console.log('JS 异常:', errs.length ? errs.slice(0, 2) : '无')
ws.close()
