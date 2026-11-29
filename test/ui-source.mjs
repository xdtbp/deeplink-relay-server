/** 输出浏览器实际收到的内联脚本在第 N 行附近的内容 */
const BASE = process.env.BASE || 'http://127.0.0.1:18470'
const PORT = process.env.CDP_PORT || '9230'
const LINE = Number(process.env.LINE || 1418)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
const scripts = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
  } else if (m.method === 'Debugger.scriptParsed') {
    scripts.push(m.params)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
await send('Debugger.enable')
await send('Page.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Page.navigate', { url: BASE })
await sleep(1500)

const inline = scripts.filter((s) => s.url === BASE || s.url === BASE + '/')
console.log('inline scripts:', inline.map((s) => ({ url: s.url, startLine: s.startLine, endLine: s.endLine })))
for (const s of inline) {
  const r = await send('Debugger.getScriptSource', { scriptId: s.scriptId })
  const src = r.result?.scriptSource ?? ''
  const lines = src.split('\n')
  console.log('--- source lines:', lines.length, '---')
  for (let i = Math.max(0, LINE - 6); i < Math.min(lines.length, LINE + 1); i++) {
    console.log(String(i + 1).padStart(5), JSON.stringify(lines[i]))
  }
}
ws.close()
