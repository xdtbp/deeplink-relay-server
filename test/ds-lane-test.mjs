/**
 * DS 独立路线：
 * - 未配置时全部 DS 账号参与（兼容旧库）
 * - 配置为空 = 不启用 DS，聊天回落到四列编排
 * - 只按路线里的账号顺序尝试，路线外的账号不再参与
 * - 路线里的语音服务来源优先承接语音请求
 *
 * 运行：node test/ds-lane-test.mjs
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

const hits = []
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  hits.push({ path: url.pathname, auth: req.headers.authorization || '', apiKey: req.headers['x-api-key'] || '' })
  if (url.pathname === '/api/v0/chat_session/create') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 40003, biz_msg: '今日对话次数已达上限，请明天再来', biz_data: null } }))
    return
  }
  if (url.pathname === '/api/v0/chat_session/fetch_page') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: { chat_sessions: [], has_more: false } } }))
    return
  }
  if (url.pathname === '/v1/chat/completions') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }))
    return
  }
  if (url.pathname === '/v1/tools/asr') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ text: 'ok' }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})
const MOCK_PORT = 19114
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const DIR = './data-ds-lane'
const PORT = 18524
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'lane-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_DSWEB_BASE: `http://127.0.0.1:${MOCK_PORT}`,
    RELAY_DSWEB_COOLDOWN_MIN: '5',
    RELAY_ALLOW_PRIVATE_UPSTREAM: '1',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
const call = async (path, options = {}) => {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { 'x-relay-token': token, 'content-type': 'application/json', ...(options.headers || {}) },
  })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}
const chat = () => call('/api/v1/proxy/v1/chat/completions', {
  method: 'POST',
  body: JSON.stringify({ model: '默认', stream: false, messages: [{ role: 'user', content: '你好' }] }),
})
const clearLimits = async (ids) => {
  for (const id of ids) {
    await call('/api/v1/dsweb/accounts/' + id, { method: 'PUT', body: JSON.stringify({ clearLimit: true }) })
  }
}

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'lane-test-123' }),
  })
  token = (await login.json()).token

  const a = await call('/api/v1/dsweb/accounts', { method: 'POST', body: JSON.stringify({ token: 'quota-a', label: '路线 A' }) })
  const b = await call('/api/v1/dsweb/accounts', { method: 'POST', body: JSON.stringify({ token: 'quota-b', label: '路线 B' }) })
  const api = await call('/api/v1/upstreams', {
    method: 'POST',
    body: JSON.stringify({ name: '兜底 API', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'sk-mock', kind: 'deepseek' }),
  })
  const apiId = api.data?.upstream?.id
  await check('账号与兜底上游已创建', () => {
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
    assert.ok(apiId, JSON.stringify(api.data))
  })

  await check('未配置路线：全部 DS 账号参与（两个都试过）', async () => {
    hits.length = 0
    const r = await chat()
    assert.equal(r.status, 429)
    const auths = hits.filter((h) => h.path === '/api/v0/chat_session/create').map((h) => h.auth)
    assert.deepEqual(auths.sort(), ['Bearer quota-a', 'Bearer quota-b'])
  })

  await check('清空路线：不再走 DS，聊天回落到四列编排', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: JSON.stringify({ routes: { chat: [apiId] }, dsLane: [] }),
    })
    assert.deepEqual(put.data.dsLane, [])
    assert.deepEqual(put.data.routes.chat.map((e) => e.id), [apiId])
    await clearLimits([a.data.id, b.data.id])
    hits.length = 0
    const r = await chat()
    assert.equal(r.status, 200)
    assert.equal(hits.filter((h) => h.path === '/api/v0/chat_session/create').length, 0)
    assert.ok(hits.some((h) => h.path === '/v1/chat/completions' && h.auth === 'Bearer sk-mock'), JSON.stringify(hits))
  })

  await check('路线里只放账号 A：只尝试 A，不再碰 B', async () => {
    await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: JSON.stringify({ dsLane: ['dsweb_' + a.data.id] }),
    })
    await clearLimits([a.data.id, b.data.id])
    hits.length = 0
    const r = await chat()
    assert.equal(r.status, 429)
    const auths = hits.filter((h) => h.path === '/api/v0/chat_session/create').map((h) => h.auth)
    assert.deepEqual(auths, ['Bearer quota-a'])
  })

  await check('路线里的语音服务来源优先承接语音请求', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: JSON.stringify({ dsLane: ['dsweb_' + a.data.id, apiId] }),
    })
    assert.deepEqual(put.data.dsLane.map((e) => e.id), ['dsweb_' + a.data.id, apiId])
    hits.length = 0
    const r = await call('/api/v1/proxy/v1/tools/asr', { method: 'POST', body: JSON.stringify({ audio: 'x' }) })
    assert.equal(r.status, 200)
    assert.ok(hits.some((h) => h.path === '/v1/tools/asr'), JSON.stringify(hits))
  })

  await check('语音列自己也能配来源（不依赖 DS 路线）', async () => {
    await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: JSON.stringify({ routes: { speech: [apiId] }, dsLane: [] }),
    })
    hits.length = 0
    const r = await call('/api/v1/proxy/v1/tools/asr', { method: 'POST', body: JSON.stringify({ audio: 'x' }) })
    assert.equal(r.status, 200)
    assert.ok(hits.some((h) => h.path === '/v1/tools/asr'), JSON.stringify(hits))
  })
} finally {
  server.kill()
  mock.close()
  await sleep(300)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
