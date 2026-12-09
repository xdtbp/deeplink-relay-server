/**
 * 本轮修复验证：tab 隔离、身份切换、压缩过程记录、异步拉取、探活并发。
 * 用法：node test/ui-fix-test.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18614'
const PORT = process.env.CDP_PORT || '9233'
const PASSWORD = process.env.RELAY_PASSWORD || 'ui4-test'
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
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(800)
await evaluate(`(async () => {
  await fetch('/web/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: location.origin }, body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(PASSWORD)} }) })
})()`)
await send('Page.reload', { ignoreCache: true })
await sleep(1800)
await evaluate(`window.confirm = () => true; window.alert = () => {}`)

// 1) tab 隔离：三个卡片只在「已配置的上游」出现
await evaluate(`document.querySelector('[data-tab="upstream"]').click()`)
await sleep(800)
const visibleInConfigured = await evaluate(`(() => ({
  probe: Boolean(document.querySelector('.probe-card') && !document.querySelector('.probe-card').closest('.hidden')),
  board: Boolean(document.querySelector('.board-card') && !document.querySelector('.board-card').closest('.hidden')),
  lane: Boolean(document.querySelector('.lane-card') && !document.querySelector('.lane-card').closest('.hidden')),
}))()`)
await evaluate(`document.querySelector('#upTabs button[data-utab="dsh"]').click()`)
await sleep(500)
const visibleInDsh = await evaluate(`(() => ({
  probe: Boolean(document.querySelector('.probe-card') && !document.querySelector('.probe-card').closest('.hidden')),
  board: Boolean(document.querySelector('.board-card') && !document.querySelector('.board-card').closest('.hidden')),
  lane: Boolean(document.querySelector('.lane-card') && !document.querySelector('.lane-card').closest('.hidden')),
}))()`)
await evaluate(`document.querySelector('#upTabs button[data-utab="dsweb"]').click()`)
await sleep(500)
const visibleInDsweb = await evaluate(`(() => ({
  probe: Boolean(document.querySelector('.probe-card') && !document.querySelector('.probe-card').closest('.hidden')),
  board: Boolean(document.querySelector('.board-card') && !document.querySelector('.board-card').closest('.hidden')),
  lane: Boolean(document.querySelector('.lane-card') && !document.querySelector('.lane-card').closest('.hidden')),
}))()`)
console.log('tab isolation:', JSON.stringify({ configured: visibleInConfigured, dsh: visibleInDsh, dsweb: visibleInDsweb }))
await shot('fix-tab-dsweb')

// 2) 设置页身份卡：切换 DSH 并保存，顶栏名称与头像都要变
await evaluate(`document.querySelector('[data-tab="settings"]').click()`)
await sleep(1000)
const hasCard = await evaluate(`(() => {
  const first = document.querySelector('[data-view="settings"] .page > .card')
  return { exists: Boolean(document.getElementById('identityCard')), firstCard: first ? (first.id || first.querySelector('h2').textContent) : '' }
})()`)
console.log('identity card in settings:', hasCard)
const dom = await evaluate(`(() => {
  const page = document.querySelector('[data-view="settings"] .page')
  const kids = [...page.children].slice(0, 5).map((n) => ({
    tag: n.tagName, id: n.id, cls: n.className, h: Math.round(n.getBoundingClientRect().height), top: Math.round(n.getBoundingClientRect().top),
    hidden: n.classList.contains('hidden') || getComputedStyle(n).display === 'none',
  }))
  return { scrollTop: page.scrollTop, kids }
})()`)
console.log('settings page dom:', JSON.stringify(dom))
await evaluate(`(() => {
  const sel = document.getElementById('idSource')
  const opt = [...sel.options].find((o) => o.value.startsWith('dsh:'))
  if (opt) sel.value = opt.value
  sel.dispatchEvent(new Event('change', { bubbles: true }))
})()`)
await evaluate(`document.getElementById('idSave').click()`)
await sleep(1800)
const afterDsh = await evaluate(`(() => ({
  whoText: document.getElementById('whoText').textContent,
  avatarTag: document.getElementById('userAvatar').tagName,
  avatarSrc: document.getElementById('userAvatar').src || '',
  idMeta: document.getElementById('idMeta').textContent,
  idHint: document.getElementById('idHint').textContent,
}))()`)
console.log('after DSH:', JSON.stringify(afterDsh))
await shot('fix-identity-dsh')

// 切到 DS 账号（无头像，名称应变为备注名）
await evaluate(`(() => {
  const sel = document.getElementById('idSource')
  const opt = [...sel.options].find((o) => o.value.startsWith('dsweb:'))
  if (opt) sel.value = opt.value
  sel.dispatchEvent(new Event('change', { bubbles: true }))
})()`)
await evaluate(`document.getElementById('idSave').click()`)
await sleep(1600)
const afterDs = await evaluate(`(() => ({
  whoText: document.getElementById('whoText').textContent,
  avatarText: document.getElementById('userAvatar').textContent,
  idMeta: document.getElementById('idMeta').textContent,
}))()`)
console.log('after DS:', JSON.stringify(afterDs))
await shot('fix-identity-ds')

// 3) 压缩过程记录 + 4) 异步拉取标题
await evaluate(`document.querySelector('[data-tab="sync"]').click()`)
await sleep(600)
await evaluate(`(() => { const b = [...document.querySelectorAll('#syncTabs button')].find(x => x.textContent.includes('维护')); if (b) b.click() })()`)
await sleep(1600)
const cz = await evaluate(`(() => ({
  logLines: document.querySelectorAll('#czLog .ln').length,
  asyncTitle: [...document.querySelectorAll('.ds-async-head')].map(n => n.textContent),
}))()`)
console.log('compress log + async title:', JSON.stringify(cz))
await shot('fix-compress-log')

// 4b) 异步拉取标题在「官方聊天记录」页
await evaluate(`(() => { const b = [...document.querySelectorAll('#syncTabs button')].find(x => x.textContent.includes('官方聊天记录')); if (b) b.click() })()`)
await sleep(900)
const asyncTitle = await evaluate(`[...document.querySelectorAll('.ds-async-head')].map(n => n.textContent)`)
console.log('async titles:', JSON.stringify(asyncTitle))
await shot('fix-ds-async')

// 5) 探活并发：记录耗时
await evaluate(`document.querySelector('[data-tab="upstream"]').click()`)
await sleep(600)
await evaluate(`document.querySelector('#upTabs button[data-utab="configured"]').click()`)
await sleep(1200)
const elapsed = await evaluate(`(async () => {
  const t0 = Date.now()
  document.getElementById('probeAll').click()
  while (document.getElementById('probeAll').disabled) await new Promise(r => setTimeout(r, 200))
  return Date.now() - t0
})()`)
console.log('probe-all ms:', elapsed)
await shot('fix-probe')

console.log('done')
ws.close()
