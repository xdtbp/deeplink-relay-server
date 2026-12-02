import { writeFileSync, readFileSync } from 'node:fs'
const PORT = '9263'
const BASE = 'http://127.0.0.1:8443'
const token = readFileSync('C:/Users/a4830/AppData/Local/Temp/v3token.txt', 'utf8').trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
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
await send('Page.enable'); await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false })

await ev(`document.querySelector('[data-tab=chats]').click()`)
await sleep(1800)
// 搜索并打开测试会话
await ev(`(() => { var i = document.getElementById('chatSearch'); i.value = '渲染验证'; i.dispatchEvent(new Event('input')); return i.value })()`)
await sleep(900)
const opened = await ev(`(() => {
  var item = document.querySelector('.chat-item')
  if (!item) return 'no item'
  item.click(); return 'clicked'
})()`)
console.log('打开会话:', opened)
await sleep(1800)
await shot('v3-chat-render')

const stats = await ev(`(() => {
  var d = document.getElementById('chatDetail')
  return {
    katex: d.querySelectorAll('.katex').length,
    tables: d.querySelectorAll('table').length,
    lists: d.querySelectorAll('.md-list li').length,
    links: d.querySelectorAll('a.md-link').length,
    heads: d.querySelectorAll('.md-h').length,
    quotes: d.querySelectorAll('.md-quote').length,
    bubbles: d.querySelectorAll('.msg.assistant .text').length,
    searchRows: d.querySelectorAll('.tool-search-list .sr').length,
    think: d.querySelectorAll('.think').length,
  }
})()`)
console.log('渲染元素:', JSON.stringify(stats))

// 展开思考过程与搜索结果
await ev(`(() => { document.querySelectorAll('#chatDetail details').forEach(d => d.open = true); return 1 })()`)
await sleep(700)
await shot('v3-chat-expanded')
ws.close()
