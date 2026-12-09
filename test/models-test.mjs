/**
 * 模型列表本地应答：客户端用 GET /models 测试出口，只有 DS 网页账号时也必须 200。
 *
 * 运行：node test/models-test.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import net from 'node:net'
import path from 'node:path'

const dir = mkdtempSync(path.join(tmpdir(), 'relay-models-'))
const port = await new Promise((resolve) => {
  const srv = net.createServer()
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
})
const base = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(port), RELAY_HOST: '127.0.0.1', RELAY_DATA_DIR: dir,
    RELAY_ADMIN_PASSWORD: 'models-test-123', RELAY_UPDATE_CHECK: '0', RELAY_LOG_LEVEL: 'error',
  },
  stdio: 'ignore',
})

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

try {
  await sleep(2000)
  let cookie = ''
  const call = async (p, { method = 'GET', body, auth = true } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(auth && cookie ? { cookie } : {}),
        ...(p.startsWith('/web/') ? { origin: base } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const set = res.headers.getSetCookie?.() ?? []
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ')
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }

  await call('/web/login', {
    method: 'POST',
    auth: false,
    body: { username: 'admin', password: 'models-test-123' },
  })
  const tokenRes = await call('/web/tokens', { method: 'POST', body: { device: 'models-test' } })
  const token = tokenRes.data?.token

  for (const p of ['/models', '/v1/models', '/api/v1/proxy/v1/models', '/api/v1/proxy/models']) {
    await check(`GET ${p} 本地返回模型列表`, async () => {
      const r = await fetch(base + p, { headers: { authorization: 'Bearer ' + token } })
      assert.equal(r.status, 200)
      const data = await r.json()
      assert.equal(data.object, 'list')
      assert.equal(data.data[0].id, '默认')
    })
  }

  await check('未认证仍然 401', async () => {
    const r = await fetch(base + '/v1/models')
    assert.equal(r.status, 401)
  })
} finally {
  server.kill()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
