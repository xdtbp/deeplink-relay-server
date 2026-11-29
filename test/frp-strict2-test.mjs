/**
 * 严格模拟手机 WebView（不忽略证书错误）：
 * 1. healthz 是否能加载（证书是否受信任）
 * 2. 带 WebView Origin 的 CORS 预检是否通过
 * 3. 带令牌的 API 请求是否通
 */
import { writeFileSync } from 'node:fs'
const PORT = '9262'
const BASE = 'https://relay.example.com'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let seq = 0
const pending = new Map()
const events = []
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
  if (m.method === 'Network.loadingFailed') events.push({ type: 'FAIL', error: m.params.errorText })
  if (m.method === 'Network.responseReceived') events.push({ type: 'RESP', status: m.params.response.status, url: m.params.response.url })
})
const send = (method, params = {}) => new Promise((r) => {
  const i = ++seq; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params }))
})

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })

// 用 fetch 从 WebView 页面发起，带 Origin 上下文
const test = async (label, expression) => {
  events.length = 0
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  const val = r.result?.exceptionDetails ? 'EXC: ' + r.result.exceptionDetails.exception?.description?.slice(0, 150) : JSON.stringify(r.result?.result?.value)
  console.log(`${label}: ${val}`)
  for (const e of events.slice(0, 3)) {
    if (e.type === 'FAIL') console.log(`   -> 网络失败: ${e.error}`)
    else console.log(`   -> HTTP ${e.status}`)
  }
}

await send('Page.navigate', { url: 'about:blank' })
await sleep(500)

console.log('=== 严格模式（证书错误不被忽略）===')
await test('1. healthz 直连', `fetch('${BASE}/healthz').then(r=>r.status+' '+r.statusText).catch(e=>'ERR: '+e.message)`)
await test('2. CORS 预检', `fetch('${BASE}/api/v1/state',{method:'OPTIONS',headers:{'Origin':'https://appassets.androidplatform.net','Access-Control-Request-Method':'GET'}}).then(r=>r.status).catch(e=>'ERR: '+e.message)`)
await test('3. 登录接口', `fetch('${BASE}/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://appassets.androidplatform.net'},body:JSON.stringify({username:'admin',password:'wrong',device:'t'})}).then(r=>r.status).catch(e=>'ERR: '+e.message)`)

const shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('test/frp-strict.png', Buffer.from(shot.result.data, 'base64'))
ws.close()
