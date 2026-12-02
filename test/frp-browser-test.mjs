/** 用 CDP 实际加载公网地址，抓控制台错误和网络失败 */
import { writeFileSync } from 'node:fs'
const PORT = '9261'
const URL_TO_TEST = 'https://relay.example.com/healthz'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
const events = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Network.loadingFailed') events.push({ type: 'loadingFailed', ...m.params })
  if (m.method === 'Network.responseReceived') {
    const r = m.params.response
    events.push({ type: 'response', status: r.status, url: r.url, mime: r.mimeType })
  }
  if (m.method === 'Runtime.exceptionThrown') events.push({ type: 'exception', text: m.params.exceptionDetails.text })
  if (m.method === 'Log.entryAdded') events.push({ type: 'log', level: m.params.entry.level, text: m.params.entry.text })
})
const send = (method, params = {}) => new Promise((r) => {
  const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params }))
})

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
await send('Log.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
})
await send('Page.navigate', { url: URL_TO_TEST })
await sleep(4000)

const body = await send('Runtime.evaluate', {
  expression: 'document.body.innerText', returnByValue: true,
})
console.log('页面内容:', body.result?.result?.value?.slice(0, 300))
console.log('\n事件:')
for (const e of events) {
  if (e.type === 'response') console.log(`  [${e.status}] ${e.url.slice(0, 80)} ${e.mime}`)
  else if (e.type === 'loadingFailed') console.log(`  [FAIL] ${e.errorText} ${e.type}`)
  else if (e.type === 'exception') console.log(`  [EXC] ${e.text}`)
  else if (e.type === 'log' && e.level === 'error') console.log(`  [LOG] ${e.text.slice(0, 120)}`)
}
await send('Page.captureScreenshot', { format: 'png' }).then((r) => {
  writeFileSync('test/frp-mobile.png', Buffer.from(r.result.data, 'base64'))
})
ws.close()
