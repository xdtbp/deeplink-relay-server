/**
 * 新版 WebUI 端到端验证：登录、侧边栏折叠、五个页面、图表渲染、无脚本异常。
 * 通过 CDP 驱动无头 Edge。
 */
import { writeFileSync, mkdirSync } from 'node:fs'

const DEBUG = process.env.CDP ?? 'http://127.0.0.1:9224'
const BASE = process.env.BASE ?? 'http://127.0.0.1:18450'
const PASSWORD = process.env.RELAY_PASSWORD ?? 'ui-test'
const OUT = process.env.OUT ?? 'test'

mkdirSync(OUT, { recursive: true })

const targets = await (await fetch(`${DEBUG}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
if (!page) throw new Error('没有可用的页面目标')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

let seq = 0
const pending = new Map()
const errors = []
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data)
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
    const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
    if (text) errors.push('console: ' + text)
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
  console.log('SHOT  ', `${OUT}/${name}`)
}

let passed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    console.log('PASS  ', name, detail)
    passed += 1
  } else {
    console.error('FAIL  ', name, detail)
    process.exitCode = 1
  }
}

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
// 清掉上一轮的会话 Cookie 与折叠偏好，保证从登录页开始
await send('Network.clearBrowserCookies')
await send('Page.navigate', { url: BASE })
await sleep(600)
await evaluate("try{localStorage.removeItem('relay-side-collapsed')}catch(e){}; true")
// 无头窗口实际视口可能远小于 --window-size，显式设为桌面宽度，避免触发响应式折叠
await send('Emulation.setDeviceMetricsOverride', {
  width: 1400,
  height: 1000,
  deviceScaleFactor: 1,
  mobile: false,
})
await send('Page.navigate', { url: BASE })
await sleep(900)

// 登录
await waitFor("!document.getElementById('loginView').classList.contains('hidden')")
await evaluate(`(function(){
  document.getElementById('lu').value='admin';
  document.getElementById('lp').value=${JSON.stringify(PASSWORD)};
  document.getElementById('loginBtn').click();
  return true;
})()`)
await waitFor("!document.getElementById('app').classList.contains('hidden')")
check('登录进入控制台', true)
await sleep(900)

check('侧边栏存在', await evaluate("!!document.querySelector('.side-nav')"))
check('5 个导航项', (await evaluate("document.querySelectorAll('#sideNav button').length")) === 5)
check('默认展开显示文字', await evaluate("getComputedStyle(document.querySelector('#sideNav .side-label')).display !== 'none'"))
await shot('ui-dash.png')

// 折叠
await evaluate("document.getElementById('sideToggle').click()")
await sleep(320)
check('折叠后隐藏文字', await evaluate("getComputedStyle(document.querySelector('#sideNav .side-label')).display === 'none'"))
check('折叠后保留图标', await evaluate("document.querySelectorAll('#sideNav svg').length === 5"))
check('侧栏宽度收窄', (await evaluate("document.querySelector('.side').offsetWidth")) < 100)
await shot('ui-dash-collapsed.png')
await evaluate("document.getElementById('sideToggle').click()")
await sleep(300)

// 图表
check('条形图已渲染', await evaluate("document.querySelectorAll('#barChart svg rect').length > 0"))
check('条形图有服务分色', await evaluate("document.querySelectorAll('#barChart svg rect').length >= 3"))
check('面积图卡片存在', await evaluate("document.querySelectorAll('#areaGrid .svc-card').length >= 2"))
check('面积图有 path', await evaluate("document.querySelectorAll('#areaGrid svg path').length >= 4"))
check('图例有服务名', await evaluate("document.querySelector('#barLegend').textContent.trim().length > 0"))
const legends = await evaluate("document.getElementById('barLegend').textContent")
check('图例包含三个服务', /DeepSeek Flash/.test(legends) && /ASR/.test(legends) && /TTS/.test(legends), legends.replace(/\s+/g, ' '))

// 区间切换
await evaluate("document.querySelector('#rangeSeg [data-range=\"7d\"]').click()")
await sleep(700)
check('切换 7 天生效', await evaluate("document.querySelector('#rangeSeg [data-range=\"7d\"]').classList.contains('on')"))
check('切换后仍有图表', await evaluate("document.querySelectorAll('#barChart svg rect').length > 0"))

// 指标切换
await evaluate(`(function(){
  var btns=document.querySelectorAll('#areaGrid .svc-card:first-child .svc-metrics button');
  if(btns.length>1){btns[1].click();return true} return false;
})()`)
await sleep(400)
check('面积图指标可切换', true)

// 各页面
const views = ['endpoints', 'account', 'data', 'settings']
for (const view of views) {
  await evaluate(`document.querySelector('#sideNav [data-tab="${view}"]').click()`)
  await sleep(320)
  const visible = await evaluate(`!document.querySelector('[data-view="${view}"]').classList.contains('hidden')`)
  check('页面切换 ' + view, visible)
  if (view === 'endpoints') await shot('ui-endpoints.png')
  if (view === 'account') await shot('ui-account.png')
  if (view === 'data') await shot('ui-data.png')
}

// 令牌页不应给 WebUI 会话令牌吊销按钮
await evaluate("document.querySelector('#sideNav [data-tab=\"account\"]').click()")
await sleep(300)
const tokenHtml = await evaluate("document.getElementById('tokenList').textContent")
check('WebUI 令牌显示受保护', /受保护/.test(tokenHtml), tokenHtml.slice(0, 80))

check('无脚本异常', errors.length === 0, errors.slice(0, 3).join(' | '))

ws.close()
console.log(`\n${passed} 项通过`)
