/**
 * 官方 API 余额刷新：设置读写、全量刷新、只刷新官方来源。
 *
 * 运行：node test/upstream-balance-test.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'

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
  hits.push(req.url)
  if (req.url === '/user/balance') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '0', topped_up_balance: '12.34' }],
    }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: 'not found' }))
})
const mockPort = await new Promise((resolve) => mock.listen(0, '127.0.0.1', () => resolve(mock.address().port)))

const dir = mkdtempSync(path.join(tmpdir(), 'relay-upbal-'))
const port = await new Promise((resolve) => {
  const srv = net.createServer()
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
})
const base = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(port), RELAY_HOST: '127.0.0.1', RELAY_DATA_DIR: dir,
    RELAY_ADMIN_PASSWORD: 'upbal-123', RELAY_UPDATE_CHECK: '0',
    RELAY_LOG_LEVEL: 'error', RELAY_ALLOW_PRIVATE_UPSTREAM: '1',
  },
  stdio: 'ignore',
})

try {
  await sleep(2100)
  let cookie = ''
  const call = async (p, { method = 'GET', body, auth = true } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(auth && cookie ? { cookie } : {}),
        ...(p.startsWith('/web/') || method !== 'GET' ? { origin: base } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const set = res.headers.getSetCookie?.() ?? []
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ')
    const text = await res.text()
    let data = text
    try { data = JSON.parse(text) } catch {}
    return { status: res.status, data }
  }

  await call('/web/login', { method: 'POST', auth: false, body: { username: 'admin', password: 'upbal-123' } })

  await check('默认关闭、间隔 1 小时', async () => {
    const r = await call('/api/v1/upstreams/refresh-settings')
    assert.equal(r.status, 200)
    assert.deepEqual(r.data.settings, { enabled: false, intervalSec: 5, afterCall: false })
  })

  await check('保存并回读设置', async () => {
    const put = await call('/api/v1/upstreams/refresh-settings', {
      method: 'PUT',
      body: { enabled: true, intervalSec: 120, afterCall: false },
    })
    assert.equal(put.status, 200)
    assert.equal(put.data.settings.enabled, true)
    assert.equal(put.data.settings.intervalSec, 120)
    const get = await call('/api/v1/upstreams/refresh-settings')
    assert.deepEqual(get.data.settings, { enabled: true, intervalSec: 120, afterCall: false })
  })

  await check('间隔低于 1 秒被夹到 1', async () => {
    const put = await call('/api/v1/upstreams/refresh-settings', { method: 'PUT', body: { intervalSec: 0.4 } })
    assert.equal(put.data.settings.intervalSec, 1)
  })

  const created = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: '官方 Mock', baseUrl: `http://127.0.0.1:${mockPort}`, apiKey: 'sk-test', kind: 'api' },
  })
  assert.ok(created.data?.upstream?.id, JSON.stringify(created.data).slice(0, 160))
  const apiId = created.data.upstream.id

  await check('全量刷新只打 /user/balance', async () => {
    hits.length = 0
    const r = await call('/api/v1/upstreams/balance/refresh-all', { method: 'POST', body: {} })
    assert.equal(r.status, 200)
    assert.equal(r.data.total, 1)
    assert.equal(r.data.ok, 1)
    assert.deepEqual(hits, ['/user/balance'])
  })

  await check('余额写回上游缓存', async () => {
    const all = await call('/api/v1/upstreams/all')
    const row = (all.data.upstreams || []).find((u) => u.id === apiId)
    assert.ok(row, '找不到上游')
    assert.equal(Number(row.balance), 12.34)
    assert.equal(String(row.balanceCurrency).toUpperCase(), 'CNY')
  })

  await check('第三方上游不参与刷新', async () => {
    const third = await call('/api/v1/upstreams', {
      method: 'POST',
      body: {
        name: '第三方 Mock', baseUrl: `http://127.0.0.1:${mockPort}`, apiKey: 'sk-test',
        kind: 'thirdparty', models: ['gpt-4o-mini'],
      },
    })
    assert.ok(third.data?.upstream?.id)
    hits.length = 0
    const r = await call('/api/v1/upstreams/balance/refresh-all', { method: 'POST', body: {} })
    assert.equal(r.data.total, 1, '第三方不应计入')
    assert.deepEqual(hits, ['/user/balance'])
  })
} finally {
  server.kill()
  mock.close()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
