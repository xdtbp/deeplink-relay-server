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
const errs = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails
    if (!String(d.url || '').includes('chrome-extension')) errs.push(String(d.exception?.description || d.text).slice(0, 200))
  }
})
const send = (method, params = {}) => new Promise((r) => {
  const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params }))
})
const ev = async (exp) => {
  const r = await send('Runtime.evaluate', { expression: exp, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) return 'ERR:' + String(r.result.exceptionDetails.exception?.description).slice(0, 180)
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
}
await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE + '/?v=' + Date.now() })
await sleep(1300)
await send('Network.setCookie', { name: 'dshr', value: token, domain: '127.0.0.1', path: '/', httpOnly: true })
await send('Page.reload', { ignoreCache: true })
await sleep(2400)

console.log('KaTeX 加载:', await ev('typeof window.katex'))
console.log('渲染测试:')
const md = await ev(`(() => {
  var box = document.createElement('div')
  box.className = 'text'
  var src = '# 标题\\n\\n数学公式 **行内** $E=mc^2$ 以及块级：\\n\\n$$\\\\int_0^1 x^2 dx = \\\\frac{1}{3}$$\\n\\n- 列表一\\n- 列表二\\n\\n| 列 | 值 |\\n| --- | --- |\\n| a | 1 |\\n\\n> 引用文本\\n\\n[链接](https://example.com) 和 https://foo.bar/path'
  renderMarkdown(box, src)
  document.body.appendChild(box)
  return {
    katexNodes: box.querySelectorAll('.katex').length,
    tables: box.querySelectorAll('table').length,
    lists: box.querySelectorAll('ul li').length,
    links: box.querySelectorAll('a.md-link').length,
    heads: box.querySelectorAll('.md-h').length,
    quotes: box.querySelectorAll('.md-quote').length,
    text: box.textContent.slice(0, 60),
  }
})()`)
console.log(' ', JSON.stringify(md))

await ev(`document.querySelector('[data-tab=sync]').click()`)
await sleep(1200)
await shot('v3-sync-storage')
const donut = await ev(`(() => {
  var segs = document.querySelectorAll('#storageDonut circle.seg')
  return { segs: segs.length, total: (document.getElementById('donutTotal')||{}).textContent,
           legends: document.querySelectorAll('#storageLegend .lg').length }
})()`)
console.log('饼图:', JSON.stringify(donut))

for (const tab of ['backup', 'maint', 'audit']) {
  await ev(`document.querySelector('[data-stab=${tab}]').click()`)
  await sleep(tab === 'backup' ? 1300 : 700)
  await shot('v3-sync-' + tab)
}
console.log('JS 异常:', errs.length ? errs.slice(0, 3) : '无')
ws.close()
