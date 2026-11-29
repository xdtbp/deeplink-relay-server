/** 验证：服务端 Key 注入、SSE 逐块透传、客户端 Key 透传、上游 profile Key 覆盖 */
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
  return { status: res.status, data, text }
}

const main = async () => {
  const login = await call('/api/v1/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: PASSWORD, device: 'proxy-test' },
  })
  if (!login.data.token) throw new Error('login failed ' + login.text)
  token = login.data.token

  // 1. 服务端 Key 注入
  const models = await call('/api/v1/proxy/models')
  record(
    '服务端 API Key 注入',
    models.status === 200 && models.data.auth === 'Bearer server-key-123' && models.data.key === 'server-key-123',
    `status=${models.status} auth=${models.data.auth}`
  )

  // 2. SSE 逐块透传与耗时
  const started = Date.now()
  const res = await fetch(`${BASE}/api/v1/proxy/anthropic/v1/messages`, {
    method: 'POST',
    headers: { 'x-relay-token': token, 'content-type': 'application/json', accept: 'text/event-stream' },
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

  // 3. 客户端 Key 透传（无服务端 Key 的 profile）
  const upstreams = await call('/api/v1/upstreams')
  const created = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: `mock-${Date.now()}`, baseUrl: MOCK, isDefault: false },
  })
  record('创建指向假上游的 profile', created.status === 201, created.data.upstream?.id || created.text)

  if (created.status === 201) {
    const id = created.data.upstream.id
    const viaProfile = await call('/api/v1/proxy/models', {
      headers: { 'x-relay-upstream': id, authorization: 'Bearer client-key-123' },
    })
    // 没有 profile Key 时会回落到服务端全局 Key（这里是 server-key-123）
    record(
      'profile 无 Key 回落全局 Key',
      viaProfile.status === 200 && viaProfile.data.auth === 'Bearer server-key-123',
      `status=${viaProfile.status} auth=${viaProfile.data.auth}`
    )

    // 4. profile 自带 Key 时覆盖客户端
    await call(`/api/v1/upstreams/${id}`, { method: 'PATCH', body: { apiKey: 'profile-key-456' } })
    const viaKey = await call('/api/v1/proxy/models', {
      headers: { 'x-relay-upstream': id, authorization: 'Bearer client-key-123' },
    })
    record(
      'profile 自带 Key 覆盖客户端',
      viaKey.status === 200 && viaKey.data.auth === 'Bearer profile-key-456',
      `auth=${viaKey.data.auth}`
    )

    // 5. 未知 profile 拒绝
    const unknown = await call('/api/v1/proxy/models', { headers: { 'x-relay-upstream': 'nope' } })
    record('未知 profile 返回 400', unknown.status === 400, `status=${unknown.status}`)

    await call(`/api/v1/upstreams/${id}`, { method: 'DELETE' })
  }

  // 6. 无服务端 Key 的实例：客户端 Key 必须原样透传
  if (process.env.NO_KEY_BASE) {
    const alt = process.env.NO_KEY_BASE.replace(/\/+$/, '')
    const altLogin = await fetch(`${alt}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: PASSWORD, device: 'proxy-test-alt' }),
    }).then((r) => r.json())
    const altRes = await fetch(`${alt}/api/v1/proxy/models`, {
      headers: { 'x-relay-token': altLogin.token, authorization: 'Bearer client-key-123' },
    })
    const altBody = await altRes.json()
    record(
      '无服务端 Key 时透传客户端 Key',
      altRes.status === 200 && altBody.auth === 'Bearer client-key-123',
      `status=${altRes.status} auth=${altBody.auth}`
    )
  }

  // 7. 未授权
  const noauth = await fetch(`${BASE}/api/v1/proxy/models`)
  record('无令牌返回 401', noauth.status === 401, `status=${noauth.status}`)

  const failed = results.filter((x) => !x).length
  console.log(`\n合计 ${results.length} 项，失败 ${failed}`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error('CRASH', error)
  process.exit(1)
})
