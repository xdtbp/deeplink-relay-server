/**
 * 身份切换复现：来源下拉、保存、顶栏名称/头像。
 * 用法：node test/ui-identity-test.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18613'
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
await sleep(1800)
await evaluate(`window.confirm = () => true; window.alert = () => {}`)

await evaluate(`document.querySelector('[data-tab="profile"]').click()`)
await sleep(1000)

const before = await evaluate(`(() => ({
  options: [...document.querySelectorAll('#idSource option')].map((o) => o.value + '=' + o.textContent),
  selected: document.getElementById('idSource').value,
  whoText: document.getElementById('whoText').textContent,
  avatarTag: document.getElementById('userAvatar').tagName,
  avatarText: document.getElementById('userAvatar').textContent,
}))()`)
console.log('before:', JSON.stringify(before, null, 1))

// 切到 DSH 账号并保存
await evaluate(`(() => {
  const sel = document.getElementById('idSource')
  const opt = [...sel.options].find((o) => o.value.startsWith('dsh:'))
  if (opt) sel.value = opt.value
  sel.dispatchEvent(new Event('change', { bubbles: true }))
})()`)
await sleep(300)
const picked = await evaluate(`document.getElementById('idSource').value`)
console.log('picked:', picked)
await evaluate(`document.getElementById('idSave').click()`)
await sleep(1600)
const putProbe = await evaluate(`(async () => {
  const r = await fetch('/api/v1/identity', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: 'dsh:dsh_a' }) })
  return { status: r.status, body: (await r.text()).slice(0, 300) }
})()`)
console.log('raw PUT:', JSON.stringify(putProbe))
const afterDsh = await evaluate(`(() => ({
  idHint: (document.getElementById('idHint') || {}).textContent,
  whoText: document.getElementById('whoText').textContent,
  avatarTag: document.getElementById('userAvatar').tagName,
  avatarSrc: document.getElementById('userAvatar').src || '',
  idMeta: document.getElementById('idMeta').textContent,
  selected: document.getElementById('idSource').value,
}))()`)
console.log('after DSH:', JSON.stringify(afterDsh, null, 1))
await shot('id-after-dsh')

// 切到 DS 账号
await evaluate(`(() => {
  const sel = document.getElementById('idSource')
  const opt = [...sel.options].find((o) => o.value.startsWith('dsweb:'))
  if (opt) sel.value = opt.value
  sel.dispatchEvent(new Event('change', { bubbles: true }))
})()`)
await evaluate(`document.getElementById('idSave').click()`)
await sleep(1500)
const afterDs = await evaluate(`(() => ({
  whoText: document.getElementById('whoText').textContent,
  avatarTag: document.getElementById('userAvatar').tagName,
  avatarText: document.getElementById('userAvatar').textContent,
  idMeta: document.getElementById('idMeta').textContent,
}))()`)
console.log('after DS:', JSON.stringify(afterDs, null, 1))
await shot('id-after-ds')

// 切回本地并改名称
await evaluate(`(() => {
  const sel = document.getElementById('idSource')
  sel.value = 'local'
  sel.dispatchEvent(new Event('change', { bubbles: true }))
  document.getElementById('idName').value = '本地老王'
  document.getElementById('idAvatar').value = 'https://example.com/me.png'
})()`)
await evaluate(`document.getElementById('idSave').click()`)
await sleep(1500)
const afterLocal = await evaluate(`(() => ({
  whoText: document.getElementById('whoText').textContent,
  avatarSrc: document.getElementById('userAvatar').src || '',
  idMeta: document.getElementById('idMeta').textContent,
}))()`)
console.log('after local:', JSON.stringify(afterLocal, null, 1))
await shot('id-after-local')

console.log('done')
ws.close()
