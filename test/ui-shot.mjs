/**
 * WebUI 截图：登录 → 仪表盘 / 会话三栏 → 折叠态，落 test/*.png
 * 用法：BASE=http://127.0.0.1:18470 RELAY_PASSWORD=w1-test node test/ui-shot.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18470'
const PORT = process.env.CDP_PORT || '9230'
const PASSWORD = process.env.RELAY_PASSWORD || 'w1-test'
const W = Number(process.env.W || 1440)
const H = Number(process.env.H || 950)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m)
    pending.delete(m.id)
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
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
  console.log('saved', name)
}

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false })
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

await shot('ui-dash')

// 会话管理：选中那条带附件与思考的会话
await evaluate(`document.querySelector('[data-tab="chats"]').click()`)
await sleep(700)
await evaluate(`(() => {
  const items = [...document.querySelectorAll('#chatItems .chat-item')]
  const want = ${JSON.stringify(process.env.CHAT_MATCH || '发票')}
  const hit = items.find((n) => n.textContent.includes(want)) || items[0]
  if (hit) hit.click()
})()`)
await sleep(800)
await shot('ui-chat-detail')

// 展开思考过程
await evaluate(`(() => { const d = document.querySelector('.msg .think'); if (d) d.open = true })()`)
await sleep(300)
await shot('ui-chat-think')

// 折叠侧栏（先确保当前是展开态，避免上次运行留下的 localStorage 让点击反向）
await evaluate(`(() => {
  const side = document.getElementById('side')
  if (side.classList.contains('collapsed')) document.getElementById('collapser').click()
})()`)
await sleep(300)
await shot('ui-expanded')
await evaluate(`document.getElementById('collapser').click()`)
await sleep(600)
console.log('collapsed state:', JSON.stringify(await evaluate(`(() => {
  const s = document.getElementById('side')
  const label = document.querySelector('.nav .label')
  return {
    cls: s.className,
    w: s.offsetWidth,
    btn: document.getElementById('collapser').textContent,
    labelDisplay: label ? getComputedStyle(label).display : 'none',
  }
})()`)))
// 无头浏览器在这一步偶尔不重绘，切一次页强制合成，再截
await evaluate(`document.querySelector('[data-tab="dashboard"]').click()`)
await sleep(500)
await shot('ui-collapsed')

// 设置页
await evaluate(`document.querySelector('[data-tab="settings"]').click()`)
await sleep(700)
await shot('ui-settings')

console.log('done')
ws.close()
