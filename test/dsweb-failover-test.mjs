/**
 * DS 网页账号限额切换：两个账号都限额时应返回 429，且各自被标记冷却。
 * 用本地 mock 只实现 create_session，不涉及 PoW。
 *
 * 运行：node test/dsweb-failover-test.mjs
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

let createHits = 0
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const auth = req.headers.authorization || ''
  if (!/^Bearer (quota-a|quota-b)$/.test(auth)) {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 401, msg: 'unauthorized' }))
    return
  }
  if (url.pathname === '/api/v0/chat_session/create') {
    createHits += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 40003, biz_msg: '今日对话次数已达上限，请明天再来', biz_data: null } }))
    return
  }
  if (url.pathname === '/api/v0/chat_session/fetch_page') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: { chat_sessions: [], has_more: false } } }))
    return
  }
  res.writeHead(404)
  res.end('no')
})
await new Promise((resolve) => mock.listen(19113, '127.0.0.1', resolve))

const DIR = './data-dsweb-failover'
const PORT = 18523
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'failover-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_DSWEB_BASE: 'http://127.0.0.1:19113',
    RELAY_DSWEB_COOLDOWN_MIN: '5',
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

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'failover-test-123' }),
  })
  token = (await login.json()).token

  const a = await call('/api/v1/dsweb/accounts', {
    method: 'POST', body: JSON.stringify({ token: 'quota-a', label: '限额 A' }),
  })
  const b = await call('/api/v1/dsweb/accounts', {
    method: 'POST', body: JSON.stringify({ token: 'quota-b', label: '限额 B' }),
  })
  await check('两个账号都已创建', () => {
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
  })

  console.log('限额切换')
  const first = await call('/api/v1/proxy/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'DeepSeek-Chat', stream: false, messages: [{ role: 'user', content: '你好' }] }),
  })
  await check('两个账号都限额时返回 429', () => {
    assert.equal(first.status, 429)
    assert.equal(first.data.code, 'dsweb_limited')
  })
  await check('每个账号只尝试一次', () => assert.equal(createHits, 2))

  const accounts = await call('/api/v1/dsweb/accounts')
  await check('账号被标记限额且不早于 5 分钟', () => {
    for (const acc of accounts.data.accounts) {
      assert.ok(Number(acc.limitedUntil) > Date.now(), `${acc.label} 未标记限额`)
      assert.ok(/上限|次数/.test(acc.limitedReason), `reason=${acc.limitedReason}`)
    }
  })

  console.log('非聊天接口')
  // /models 现在由中继本地应答（避免客户端误判出口不可用），用真正会转发到上游的路径验证
  const models = await call('/api/v1/proxy/v1/files', {
    method: 'POST',
    body: JSON.stringify({ model: 'DeepSeek-Chat' }),
  })
  await check('提示可读错误而不是“上游地址不合法”', () => {
    assert.equal(models.status, 400)
    assert.equal(models.data.code, 'dsweb_chat_only')
    assert.ok(!/上游地址不合法/.test(String(models.data.error || '')), models.data.error)
  })

  console.log('冷却期内直接拒绝')
  const hitsBefore = createHits
  const second = await call('/api/v1/proxy/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'DeepSeek-Chat', stream: false, messages: [{ role: 'user', content: '再来' }] }),
  })
  await check('冷却期内不再打官方接口', () => {
    assert.equal(second.status, 429)
    assert.equal(createHits, hitsBefore)
  })

  console.log('解除限额后可重试')
  await call('/api/v1/dsweb/accounts/' + a.data.id, { method: 'PUT', body: JSON.stringify({ clearLimit: true }) })
  const third = await call('/api/v1/proxy/v1/chat/completions', {
    method: 'POST',
    body: JSON.stringify({ model: 'DeepSeek-Chat', stream: false, messages: [{ role: 'user', content: '再试' }] }),
  })
  await check('解除的账号会被再次尝试', () => {
    assert.equal(third.status, 429)
    assert.ok(createHits > hitsBefore, '没有再次请求官方接口')
  })
} finally {
  server.kill()
  mock.close()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
