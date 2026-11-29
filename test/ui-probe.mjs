/**
 * WebUI 诊断探针：登录后检查滚动、品牌、搜索框、空状态重复等已知问题。
 * 用法：BASE=http://127.0.0.1:18470 RELAY_PASSWORD=w1-test node test/ui-probe.mjs
 */
const BASE = process.env.BASE || 'http://127.0.0.1:18470'
const PORT = process.env.CDP_PORT || '9230'
const PASSWORD = process.env.RELAY_PASSWORD || 'w1-test'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可用的页面目标')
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
  if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text)
  }
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) return { __error: r.result.exceptionDetails.text }
  return r.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Network.clearBrowserCookies')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(900)

const result = {}
result.loginStatus = await evaluate(`(async () => {
  const r = await fetch('/web/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: location.origin },
    body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(PASSWORD)} }),
  })
  return r.status
})()`)

await send('Page.navigate', { url: BASE })
await sleep(1300)

result.brandMain = await evaluate(`(document.querySelector('.logo .brand b') || {}).textContent`)
result.brandSub = await evaluate(`document.getElementById('brandName') && document.getElementById('brandName').textContent`)
result.search = await evaluate(`(() => {
  const el = document.querySelector('.search')
  if (!el) return 'missing'
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  return { w: Math.round(r.width), h: Math.round(r.height), display: cs.display, flex: cs.flex }
})()`)

// 滚动：切到设置页再测（内容较长），检查可见 section 内的 .page
await evaluate(`(() => { const b = document.querySelector('[data-tab="settings"]'); if (b) b.click() })()`)
await sleep(600)
result.scroll = await evaluate(`(() => {
  const s = document.querySelector('.main > section:not(.hidden)')
  const p = s && s.querySelector('.page')
  if (!p) return { error: 'no visible page', section: !!s }
  const before = p.scrollTop
  p.scrollTop = 99999
  const after = p.scrollTop
  p.scrollTop = before
  return {
    scrollHeight: p.scrollHeight,
    clientHeight: p.clientHeight,
    scrolled: after > 0,
    overflow: getComputedStyle(p).overflowY,
    sectionFlex: getComputedStyle(s).flex,
  }
})()`)

// 空状态重复：仪表盘连点同一区间按钮 3 次
await evaluate(`(() => { const b = document.querySelector('[data-tab="dashboard"]'); if (b) b.click() })()`)
await sleep(600)
for (let i = 0; i < 3; i++) {
  await evaluate(`(() => {
    const seg = [...document.querySelectorAll('#rangeSeg button')]
    if (seg.length > 3) seg[3].click()
  })()`)
  await sleep(280)
}
result.emptyRows = await evaluate(`document.querySelectorAll('#barChart .empty').length`)
result.barChartChildren = await evaluate(`document.querySelectorAll('#barChart > *').length`)
result.statIcons = await evaluate(`document.querySelectorAll('.stat-card .stat-ico svg').length`)
result.favicon = await evaluate(`document.querySelector('link[rel=icon]') ? 'yes' : 'no'`)
result.errors = errors
console.log(JSON.stringify(result, null, 2))
ws.close()
