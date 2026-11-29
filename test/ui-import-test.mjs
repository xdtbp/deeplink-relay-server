/**
 * UI 验证：设置页「更多设置」+ 会话管理导入进度条。
 * 用法：BASE=http://127.0.0.1:18490 RELAY_PASSWORD=v24-test node test/ui-import-test.mjs
 */
import { writeFileSync } from 'node:fs'

const BASE = process.env.BASE || 'http://127.0.0.1:18490'
const PORT = process.env.CDP_PORT || '9232'
const PASSWORD = process.env.RELAY_PASSWORD || 'v24-test'
const ZIP = process.env.ZIP_PATH || 'D:/DL/deepseek_data-2026-11-24.zip'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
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
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text)
})
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text)
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
  console.log('  saved', name)
}

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) {
    pass += 1
    console.log(`  ✓ ${label}`)
  } else {
    fail += 1
    console.log(`  ✗ ${label} ${extra}`)
  }
}

await send('Page.enable')
await send('Runtime.enable')
await send('DOM.enable')
await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Network.clearBrowserCookies')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(900)

await evaluate(`(async () => {
  await fetch('/web/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: location.origin },
    body: JSON.stringify({ username: 'admin', password: ${JSON.stringify(PASSWORD)} }),
  })
})()`)
await send('Page.reload', { ignoreCache: true })
await sleep(1600)

console.log('\n=== 设置页 ===')
await evaluate(`document.querySelector('[data-tab="settings"]').click()`)
await sleep(900)
const settings = await evaluate(`(() => ({
  count: document.querySelectorAll('#moreSettings .set-item').length,
  labels: [...document.querySelectorAll('#moreSettings label')].map(n => n.textContent),
  runtime: document.querySelectorAll('#runtimeInfo .stat-label').length,
  hasSave: !!document.getElementById('moreSettingsSave'),
}))()`)
check(settings.count === 6, '更多设置渲染 6 项', String(settings.count))
check(settings.labels.includes('调用记录保留期'), '含调用记录保留期')
check(settings.labels.includes('导入聊天记录时包含图片'), '含图片导入开关')
check(settings.runtime >= 8, '运行信息展示完整', String(settings.runtime))
await shot('ui-more-settings')

console.log('\n=== 修改设置 ===')
const changed = await evaluate(`(async () => {
  const item = [...document.querySelectorAll('#moreSettings .set-item')]
    .find(n => n.querySelector('[data-key="callsRetentionDays"]'))
  const input = item.querySelector('[data-key="callsRetentionDays"]')
  input.value = '45'
  document.getElementById('moreSettingsSave').click()
  await new Promise(r => setTimeout(r, 900))
  return JSON.parse(await (await fetch('/web/settings')).text())
    .settings.find(x => x.key === 'callsRetentionDays').value
})()`)
check(changed === 45, '设置保存生效', String(changed))

console.log('\n=== 导入进度条 ===')
await evaluate(`document.querySelector('[data-tab="chats"]').click()`)
await sleep(700)
const inputRef = await send('Runtime.evaluate', {
  expression: 'document.getElementById("importFile")',
})
const objectId = inputRef.result?.result?.objectId
if (!objectId) throw new Error('拿不到 file input 的 objectId')
await send('DOM.setFileInputFiles', { files: [ZIP], objectId })
await sleep(1800)
const bar = await evaluate(`(() => ({
  visible: !document.getElementById('importBar').classList.contains('hidden'),
  text: document.getElementById('importText').textContent,
  pct: document.getElementById('importPct').textContent,
  width: document.getElementById('importFill').style.width,
}))()`)
console.log('  进度状态:', JSON.stringify(bar))
check(bar.visible, '进度条可见')
check(bar.pct !== '0%', '进度百分比在变化', bar.pct)
await shot('ui-import-progress')

// 等导入完成
let final = null
for (let i = 0; i < 40; i += 1) {
  await sleep(800)
  final = await evaluate(`(() => ({
    text: document.getElementById('importText').textContent,
    pct: document.getElementById('importPct').textContent,
    visible: !document.getElementById('importBar').classList.contains('hidden'),
  }))()`)
  if (final.pct === '100%' || final.text.indexOf('导入') === 0) break
}
console.log('  完成状态:', JSON.stringify(final))
check(final.pct === '100%', '最终进度 100%', final.pct)
await shot('ui-import-done')

check(errors.length === 0, '无脚本异常', JSON.stringify(errors))
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
ws.close()
process.exit(fail ? 1 : 0)
