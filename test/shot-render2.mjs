import { writeFileSync, readFileSync } from 'node:fs'
const PORT = '9263'
const token = readFileSync('C:/Users/a4830/AppData/Local/Temp/v3token.txt', 'utf8').trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
log('attaching to', page.url.slice(0, 60))
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); setTimeout(() => j(new Error('ws open timeout')), 8000) })
let seq = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
const send = (method, params = {}, ms = 12000) => new Promise((res, rej) => {
  const i = ++seq
  pending.set(i, res)
  ws.send(JSON.stringify({ id: i, method, params }))
  setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error(method + ' timeout')) } }, ms)
})
const ev = async (exp, ms) => {
  const r = await send('Runtime.evaluate', { expression: exp, returnByValue: true, awaitPromise: true }, ms)
  if (r.result?.exceptionDetails) return 'EXC:' + String(r.result.exceptionDetails.exception?.description).slice(0, 150)
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, 20000)
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
  log('shot', name)
}

try {
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false })
  log('当前页面:', String(await ev('location.href')).slice(0, 60))
  log('已登录:', await ev('!document.getElementById("app").classList.contains("hidden")'))

  await ev(`document.querySelector('[data-tab=chats]').click()`, 8000)
  log('切到会话页')
  await sleep(2500)

  log('搜索框:', await ev(`(() => { var i=document.getElementById('chatSearch'); i.value='渲染验证'; i.dispatchEvent(new Event('input')); return 'set' })()`, 8000))
  await sleep(1200)
  log('列表条数:', await ev(`document.querySelectorAll('.chat-item').length`, 8000))

  log('点击首条:', await ev(`(() => { var it=document.querySelector('.chat-item'); if(!it) return 'none'; it.click(); return 'ok' })()`, 8000))
  await sleep(2500)
  await shot('v3-chat-render')

  const stats = await ev(`(() => {
    var d = document.getElementById('chatDetail')
    if (!d) return 'no detail'
    return { katex: d.querySelectorAll('.katex').length, tables: d.querySelectorAll('table').length,
      lists: d.querySelectorAll('.md-list li').length, links: d.querySelectorAll('a.md-link').length,
      heads: d.querySelectorAll('.md-h').length, quotes: d.querySelectorAll('.md-quote').length,
      bubbles: d.querySelectorAll('.msg.assistant .text').length,
      searchRows: d.querySelectorAll('.tool-search-list .sr').length, think: d.querySelectorAll('.think').length }
  })()`, 10000)
  log('渲染元素:', JSON.stringify(stats))

  await ev(`(() => { document.querySelectorAll('#chatDetail details').forEach(x => x.open = true); return 1 })()`, 8000)
  await sleep(800)
  await shot('v3-chat-expanded')
} catch (error) {
  log('ERROR:', error.message)
} finally {
  ws.close()
}
