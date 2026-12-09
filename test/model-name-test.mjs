/**
 * 模型命名统一：对外 DeepSeek-Flash / DeepSeek-Pro，发往官方上游映射为真实名，
 * 第三方模型名原样透传。
 *
 * 运行：node test/model-name-test.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { canonicalModel, upstreamModelName, MODEL_FLASH, MODEL_PRO, MODEL_CHAT } from '../src/upstream-model.mjs'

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

await check('别名统一到规范名', () => {
  for (const alias of ['deepseek-flash', 'DeepSeek-V4.1-Flash', 'DeepSeek-Flash']) {
    assert.equal(canonicalModel(alias), MODEL_FLASH, alias)
  }
  for (const alias of ['deepseek-chat', 'DeepSeek-Chat']) {
    assert.equal(canonicalModel(alias), MODEL_CHAT, alias)
  }
  for (const alias of ['deepseek-v4-pro', 'DeepSeek-Pro', 'deepseek-reasoner']) {
    assert.equal(canonicalModel(alias), MODEL_PRO, alias)
  }
  assert.equal(canonicalModel('gpt-4o-mini'), 'gpt-4o-mini')
})

await check('发往官方上游用真实名', () => {
  assert.equal(upstreamModelName(MODEL_FLASH, 'api'), 'deepseek-flash')
  assert.equal(upstreamModelName(MODEL_PRO, 'deepseek'), 'deepseek-v4-pro')
  assert.equal(upstreamModelName('DeepSeek-V4.1-Flash', 'api'), 'deepseek-flash')
})

await check('第三方模型原样透传', () => {
  assert.equal(upstreamModelName(MODEL_FLASH, 'thirdparty'), MODEL_FLASH)
  assert.equal(upstreamModelName('my-model', 'thirdparty'), 'my-model')
})

const received = []
const mock = http.createServer((req, res) => {
  let raw = ''
  req.on('data', (chunk) => { raw += chunk })
  req.on('end', () => {
    let parsed = {}
    try { parsed = JSON.parse(raw) } catch { parsed = {} }
    received.push({ path: req.url, model: parsed.model })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      id: 'mock', object: 'chat.completion', model: parsed.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }))
  })
})
const mockPort = await new Promise((resolve) => {
  mock.listen(0, '127.0.0.1', () => resolve(mock.address().port))
})

const dir = mkdtempSync(path.join(tmpdir(), 'relay-modelname-'))
const port = await new Promise((resolve) => {
  const srv = net.createServer()
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)) })
})
const base = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(port), RELAY_HOST: '127.0.0.1', RELAY_DATA_DIR: dir,
    RELAY_ADMIN_PASSWORD: 'model-name-123', RELAY_UPDATE_CHECK: '0',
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
      body: body ? JSON.stringify(body) : undefined,
    })
    const set = res.headers.getSetCookie?.() ?? []
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ')
    const text = await res.text()
    let data = null
    try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
  }

  await call('/web/login', { method: 'POST', auth: false, body: { username: 'admin', password: 'model-name-123' } })
  const tokenRes = await call('/web/tokens', { method: 'POST', body: { device: 'model-name' } })
  const token = tokenRes.data?.token
  assert.ok(token, '需要拿到令牌')

  const apiRes = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: 'Mock API', baseUrl: `http://127.0.0.1:${mockPort}`, apiKey: 'sk-test', kind: 'api' },
  })
  assert.ok(apiRes.data?.upstream?.id, JSON.stringify(apiRes.data).slice(0, 200))
  const api = apiRes.data.upstream.id
  const thirdRes = await call('/api/v1/upstreams', {
    method: 'POST',
    body: {
      name: 'Mock 第三方', baseUrl: `http://127.0.0.1:${mockPort}`, apiKey: 'sk-test',
      kind: 'thirdparty', models: ['gpt-4o-mini', 'gpt-4o'],
    },
  })
  assert.ok(thirdRes.data?.upstream?.id, JSON.stringify(thirdRes.data).slice(0, 200))
  const third = thirdRes.data.upstream.id

  const send = async (model) => {
    const r = await fetch(base + '/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }], max_tokens: 4 }),
    })
    return { status: r.status, text: await r.text() }
  }

  await check('官方上游 + 默认 → deepseek-flash', async () => {
    received.length = 0
    await call('/api/v1/upstreams/routes', { method: 'PUT', body: { routes: { chat: [{ id: api, model: '' }], files: [], search: [], speech: [] } } })
    const r = await send('默认')
    assert.equal(r.status, 200, r.text.slice(0, 120))
    assert.equal(received.at(-1)?.model, 'deepseek-flash')
  })

  await check('官方上游 + DeepSeek-Pro → deepseek-v4-pro', async () => {
    received.length = 0
    await call('/api/v1/upstreams/routes', { method: 'PUT', body: { routes: { chat: [{ id: api, model: MODEL_PRO }], files: [], search: [], speech: [] } } })
    const r = await send('DeepSeek-Pro')
    assert.equal(r.status, 200, r.text.slice(0, 120))
    assert.equal(received.at(-1)?.model, 'deepseek-v4-pro')
  })

  await check('旧写法 DeepSeek-V4.1-Flash 被归一', async () => {
    await call('/api/v1/upstreams/routes', { method: 'PUT', body: { routes: { chat: [{ id: api, model: 'DeepSeek-Flash' }], files: [], search: [], speech: [] } } })
    received.length = 0
    const r = await send('DeepSeek-V4.1-Flash')
    assert.equal(r.status, 200, r.text.slice(0, 120))
    assert.equal(received.at(-1)?.model, 'deepseek-flash')
  })

  await check('第三方只允许进入文字聊天列', async () => {
    const r = await call('/api/v1/upstreams/routes', {
      method: 'PUT',
      body: { routes: { chat: [{ id: third, model: '' }], files: [{ id: third }], search: [], speech: [{ id: third }] } },
    })
    assert.deepEqual(r.data.routes.files, [])
    assert.deepEqual(r.data.routes.speech, [])
    assert.equal(r.data.routes.chat.length, 1)
  })

  await check('第三方默认 → 配置的第一个模型', async () => {
    received.length = 0
    await call('/api/v1/upstreams/routes', { method: 'PUT', body: { routes: { chat: [{ id: third, model: '' }], files: [], search: [], speech: [] } } })
    const r = await send('默认')
    assert.equal(r.status, 200, r.text.slice(0, 120))
    assert.equal(received.at(-1)?.model, 'gpt-4o-mini')
  })

  await check('第三方显式模型原样透传', async () => {
    received.length = 0
    const r = await send('gpt-4o')
    assert.equal(r.status, 200, r.text.slice(0, 120))
    assert.equal(received.at(-1)?.model, 'gpt-4o')
  })

  await check('/v1/models 返回规范名', async () => {
    const r = await fetch(base + '/v1/models', { headers: { authorization: 'Bearer ' + token } })
    const data = await r.json()
    const ids = data.data.map((m) => m.id)
    assert.equal(ids[0], '默认')
    assert.ok(ids.includes('gpt-4o-mini'), ids.join(','))
    assert.ok(!ids.some((id) => /deepseek-chat|V4\.1/i.test(id)), ids.join(','))
  })

  await check('已配置但该列为空 → 明确报错不静默兜底', async () => {
    await call('/api/v1/upstreams/routes', { method: 'PUT', body: { routes: { chat: [{ id: api, model: '' }], files: [], search: [], speech: [] } } })
    const r = await send('默认')
    assert.equal(r.status, 200)
    const files = await fetch(base + '/v1/files', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a.txt' }),
    })
    const data = await files.json()
    assert.equal(files.status, 400)
    assert.equal(data.code, 'no_available_upstream')
  })

} finally {
  server.kill()
  mock.close()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
