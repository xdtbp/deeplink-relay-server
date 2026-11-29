/** 抓取页面脚本语法错误的完整位置 */
const BASE = process.env.BASE || 'http://127.0.0.1:18470'
const PORT = process.env.CDP_PORT || '9230'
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
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  } else if (m.method === 'Runtime.exceptionThrown') {
    events.push(m.params.exceptionDetails)
  } else if (m.method === 'Log.entryAdded') {
    events.push({ __log: m.params.entry })
  }
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
await send('Runtime.enable')
await send('Log.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Page.enable')
await send('Page.navigate', { url: BASE })
await sleep(1400)
for (const e of events) {
  if (e.__log) {
    const l = e.__log
    if (l.level === 'error') console.log('LOG', l.source, l.text, l.url || '', l.lineNumber, l.columnNumber)
    continue
  }
  console.log('EXC', e.text)
  console.log('  url', e.url, 'line', e.lineNumber, 'col', e.columnNumber)
  if (e.stackTrace?.callFrames?.length) {
    for (const f of e.stackTrace.callFrames.slice(0, 3)) console.log('   at', f.url, f.lineNumber, f.columnNumber)
  }
  if (e.exception?.description) console.log('  desc', e.exception.description.split('\n').slice(0, 3).join(' | '))
}
ws.close()
