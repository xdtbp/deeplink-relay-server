import { writeFileSync } from 'node:fs'
const BASE = 'http://127.0.0.1:18600'
const PORT = '9240'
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
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text)
})
const send = (method, params = {}) => new Promise((resolve) => {
  const id = ++seq
  pending.set(id, resolve)
  ws.send(JSON.stringify({ id, method, params }))
})
const evaluate = async (exp) => {
  const r = await send('Runtime.evaluate', { expression: exp, returnByValue: true, awaitPromise: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text)
  return r.result?.result?.value
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(`test/${name}.png`, Buffer.from(r.result.data, 'base64'))
  console.log('  saved', name)
}
let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable')
await send('Network.setCacheDisabled', { cacheDisabled: true })
await send('Network.clearBrowserCookies')
await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 980, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(900)
await evaluate(`(async()=>{await fetch('/web/login',{method:'POST',headers:{'content-type':'application/json',origin:location.origin},body:JSON.stringify({username:'admin',password:'f9'})})})()`)
await send('Page.reload', { ignoreCache: true })
await sleep(1800)

console.log('\n=== 顶部与导航 ===')
const top = await evaluate(`(() => ({
  title: document.querySelector('.logo').textContent,
  hasMark: !!document.querySelector('.logo .mark'),
  hasGlobalSearch: !!document.getElementById('globalSearch'),
  tabs: [...document.querySelectorAll('#nav button')].map(b=>b.getAttribute('data-tab')),
}))()`)
console.log('  ', JSON.stringify(top))
check(!top.hasMark && !top.hasGlobalSearch, '鱼图标与顶栏搜索已移除')
check(top.title.indexOf('中继控制台') >= 0, '只保留中继控制台标题', top.title)

console.log('\n=== 会话侧边栏 ===')
await evaluate(`document.querySelector('[data-tab="chats"]').click()`)
await sleep(1800)
const side = await evaluate(`(() => ({
  count: document.getElementById('chatCount').textContent,
  items: document.querySelectorAll('#chatItems .chat-item').length,
  seps: [...document.querySelectorAll('.chat-time-sep')].map(n=>n.textContent),
  hasSearch: !!document.getElementById('chatSearch'),
  hasMore: !!document.querySelector('.chat-item .more'),
  hasResizer: !!document.getElementById('paneResizer'),
}))()`)
console.log('  ', JSON.stringify(side))
check(Number(side.count) >= 1400, '会话总数 ≥1400', side.count)
check(side.items >= 1400, '侧边栏渲染全部会话（不是 100）', String(side.items))
check(side.seps.length > 0, '有时间分界线', JSON.stringify(side.seps))
check(side.hasSearch && side.hasMore && side.hasResizer, '搜索/更多/宽度手柄齐全')
await shot('ui-v26-chats')

console.log('\n=== ... 菜单 ===')
await evaluate(`document.querySelector('.chat-item .more').click()`)
await sleep(300)
const menu = await evaluate(`(() => ({
  open: !!document.querySelector('.chat-menu'),
  items: [...document.querySelectorAll('.chat-menu button')].map(b=>b.textContent.trim()),
  danger: !!document.querySelector('.chat-menu button.danger'),
}))()`)
console.log('  ', JSON.stringify(menu))
check(menu.open, '菜单弹出')
check(menu.items.length === 4, '四个菜单项', JSON.stringify(menu.items))
check(menu.danger, '删除项为红色危险样式')
await shot('ui-v26-menu')

console.log('\n=== 聊天预览（代码块/链接/附件）===')
await evaluate(`(() => { document.body.click(); document.querySelector('.chat-item').click() })()`)
await sleep(1200)
const preview = await evaluate(`(() => ({
  msgs: document.querySelectorAll('.msg').length,
  links: document.querySelectorAll('.md-link').length,
  codeBlocks: document.querySelectorAll('.md-code').length,
  fileLinks: document.querySelectorAll('a.file').length,
  searchBlocks: document.querySelectorAll('.tool-search').length,
  searchLinks: document.querySelectorAll('.tool-search-list a').length,
  think: document.querySelectorAll('.think').length,
}))()`)
console.log('  ', JSON.stringify(preview))
check(preview.msgs > 0, '消息渲染')
check(preview.codeBlocks > 0, '代码块渲染', String(preview.codeBlocks))
check(preview.links > 0 || preview.searchLinks > 0, '链接可点击')
check(preview.fileLinks > 0, '附件可下载', String(preview.fileLinks))
await shot('ui-v26-preview')

console.log('\n=== 数据同步页 ===')
await evaluate(`document.querySelector('[data-tab="sync"]').click()`)
await sleep(900)
const sync = await evaluate(`(() => ({
  hasImport: !!document.getElementById('importBtn'),
  hasClear: !!document.getElementById('clearChatsBtn'),
  hasTrash: !!document.getElementById('clearTrashBtn'),
  hasBackup: !!document.getElementById('backupCard'),
  hasMaint: !!document.getElementById('maintCard'),
  hasAudit: !!document.getElementById('auditCard'),
  hasExport: !!document.getElementById('exportCalls'),
}))()`)
console.log('  ', JSON.stringify(sync))
check(Object.values(sync).every(Boolean), '导入/清空/备份/维护/审计/导出都在数据同步页')
await shot('ui-v26-sync')

console.log('\n=== 设备管理页令牌 ===')
await evaluate(`document.querySelector('[data-tab="devices"]').click()`)
await sleep(700)
const dev = await evaluate(`(() => ({
  hasTokenForm: !!document.getElementById('tkName'),
  hasCaps: !!document.getElementById('tkCaps'),
  hasTokenList: !!document.getElementById('tokenList'),
}))()`)
console.log('  ', JSON.stringify(dev))
check(dev.hasTokenForm && dev.hasTokenList && !dev.hasCaps, '令牌表单在设备管理且无能力勾选')
await shot('ui-v26-devices')

check(errors.length === 0, '无脚本异常', JSON.stringify(errors))
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
ws.close()
process.exit(fail ? 1 : 0)
