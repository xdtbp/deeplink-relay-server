/**
 * 代理链路测试（v2.17 契约）。
 *
 * v2.17 起的两个行为变化：
 *  1. GET /api/v1/proxy/models 由中继本地应答（不再透传上游，见 src/routes.mjs 本地模型列表）
 *  2. 未知模型固定报错（model_not_found），不能再靠透传任意模型探测上游
 * 因此本测试改为：本地模型列表 + 未授权 + 未知模型报错 + 用「带模型目录的第三方 profile」
 * 覆盖 SSE 逐块透传、服务端 Key 注入、PATCH apiKey/baseUrl/enabled 生效与未知 profile 拒绝。
 *
 * 前置：外部实例（BASE），且实例配置 RELAY_UPSTREAM=MOCK、RELAY_UPSTREAM_KEY=server-key-123、
 *       RELAY_ALLOW_PRIVATE_UPSTREAM=1；MOCK 指向本地 mock 上游（test/mock-upstream.mjs）。
 * 用法：BASE=http://127.0.0.1:18444 MOCK=http://127.0.0.1:19090 RELAY_PASSWORD=... node test/proxy-test.mjs
 */
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'

const BASE = (process.env.BASE || 'http://127.0.0.1:18444').replace(/\/+$/, '')
const MOCK = (process.env.MOCK || 'http://127.0.0.1:19090').replace(/\/+$/, '')
const PASSWORD = process.env.RELAY_PASSWORD || 'smoke-test-123'

