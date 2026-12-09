/**
 * 聊天自动抄写端到端：客户端只带 x-relay-session-id，不发 push 也能在本地看到会话。
 * 这覆盖「mirror / transcribe 坏了就必须手动上传」的问题。
 *
 * 运行：node test/transcribe-e2e-test.mjs
 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

let pass = 0
let fail = 0
const check = async (name, fn) => {
  try {
    await fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    fail += 1
    console.log(`  ✗ ${name}\n    ${error.message}`)
  }
}

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }))
    return
  }
  if (/chat\/completions$/.test(url.pathname)) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'x',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: '好的，我来回答。' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
    }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})
const MOCK_PORT = 19117
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const DIR = './data-e2e'
const PORT = 18527
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'e2e-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_ALLOW_PRIVATE_UPSTREAM: '1',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const init = { method, headers: { 'x-relay-token': token, 'content-type': 'application/json', ...headers } }
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body)
  const res = await fetch(BASE + path, init)
  const text = await res.text()
  let data = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { text } }
  return { status: res.status, data, text }
}

try {
  await sleep(2200)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'e2e-test-123' }),
  })
  token = (await login.json()).token

  const upstream = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: '抄写上游', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'sk-e2e', kind: 'thirdparty', models: ['mock-model'] },
  })
  const upstreamId = upstream.data?.upstream?.id
  assert.ok(upstreamId, JSON.stringify(upstream.data))
  const routes = await call('/api/v1/upstreams/routes', {
    method: 'PUT',
    body: { routes: { chat: [{ id: upstreamId, model: '' }], files: [], search: [], speech: [] } },
  })
  assert.equal(routes.status, 200, JSON.stringify(routes.data))

  const sessionId = 'e2e-session-1'
  await check('带 x-relay-session-id 的聊天会被自动抄写', async () => {
    const res = await call('/api/v1/proxy/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-relay-session-id': sessionId },
      body: {
        model: '默认',
        stream: false,
        messages: [
          { role: 'user', content: '帮我总结一下今天的计划' },
          { role: 'assistant', content: '好的，先说说你的安排。' },
          { role: 'user', content: '上午写代码，下午测试' },
        ],
      },
    })
    assert.equal(res.status, 200, res.text.slice(0, 200))
    await sleep(600)
    const row = await call('/api/v1/sync/sessions/' + sessionId)
    assert.equal(row.status, 200, JSON.stringify(row.data).slice(0, 200))
    const payload = row.data.payload
    assert.ok(payload, '没有 payload')
    assert.equal(payload.title, '帮我总结一下今天的计划')
    assert.ok(payload.messages.length >= 4, JSON.stringify(payload.messages.map((m) => m.role)))
    const last = payload.messages[payload.messages.length - 1]
    assert.equal(last.role, 'assistant')
    assert.ok(JSON.stringify(last).includes('好的，我来回答'))
  })

  await check('不带 session-id 时不写脏会话', async () => {
    const before = await call('/api/v1/sync/sessions?limit=200')
    const res = await call('/api/v1/proxy/v1/chat/completions', {
      method: 'POST',
      body: { model: '默认', stream: false, messages: [{ role: 'user', content: '没有会话 id' }] },
    })
    assert.equal(res.status, 200)
    await sleep(400)
    const after = await call('/api/v1/sync/sessions?limit=200')
    assert.equal(after.data.sessions.length, before.data.sessions.length)
  })

  await check('流式聊天同样会抄写', async () => {
    const res = await fetch(`${BASE}/api/v1/proxy/v1/chat/completions`, {
      method: 'POST',
      headers: { 'x-relay-token': token, 'content-type': 'application/json', 'x-relay-session-id': 'e2e-stream-1' },
      body: JSON.stringify({
        model: '默认',
        stream: true,
        messages: [{ role: 'user', content: '流式测试' }],
      }),
    })
    assert.equal(res.status, 200)
    await res.text()
    await sleep(700)
    const row = await call('/api/v1/sync/sessions/e2e-stream-1')
    assert.equal(row.status, 200, JSON.stringify(row.data).slice(0, 160))
    assert.ok(JSON.stringify(row.data).includes('流式测试'))
  })
} finally {
  server.kill()
  mock.close()
  await sleep(400)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
rmSync(DIR, { recursive: true, force: true })
process.exit(fail === 0 ? 0 : 1)
