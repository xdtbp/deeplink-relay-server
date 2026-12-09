/**
 * 运维接口：展示身份、连通性检测、备份策略/手动备份/重命名、多用户入口已下线。
 *
 * 运行：node test/ops-test.mjs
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
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'gpt-4o' }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})
const MOCK_PORT = 19115
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const DIR = './data-ops'
const PORT = 18525
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'ops-test-123',
    RELAY_UPDATE_CHECK: '0',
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

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'ops-test-123' }),
  })
  token = (await login.json()).token

  const api = await call('/api/v1/upstreams', {
    method: 'POST',
    body: JSON.stringify({ name: '探活 API', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'sk-x', kind: 'thirdparty', models: ['gpt-4o'] }),
  })
  const apiId = api.data?.upstream?.id
  await check('上游已创建', () => assert.ok(apiId, JSON.stringify(api.data)))

  await check('多用户管理接口已下线', async () => {
    const r = await call('/api/v1/users')
    assert.equal(r.status, 404)
  })

  await check('展示身份：默认本地，可保存名称与头像', async () => {
    const before = await call('/api/v1/identity')
    assert.equal(before.status, 200)
    assert.ok(before.data.options.some((o) => o.value === 'local'))
    const put = await call('/api/v1/identity', {
      method: 'PUT',
      body: JSON.stringify({ source: 'local', name: '老王', avatar: 'https://example.com/a.png' }),
    })
    assert.equal(put.data.identity.name, '老王')
    assert.equal(put.data.identity.avatar, 'https://example.com/a.png')
    const me = await call('/api/v1/auth/me')
    assert.equal(me.data.user.displayName, '老王')
    const info = await fetch(`${BASE}/api/v1/relay/info`, { headers: { 'x-relay-token': token } })
    const payload = await info.json()
    assert.equal(payload.displayName, '老王')
    assert.equal(payload.avatar, 'https://example.com/a.png')
  })

  await check('连通性检测：单个可通过 /models 探活', async () => {
    const r = await call('/api/v1/upstreams/probe', { method: 'POST', body: JSON.stringify({ id: apiId }) })
    assert.equal(r.status, 200)
    assert.equal(r.data.result.ok, true, JSON.stringify(r.data))
    assert.ok(r.data.result.ms >= 0)
  })

  await check('连通性检测：一键全部返回每个来源的结果', async () => {
    const r = await call('/api/v1/upstreams/probe-all', { method: 'POST', body: '{}' })
    assert.equal(r.status, 200)
    assert.ok(Array.isArray(r.data.results))
    assert.ok(r.data.results.some((item) => item.id === apiId && item.ok))
  })

  await check('手动备份：标记为 manual 且不被自动清理', async () => {
    const created = await call('/api/v1/backups', { method: 'POST', body: JSON.stringify({ label: '上线前' }) })
    assert.equal(created.status, 201)
    assert.equal(created.data.backup.manual, true)
    assert.equal(created.data.backup.label, '上线前')
    const list = await call('/api/v1/backups')
    const item = list.data.backups.find((b) => b.name === created.data.backup.name)
    assert.ok(item && item.manual, JSON.stringify(list.data.backups))
    const policy = list.data.policy
    assert.equal(typeof policy.intervalHours, 'number')
    assert.equal(typeof policy.keep, 'number')
  })

  await check('备份重命名只改显示名', async () => {
    const list = await call('/api/v1/backups')
    const target = list.data.backups[0]
    const r = await call('/api/v1/backups/' + encodeURIComponent(target.name), {
      method: 'PATCH',
      body: JSON.stringify({ label: '周末快照' }),
    })
    assert.equal(r.status, 200)
    assert.equal(r.data.backup.label, '周末快照')
    const again = await call('/api/v1/backups')
    assert.equal(again.data.backups.find((b) => b.name === target.name).label, '周末快照')
  })

  await check('自动备份策略可自定义并持久化', async () => {
    const put = await call('/api/v1/backups/policy', {
      method: 'PUT',
      body: JSON.stringify({ enabled: true, intervalHours: 6, keep: 3 }),
    })
    assert.equal(put.data.policy.intervalHours, 6)
    assert.equal(put.data.policy.keep, 3)
    const get = await call('/api/v1/backups/policy')
    assert.equal(get.data.policy.enabled, true)
    assert.equal(get.data.policy.keep, 3)
    // 越界值被夹住
    const clamp = await call('/api/v1/backups/policy', { method: 'PUT', body: JSON.stringify({ intervalHours: 0, keep: 9999 }) })
    assert.equal(clamp.data.policy.intervalHours, 6)
    assert.equal(clamp.data.policy.keep, 365)
  })

  await check('恢复接口：不存在的备份返回 404（不会误重启）', async () => {
    const r = await call('/api/v1/backups/manual-nope.db/restore', { method: 'POST', body: '{}' })
    assert.equal(r.status, 404)
  })
} finally {
  server.kill()
  mock.close()
  await sleep(400)
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