let token = ''
const results = []
const record = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}
const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const init = { method, headers: { ...headers, 'x-relay-token': token } }
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}${path}`, init)
  const text = await res.text()
  let data = {}
  try {
    data = JSON.parse(text)
  } catch {
    data = { text }
  }
  return { status: res.status, data, text, headers: res.headers }
}
// 通过指定 profile 发起一次流式聊天（thirdparty + models:['mock'] 才允许）
const chat = async (upstreamId) => {
  const res = await fetch(`${BASE}/api/v1/proxy/anthropic/v1/messages`, {
    method: 'POST',
    headers: {
      'x-relay-token': token,
      ...(upstreamId ? { 'x-relay-upstream': upstreamId } : {}),
      'content-type': 'application/json',
      accept: 'text/event-stream',
    },
    body: JSON.stringify({ model: 'mock', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
  })
  const text = await res.text()
  return { status: res.status, contentType: res.headers.get('content-type') || '', text }
}
// mock-upstream 的 /last 返回上一条业务请求（含中继实际发出的 Authorization）
const lastUpstreamRequest = async () => {
  await sleep(100)
  return fetch(`${MOCK}/last`).then((r) => r.json())
}

const main = async () => {
  const login = await call('/api/v1/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: PASSWORD, device: 'proxy-test' },
  })
  if (!login.data.token) throw new Error('login failed ' + login.text)
  token = login.data.token

  // 1. 本地模型列表（v2.17：不再透传上游 /models）
  const models = await call('/api/v1/proxy/models')
  record(
    '本地模型列表（v2.17 本地应答）',
    models.status === 200 && models.data.object === 'list' && Array.isArray(models.data.data) && models.data.data.length >= 1,
    `status=${models.status} models=${models.data.data?.length}`
  )

  // 2. 未授权
  const noauth = await fetch(`${BASE}/api/v1/proxy/models`)
  record('无令牌返回 401', noauth.status === 401, `status=${noauth.status}`)

  // 3. 未知模型固定报错（v2.17「未知模型报错固定开启」）
  const unknownModel = await call('/api/v1/proxy/anthropic/v1/messages', {
    method: 'POST',
    body: { model: 'mock', stream: true, messages: [{ role: 'user', content: 'hi' }] },
  })
  record(
    '未知模型返回 400 model_not_found',
    unknownModel.status === 400 && unknownModel.data.code === 'model_not_found',
    `status=${unknownModel.status} code=${unknownModel.data.code}`
  )

  // 4. 创建指向假上游的第三方 profile（带模型目录，v2.17 才能承接 chat）
  const created = await call('/api/v1/upstreams', {
    method: 'POST',
    body: {
      name: `mock-${Date.now()}`,
      baseUrl: MOCK,
      kind: 'thirdparty',
      models: ['mock'],
      protocol: 'anthropic',
      isDefault: false,
    },
  })
  const id = created.data.upstream?.id
  record('创建带模型目录的第三方 profile', created.status === 201 && Boolean(id), created.status === 201 ? id : created.text)

  if (id) {
    // 5. SSE 逐块透传
    const started = Date.now()
    const res = await fetch(`${BASE}/api/v1/proxy/anthropic/v1/messages`, {
      method: 'POST',
      headers: {
        'x-relay-token': token,
        'x-relay-upstream': id,
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify({ model: 'mock', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    })
    const contentType = res.headers.get('content-type') || ''
    const reader = res.body.getReader()
    const chunks = []
    let firstAt = 0
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!firstAt) firstAt = Date.now()
      const text = decoder.decode(value, { stream: true })
      buffer += text
      chunks.push(text)
    }
    const elapsed = Date.now() - started
    record(
      'SSE 头部与分块',
      res.status === 200 && contentType.includes('text/event-stream') && chunks.length >= 2,
      `status=${res.status} chunks=${chunks.length} first=${firstAt - started}ms total=${elapsed}ms`
    )
    record('SSE 内容完整', buffer.includes('你好') && buffer.includes('message_stop'), `${buffer.length} 字节`)

    // 6. 服务端 Key 注入（profile 无 Key 时用全局 Key）
    const seen1 = await lastUpstreamRequest()
    record(
      '服务端 Key 注入',
      seen1.headers?.authorization === 'Bearer server-key-123',
      `auth=${seen1.headers?.authorization} url=${seen1.url}`
    )

    // 7. PATCH apiKey 生效（B1 回归：曾被 routes.mjs 旧 upSingle 块遮蔽而静默失效）
    const patchedKey = await call(`/api/v1/upstreams/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { apiKey: 'profile-key-456' },
    })
    const sse2 = await chat(id)
    const seen2 = await lastUpstreamRequest()
    record(
      'PATCH apiKey 生效',
      patchedKey.status === 200 && sse2.status === 200 && seen2.headers?.authorization === 'Bearer profile-key-456',
      `patch=${patchedKey.status} auth=${seen2.headers?.authorization}`
    )

    // 8. PATCH enabled 生效（WebUI 启停开关）
    await call(`/api/v1/upstreams/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: false } })
    const disabledUse = await chat(id)
    await call(`/api/v1/upstreams/${encodeURIComponent(id)}`, { method: 'PATCH', body: { enabled: true } })
    const enabledUse = await chat(id)
    record(
      'PATCH enabled 停用/启用生效',
      disabledUse.status === 400 && enabledUse.status === 200,
      `disabled=${disabledUse.status} enabled=${enabledUse.status}`
    )

    // 9. PATCH baseUrl 生效（B1 回归）：指向另一台本地服务并确认请求真的打过去
    const hits = []
    const second = http.createServer((req, res) => {
      hits.push(req.url)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('event: message_stop\ndata: {}\n\n')
    })
    await new Promise((resolve) => second.listen(0, '127.0.0.1', resolve))
    const secondUrl = `http://127.0.0.1:${second.address().port}`
    try {
      const patchedBase = await call(`/api/v1/upstreams/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: { baseUrl: secondUrl },
      })
      const viaSecond = await chat(id)
      record(
        'PATCH baseUrl 生效',
        patchedBase.status === 200 &&
          String(patchedBase.data.upstream?.baseUrl ?? '').replace(/\/+$/, '') === secondUrl &&
          viaSecond.status === 200 &&
          hits.length >= 1,
        `patch=${patchedBase.status} base=${patchedBase.data.upstream?.baseUrl} status=${viaSecond.status} hits=${hits.length}`
      )
    } finally {
      await new Promise((resolve) => second.close(resolve))
    }

    // 10. 未知 profile 拒绝
    const unknown = await chat('nope')
    record('未知 profile 返回 400', unknown.status === 400, `status=${unknown.status}`)

    await call(`/api/v1/upstreams/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  // 11. 无服务端 Key 的实例：客户端 Key 必须原样透传（可选，需提供 NO_KEY_BASE）
  if (process.env.NO_KEY_BASE) {
    const alt = process.env.NO_KEY_BASE.replace(/\/+$/, '')
    const altLogin = await fetch(`${alt}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD, device: 'proxy-test-alt' }),
    }).then((r) => r.json())
    const altRes = await fetch(`${alt}/api/v1/upstreams`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-relay-token': altLogin.token },
      body: JSON.stringify({ name: 'alt-mock', baseUrl: MOCK, kind: 'thirdparty', models: ['mock'], protocol: 'anthropic' }),
    }).then((r) => r.json())
    const altRes2 = await fetch(`${alt}/api/v1/proxy/anthropic/v1/messages`, {
      method: 'POST',
      headers: {
        'x-relay-token': altLogin.token,
        'x-relay-upstream': altRes.upstream?.id,
        'content-type': 'application/json',
        authorization: 'Bearer client-key-123',
      },
      body: JSON.stringify({ model: 'mock', messages: [{ role: 'user', content: 'hi' }] }),
    })
    const seen = await lastUpstreamRequest()
    record(
      '无服务端 Key 时透传客户端 Key',
      altRes2.status === 200 && seen.headers?.authorization === 'Bearer client-key-123',
      `status=${altRes2.status} auth=${seen.headers?.authorization}`
    )
  }

  const failed = results.filter((x) => !x).length
  console.log(`\n合计 ${results.length} 项，失败 ${failed}`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error('CRASH', error)
  process.exit(1)
})
