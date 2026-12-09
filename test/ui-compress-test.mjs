/**
 * 压缩界面验收：确认没有“终端输出”区域，只有选项 + 进度。
 * 用法：node test/ui-compress-test.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18615'
const PORT = process.env.CDP_PORT || '9235'
const PASSWORD = process.env.RELAY_PASSWORD || 'ui5-test'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq
  pending.set(id, resolve)
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300))
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
  console.log('saved', name)
}

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(800)
await evaluate(`(async () => {
  await fetch('/web/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: location.origin }, body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(PASSWORD)} }) })
})()`)
await send('Page.reload', { ignoreCache: true })
await sleep(1600)
await evaluate(`document.querySelector('[data-tab="sync"]').click()`)
await sleep(600)
await evaluate(`(() => { const b = [...document.querySelectorAll('#syncTabs button')].find(x => x.textContent.includes('维护')); if (b) b.click() })()`)
await sleep(1600)

const state = await evaluate(`(() => ({
  hasConsole: Boolean(document.querySelector('.cz-log, #czLog, .cz-console')),
  presets: [...document.querySelectorAll('#czPresets .cz-preset')].map((n) => n.querySelector('.t').textContent),
  hasProgress: Boolean(document.getElementById('czProgressWrap')),
  hasResult: Boolean(document.getElementById('czResult')),
  layout: Boolean(document.querySelector('.cz-options') && document.querySelector('.cz-runbar')),
  presetCols: getComputedStyle(document.querySelector('#czPresets')).gridTemplateColumns,
  cardHeight: Math.round(document.querySelector('#czCard').getBoundingClientRect().height),
}))()`)
console.log('compress ui:', JSON.stringify(state))
await shot('v5-compress')

// 点预览，确认只有结果行变化，没有新日志块
await evaluate(`document.getElementById('czPlan').click()`)
await sleep(1200)
const after = await evaluate(`(() => ({
  result: document.getElementById('czResult').textContent.slice(0, 80),
  planMeta: (document.getElementById('czPlanMeta') || {}).textContent,
  logNodes: document.querySelectorAll('#czLog, .cz-log').length,
  progressVisible: !document.getElementById('czProgressWrap').classList.contains('hidden'),
}))()`)
console.log('after plan:', JSON.stringify(after))
await shot('v5-compress-plan')

console.log('done')
ws.close()
