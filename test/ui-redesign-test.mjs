/** 新版 WebUI 端到端验证：六页导航、< > 折叠、三栏会话、图表 hover、能力开关 */
import { writeFileSync, mkdirSync } from 'node:fs'

const DEBUG = process.env.CDP ?? 'http://127.0.0.1:9225'
const BASE = process.env.BASE ?? 'http://127.0.0.1:18460'
const PASSWORD = process.env.RELAY_PASSWORD ?? 't6-test'
const OUT = process.env.OUT ?? 'test'
mkdirSync(OUT, { recursive: true })

const targets = await (await fetch(`${DEBUG}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可用页面')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', rej, { once: true })
})

let seq = 0
const pending = new Map()
const errors = []
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
    return
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails?.exception?.description ?? 'exception')
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push('console: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '))
  }
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed')
  return r.result?.value
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (expr, timeout = 8000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await evaluate(expr)) return true
    await sleep(120)
  }
  throw new Error('等待超时: ' + expr)
}
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
  writeFileSync(`${OUT}/${name}`, Buffer.from(r.data, 'base64'))
  console.log('SHOT  ', name)
}
let passed = 0
const check = (name, ok, detail = '') => {
  if (ok) { console.log('PASS  ', name, detail); passed += 1 }
  else { console.error('FAIL  ', name, detail); process.exitCode = 1 }
}

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
await send('Network.clearBrowserCookies')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE })
await sleep(700)
await evaluate("try{localStorage.clear()}catch(e){}; true")
await send('Page.navigate', { url: BASE })
await sleep(800)

await waitFor("!document.getElementById('loginView').classList.contains('hidden')")
await evaluate(`(function(){
  document.getElementById('lu').value='admin';
  document.getElementById('lp').value=${JSON.stringify(PASSWORD)};
  document.getElementById('loginBtn').click(); return true;
})()`)
await waitFor("!document.getElementById('app').classList.contains('hidden')")
check('登录进入控制台', true)
await sleep(900)

check('六个导航项', (await evaluate("document.querySelectorAll('#nav button').length")) === 6)
check('默认展开显示文字', await evaluate("getComputedStyle(document.querySelector('#nav .label')).display !== 'none'"))
check('折叠按钮是 <', (await evaluate("document.getElementById('collapser').textContent.trim()")) === '<')
await shot('ui-dash.png')

check('条形图已渲染', await evaluate("document.querySelectorAll('#barChart svg rect').length > 0"))
check('面积图卡片存在', await evaluate("document.querySelectorAll('#areaGrid .svc-card').length >= 1"))

// 折叠
await evaluate("document.getElementById('collapser').click()")
await sleep(300)
check('折叠后隐藏文字', await evaluate("getComputedStyle(document.querySelector('#nav .label')).display === 'none'"))
check('折叠按钮变 >', (await evaluate("document.getElementById('collapser').textContent.trim()")) === '>')
check('折叠后宽度收窄', (await evaluate("document.getElementById('side').offsetWidth")) < 100)
await shot('ui-collapsed.png')
await evaluate("document.getElementById('collapser').click()")
await sleep(280)

// 会话三栏
await evaluate("document.querySelector('#nav [data-tab=\"chats\"]').click()")
await sleep(600)
check('会话列表有数据', (await evaluate("document.querySelectorAll('#chatItems .chat-item').length")) >= 1)
await evaluate("document.querySelector('#chatItems .chat-item').click()")
await sleep(600)
check('点击后显示消息气泡', (await evaluate("document.querySelectorAll('#chatDetail .msg').length")) >= 2)
check('用户与助手气泡都在', await evaluate("!!document.querySelector('#chatDetail .msg.user') && !!document.querySelector('#chatDetail .msg.assistant')"))
await shot('ui-chats.png')

// 回收站切页
await evaluate("document.querySelector('#chatSeg [data-trash=\"1\"]').click()")
await sleep(500)
check('回收站可切换', await evaluate("document.querySelector('#chatSeg [data-trash=\"1\"]').classList.contains('on')"))
await evaluate("document.querySelector('#chatSeg [data-trash=\"0\"]').click()")
await sleep(400)

// 设备
await evaluate("document.querySelector('#nav [data-tab=\"devices\"]').click()")
await sleep(500)
check('设备列表有数据', (await evaluate("document.querySelectorAll('#deviceList .item').length")) >= 1)
await shot('ui-devices.png')

// 同步页
await evaluate("document.querySelector('#nav [data-tab=\"sync\"]').click()")
await sleep(400)
check('同步页统计已填充', (await evaluate("document.getElementById('sChats').textContent")) !== '-')

// 设置页
await evaluate("document.querySelector('#nav [data-tab=\"settings\"]').click()")
await sleep(500)
check('能力开关 6 项', (await evaluate("document.querySelectorAll('#capList .item').length")) === 6)
check('保留期下拉有选项', (await evaluate("document.querySelectorAll('#retentionSel option').length")) === 4)
await shot('ui-settings.png')

// 个人资料
await evaluate("document.querySelector('#nav [data-tab=\"profile\"]').click()")
await sleep(500)
check('资料页显示用户名', (await evaluate("document.getElementById('pUser').textContent")) === 'admin')
check('令牌列表不含 WebUI 会话', !(await evaluate("document.getElementById('tokenList').textContent")).includes('webui'))
await shot('ui-profile.png')

// hover 提示
await evaluate("document.querySelector('#nav [data-tab=\"dashboard\"]').click()")
await sleep(700)
const hovered = await evaluate(`(function(){
  var r = document.querySelector('#barChart svg rect');
  if(!r) return false;
  r.dispatchEvent(new MouseEvent('mouseenter', {bubbles:true}));
  var tip = document.getElementById('barTip');
  return tip.classList.contains('show') && tip.textContent.length > 0;
})()`)
check('条形图 hover 显示明细', hovered)

check('无脚本异常', errors.length === 0, errors.slice(0, 3).join(' | '))

ws.close()
console.log(`\n${passed} 项通过`)
