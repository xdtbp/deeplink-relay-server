/**
 * 登录弹窗端到端：用本地 mock 页面代替 chat.deepseek.com，验证
 * 「拉起浏览器 → 读取 localStorage → 校验 → 落库 → 关窗」全流程。
 *
 * 需要本机安装 Chrome / Edge，且是图形界面环境。
 * 运行：node test/dsweb-login-test.mjs
 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/sign_in') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><meta charset="utf-8"><title>Mock DeepSeek</title>
      <script>localStorage.setItem('userToken', JSON.stringify({ value: 'good-token' }))</script>
      <h1>Mock 登录页</h1><p>令牌已写入 localStorage，窗口会自动关闭。</p>`)
    return
  }
  if (url.pathname === '/api/v0/chat_session/fetch_page') {
    if ((req.headers.authorization || '') !== 'Bearer good-token') {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 401, msg: 'unauthorized' }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: { chat_sessions: [
      { id: 'login_demo', title: '登录验证', pinned: false, inserted_at: 1791500000, updated_at: 1791500500 },
    ], has_more: false } } }))
    return
  }
  res.writeHead(404)
  res.end('no')
})
await new Promise((resolve) => mock.listen(19111, '127.0.0.1', resolve))

const DIR = './data-login-e2e'
const PORT = 18482
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'login-e2e-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_DSWEB_BASE: 'http://127.0.0.1:19111',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let pass = 0
let fail = 0
const check = async (name, fn) => {
  try { await fn(); pass += 1; console.log(`  ✓ ${name}`) }
  catch (error) { fail += 1; console.log(`  ✗ ${name}\n    ${error.message}`) }
}

let token = ''
const call = async (path, options = {}) => {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { 'x-relay-token': token, 'content-type': 'application/json', ...(options.headers || {}) },
  })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}

try {
  await sleep(1800)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'login-e2e-123' }),
  })
  token = (await login.json()).token

  const started = await call('/api/v1/dsweb/login/start', { method: 'POST', body: '{}' })
  await check('登录窗口已拉起', () => assert.equal(started.status, 202))

  let status = null
  for (let i = 0; i < 50; i += 1) {
    status = (await call('/api/v1/dsweb/login/' + started.data.id)).data
    if (status.status !== 'waiting') break
    await sleep(800)
  }
  await check('自动读取令牌并完成', () => {
    assert.equal(status.status, 'done', JSON.stringify(status))
  })
  const account = await call('/api/v1/dsweb/status')
  await check('账号显示已连接', () => assert.equal(account.data.connected, true))
  await check('响应不包含令牌', () => assert.ok(!JSON.stringify(account.data).includes('good-token')))
  const listed = await call('/api/v1/dsweb/sessions')
  await check('连接后能读远端列表', () => assert.equal(listed.data.sessions.length, 1))
} finally {
  server.kill()
  mock.close()
  await sleep(500)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
