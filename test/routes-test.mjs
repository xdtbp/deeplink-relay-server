/**
 * 能力链 / 第三方 API / DSH 余额刷新设置。
 *
 * 运行：node test/routes-test.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import net from 'node:net'
import path from 'node:path'

const dir = mkdtempSync(path.join(tmpdir(), 'relay-routes-'))
const port = await new Promise((resolve) => {
  const srv = net.createServer()
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
})
const base = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(port), RELAY_HOST: '127.0.0.1', RELAY_DATA_DIR: dir,
    RELAY_ADMIN_PASSWORD: 'routes-test-123', RELAY_UPDATE_CHECK: '0', RELAY_LOG_LEVEL: 'error',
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
  const call = async (p, { method = 'GET', body } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
        ...(method !== 'GET' ? { origin: base } : {}),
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

  await call('/web/login', { method: 'POST', body: { username: 'admin', password: 'routes-test-123' } })

  const dsh = await call('/api/v1/dsh/accounts', {
    method: 'POST',
    body: { name: '测试 DSH', token: 'fake-dsh-token' },
  })
  const dshId = dsh.data?.account?.id

  const api = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: '官方 API', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-test', kind: 'deepseek' },
  })
  const apiId = api.data?.upstream?.id

  const third = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: '第三方网关', baseUrl: 'https://api.example.com', apiKey: 'sk-third', kind: 'thirdparty' },
  })
  const thirdId = third.data?.upstream?.id

  await check('第三方 API 创建成功且 kind 正确', () => {
    assert.equal(third.status, 201)
    assert.equal(third.data.upstream.kind, 'thirdparty')
  })

  await check('默认能力链为空', async () => {
    const r = await call('/api/v1/upstreams/routes')
    assert.equal(r.status, 200)
    assert.deepEqual(r.data.routes, { chat: [], files: [], search: [], speech: [] })
    // 没配置过 DS 路线 → null（视为全部账号参与，兼容旧库）
    assert.equal(r.data.dsLane, null)
  })

  await check('保存四列顺序并回读', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: { routes: { chat: ['dsh:' + dshId, thirdId], files: [apiId], search: [thirdId, apiId], speech: ['dsh:' + dshId] } },
    })
    assert.equal(put.status, 200)
    assert.deepEqual(put.data.routes.chat.map((e) => e.id), ['dsh:' + dshId, thirdId])
    const get = await call('/api/v1/upstreams/routes')
    assert.deepEqual(get.data.routes.speech.map((e) => e.id), ['dsh:' + dshId])
  })

  await check('不存在的 id 被过滤', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: { routes: { chat: ['nope', thirdId], files: ['dsh:missing'] } },
    })
    assert.deepEqual(put.data.routes.chat.map((e) => e.id), [thirdId])
    assert.deepEqual(put.data.routes.files, [])
  })

  await check('文字聊天列：同一积木的不同模型可以多次放入', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: {
        routes: {
          chat: [{ id: apiId, model: 'DeepSeek-Flash' }, { id: apiId, model: 'DeepSeek-Pro' }],
        },
      },
    })
    assert.equal(put.status, 200)
    assert.deepEqual(put.data.routes.chat.map((e) => e.model), ['DeepSeek-Flash', 'DeepSeek-Pro'])
  })

  await check('文字聊天列：同一模型重复放入会被合并', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: {
        routes: {
          chat: [
            { id: apiId, model: 'DeepSeek-Flash' },
            { id: apiId, model: 'DeepSeek-Flash' },
            { id: apiId, model: 'deepseek-flash' },
            { id: apiId, model: '' }, // 空模型 = 默认模型 DeepSeek-Flash，同样合并
          ],
        },
      },
    })
    assert.equal(put.data.routes.chat.length, 1)
  })

  await check('其它三列每个积木只能出现一次', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: {
        routes: {
          files: [apiId, apiId],
          search: [{ id: apiId, model: 'DeepSeek-Pro' }, apiId],
          speech: ['dsh:' + dshId, 'dsh:' + dshId],
        },
      },
    })
    assert.deepEqual(put.data.routes.files, [{ id: apiId, model: '' }])
    // 非聊天列不谈模型，model 一律清空
    assert.deepEqual(put.data.routes.search, [{ id: apiId, model: '' }])
    assert.equal(put.data.routes.speech.length, 1)
  })

  await check('DS 账号不能进四列', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: { routes: { chat: ['dsweb', 'dsweb_fake', apiId] } },
    })
    assert.deepEqual(put.data.routes.chat.map((e) => e.id), [apiId])
  })

  await check('DS 路线：只收 DS 账号与语音来源，顺序原样保留', async () => {
    const put = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: { routes: {}, dsLane: [apiId, 'dsh:' + dshId, thirdId, 'nope', apiId] },
    })
    assert.equal(put.status, 200)
    // 第三方只有文字聊天 → 不进 DS 路线；重复与不存在的 id 被丢掉
    assert.deepEqual(put.data.dsLane.map((e) => e.id), [apiId, 'dsh:' + dshId])
  })

  await check('DS 路线可以被清空（空数组 = 不启用 DS）', async () => {
    const put = await call('/api/v1/upstreams/routes', { method: 'PUT', body: { dsLane: [] } })
    assert.deepEqual(put.data.dsLane, [])
    const get = await call('/api/v1/upstreams/routes')
    assert.deepEqual(get.data.dsLane, [])
  })

  await check('DSH 余额刷新设置可保存', async () => {
    const put = await call('/api/v1/dsh/refresh-settings', {
      method: 'PUT',
      body: { enabled: true, intervalSec: 600, afterCall: true },
    })
    assert.equal(put.status, 200)
    assert.equal(put.data.settings.enabled, true)
    assert.equal(put.data.settings.intervalSec, 600)
    const get = await call('/api/v1/dsh/refresh-settings')
    assert.equal(get.data.settings.afterCall, true)
  })

  await check('间隔低于 1 秒被夹到 1', async () => {
    const put = await call('/api/v1/dsh/refresh-settings', { method: 'PUT', body: { intervalSec: 0.4 } })
    assert.equal(put.data.settings.intervalSec, 1)
  })
} finally {
  server.kill()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
