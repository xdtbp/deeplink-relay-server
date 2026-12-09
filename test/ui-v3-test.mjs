/**
 * 新版界面截图与交互检查。
 * 用法：node test/ui-v3-test.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18612'
const PORT = process.env.CDP_PORT || '9232'
const PASSWORD = process.env.RELAY_PASSWORD || 'ui3-test'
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
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400))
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
await evaluate(`window.confirm = () => true; window.alert = () => {}; window.prompt = () => '重命名后的备份'`)

// 上游页
await evaluate(`document.querySelector('[data-tab="upstream"]').click()`)
await sleep(700)
await evaluate(`document.querySelector('#upTabs button[data-utab="configured"]').click()`)
await sleep(1200)
const up = await evaluate(`(() => ({
  probeRows: document.querySelectorAll('#probeList .probe-row').length,
  boardTitle: document.querySelector('.board-card h2').textContent,
  laneTitle: document.querySelector('.lane-card h2').textContent,
  accountCols: document.querySelectorAll('#dsTrack .lane-node').length,
  voiceCols: document.querySelectorAll('#dsVoiceTrack .lane-node').length,
  hasStrict: Boolean(document.getElementById('boardStrict')),
  thirdMeta: (document.querySelector('[data-upanel="thirdparty"] .card-head .meta') || {}).textContent,
}))()`)
console.log('upstream page:', JSON.stringify(up))
await shot('v3-upstream')

// 一键检测
await evaluate(`document.getElementById('probeAll').click()`)
await sleep(2500)
const probe = await evaluate(`[...document.querySelectorAll('#probeList .probe-row')].map((r) => ({
  name: r.querySelector('b').textContent,
  state: r.querySelector('.probe-dot').dataset.state,
  text: r.querySelector('.probe-result').textContent,
}))`)
console.log('probe:', JSON.stringify(probe))
await shot('v3-probe')

// 备份页
await evaluate(`document.querySelector('[data-tab="sync"]').click()`)
await sleep(600)
await evaluate(`document.querySelector('[data-spanel-tab="backup"]') ? document.querySelector('[data-spanel-tab="backup"]').click() : null`)
await sleep(400)
const tabs = await evaluate(`[...document.querySelectorAll('#syncTabs button')].map(b => b.textContent)`)
console.log('sync tabs:', JSON.stringify(tabs))
if (tabs.length) {
  await evaluate(`(() => { const b = [...document.querySelectorAll('#syncTabs button')].find(x => x.textContent.includes('备份')); if (b) b.click() })()`)
  await sleep(900)
}
await evaluate(`document.getElementById('backupCreate').click()`)
await sleep(1500)
const bk = await evaluate(`(() => ({
  manual: document.getElementById('bkManual').textContent,
  auto: document.getElementById('bkAuto').textContent,
  rows: document.querySelectorAll('#backupList .bk-item').length,
  first: document.querySelector('#backupList .bk-item') ? document.querySelector('#backupList .bk-item').textContent : '',
}))()`)
console.log('backup:', JSON.stringify(bk))
await shot('v3-backup')

// 数据维护（附件压缩）
await evaluate(`(() => { const b = [...document.querySelectorAll('#syncTabs button')].find(x => x.textContent.includes('维护')); if (b) b.click() })()`)
await sleep(1500)
const cz = await evaluate(`(() => ({
  hasConsole: Boolean(document.getElementById('czLog')),
  result: (document.getElementById('czResult') || {}).textContent,
  layout: Boolean(document.querySelector('.cz-layout')),
}))()`)
console.log('compress:', JSON.stringify(cz))
await shot('v3-compress')

// 个人资料 / 身份
await evaluate(`document.querySelector('[data-tab="profile"]').click()`)
await sleep(900)
const pf = await evaluate(`(() => ({
  roleLabel: [...document.querySelectorAll('#pRole')].length ? '权限' : '',
  idOptions: [...document.querySelectorAll('#idSource option')].map(o => o.textContent),
  hasUsersCard: Boolean(document.getElementById('usersCard')),
}))()`)
console.log('profile:', JSON.stringify(pf))
await shot('v3-profile')

// 设置页更新卡
await evaluate(`document.querySelector('[data-tab="settings"]').click()`)
await sleep(1200)
const st = await evaluate(`(() => ({
  applyBtn: Boolean(document.getElementById('updateApply')),
  updProgress: Boolean(document.getElementById('updProgress')),
  backfill: document.getElementById('updateHint').textContent.slice(0, 80),
}))()`)
console.log('settings:', JSON.stringify(st))
await shot('v3-settings')

console.log('done')
ws.close()
