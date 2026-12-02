/**
 * 契约冒烟测试：模拟两个客户端（relay.ts / relaySync.ts）实际会走的调用。
 * 用法：BASE=http://127.0.0.1:18443 PASSWORD=... node test/smoke.mjs
 */
const BASE = (process.env.BASE || 'http://127.0.0.1:18443').replace(/\/+$/, '')
const USERNAME = process.env.RELAY_USER || 'admin'
const PASSWORD = process.env.RELAY_PASSWORD || ''

const results = []
let token = ''
let cookie = ''

const record = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}

const call = async (path, { method = 'GET', body, headers = {}, raw = false, auth = true } = {}) => {
  const init = { method, headers: { ...headers } }
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  if (auth && token) init.headers['x-relay-token'] = token
  if (cookie) init.headers.cookie = cookie
  const response = await fetch(`${BASE}${path}`, init)
  const setCookie = response.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  if (raw) return { status: response.status, headers: response.headers, text: await response.text() }
  const text = await response.text()
  let data = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { text }
  }
  return { status: response.status, headers: response.headers, data }
}

const expect = async (name, fn) => {
  try {
    const detail = await fn()
    record(name, true, detail)
  } catch (error) {
    record(name, false, error.message)
  }
}

const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}

const main = async () => {
  await expect('healthz', async () => {
    const r = await call('/healthz', { auth: false })
    assert(r.status === 200 && r.data.ok === true, `status=${r.status}`)
    return `v${r.data.version}`
  })

  await expect('relay/info 能力声明', async () => {
    const r = await call('/api/v1/relay/info', { auth: false })
    assert(r.status === 200, `status=${r.status}`)
    assert(r.data.capabilities.sync && r.data.capabilities.dsh && r.data.capabilities.proxy, '缺少能力')
    return r.data.name
  })

  await expect('登录并拿到令牌', async () => {
    const r = await call('/api/v1/auth/login', {
      method: 'POST',
      auth: false,
      body: { username: USERNAME, password: PASSWORD, device: 'smoke' },
    })
    assert(r.status === 200 && r.data.token, `status=${r.status} ${JSON.stringify(r.data)}`)
    token = r.data.token
    return `${r.data.user.username}${r.data.user.isAdmin ? ' (admin)' : ''}`
  })

  await expect('auth/me', async () => {
    const r = await call('/api/v1/auth/me')
    assert(r.status === 200 && r.data.user.username === USERNAME, `status=${r.status}`)
    return `token ${r.data.token.prefix}…`
  })

  await expect('sync/state 初始为空', async () => {
    const r = await call('/api/v1/sync/state')
    assert(r.status === 200 && typeof r.data.sessions === 'number', `status=${r.status}`)
    return `sessions=${r.data.sessions} cursor=${r.data.cursor}`
  })

  const sid = `smoke-${Date.now()}`
  await expect('PUT 新会话 baseRev=0', async () => {
    const r = await call(`/api/v1/sync/sessions/${encodeURIComponent(sid)}`, {
      method: 'PUT',
      body: {
        baseRev: 0,
        updatedAt: Date.now(),
        deleted: false,
        payload: { id: sid, title: '冒烟测试', updatedAt: Date.now(), messages: [{ role: 'user', content: 'hi' }] },
      },
    })
    assert(r.status === 200 && r.data.rev === 1, `status=${r.status} ${JSON.stringify(r.data)}`)
    return `rev=${r.data.rev}`
  })

  await expect('GET 会话 payload 原样返回', async () => {
    const r = await call(`/api/v1/sync/sessions/${encodeURIComponent(sid)}`)
    assert(r.status === 200 && r.data.payload.title === '冒烟测试', 'payload 不一致')
    return `rev=${r.data.rev}`
  })

  await expect('旧 baseRev 写入返回 409 + current', async () => {
    const r = await call(`/api/v1/sync/sessions/${encodeURIComponent(sid)}`, {
      method: 'PUT',
      body: { baseRev: 0, updatedAt: Date.now(), deleted: false, payload: { title: '冲突' } },
    })
    assert(r.status === 409 && r.data.current && r.data.current.rev === 1, `status=${r.status}`)
    return 'conflict ok'
  })

  await expect('新 baseRev 写入成功', async () => {
    const r = await call(`/api/v1/sync/sessions/${encodeURIComponent(sid)}`, {
      method: 'PUT',
      body: { baseRev: 1, updatedAt: Date.now(), deleted: false, payload: { title: '第二版' } },
    })
    assert(r.status === 200 && r.data.rev === 2, `status=${r.status}`)
    return `rev=${r.data.rev}`
  })

  await expect('changes 增量与游标', async () => {
    const r = await call('/api/v1/sync/changes?since=0')
    assert(r.status === 200 && Array.isArray(r.data.changes), `status=${r.status}`)
    assert(r.data.changes.length >= 2, `changes=${r.data.changes.length}`)
    return `changes=${r.data.changes.length} cursor=${r.data.cursor}`
  })

  const s2 = `${sid}-b`
  const s3 = `${sid}-c`
  await expect('batch 批量推送（含冲突项）', async () => {
    const r = await call('/api/v1/sync/batch', {
      method: 'POST',
      body: {
        items: [
          { id: s2, baseRev: 0, updatedAt: Date.now(), deleted: false, payload: { title: 'B' } },
          { id: s3, baseRev: 0, updatedAt: Date.now(), deleted: false, payload: { title: 'C' } },
          { id: sid, baseRev: 0, updatedAt: Date.now(), deleted: false, payload: { title: 'stale' } },
        ],
      },
    })
    assert(r.status === 200 && r.data.results.length === 3, `status=${r.status}`)
    const conflict = r.data.results.find((item) => item.id === sid)
    assert(conflict && conflict.ok === false && conflict.error === 'conflict', '冲突项未识别')
    return `results=${r.data.results.filter((x) => x.ok).length} ok`
  })

  await expect('sessions 列表', async () => {
    const r = await call('/api/v1/sync/sessions?limit=10')
    assert(r.status === 200 && r.data.sessions.length >= 3, `count=${r.data.sessions.length}`)
    return `${r.data.sessions.length} 条`
  })

  await expect('DELETE 生成 tombstone', async () => {
    const r = await call(`/api/v1/sync/sessions/${encodeURIComponent(s3)}`, {
      method: 'DELETE',
      body: { baseRev: 1 },
    })
    assert(r.status === 200 && r.data.rev === 2, `status=${r.status}`)
    const check = await call(`/api/v1/sync/sessions/${encodeURIComponent(s3)}`)
    assert(check.data.deleted === true && check.data.payload === null, 'tombstone 不正确')
    return `rev=${r.data.rev}`
  })

  await expect('sync/ack 记录设备游标', async () => {
    const state = await call('/api/v1/sync/state')
    const r = await call('/api/v1/sync/ack', { method: 'POST', body: { cursor: state.data.cursor } })
    assert(r.status === 200 && r.data.ok, `status=${r.status}`)
    return `cursor=${state.data.cursor}`
  })

  await expect('代理路径白名单', async () => {
    const r = await call('/api/v1/proxy/evil/path')
    assert(r.status === 403 && r.data.code === 'path_not_allowed', `status=${r.status}`)
    return '403'
  })

  await expect('代理透传上游（无 Key 预期 401）', async () => {
    const r = await call('/api/v1/proxy/models')
    assert([401, 403, 502].includes(r.status), `status=${r.status}`)
    return `status=${r.status}`
  })

  let upstreamId = ''
  await expect('上游列表含环境变量兜底', async () => {
    const r = await call('/api/v1/upstreams')
    assert(r.status === 200 && r.data.env && r.data.env.baseUrl, `status=${r.status}`)
    return r.data.env.baseUrl
  })

  await expect('拒绝内网上游（SSRF）', async () => {
    const r = await call('/api/v1/upstreams', {
      method: 'POST',
      body: { name: '内网测试', baseUrl: 'http://127.0.0.1:1' },
    })
    assert(r.status === 400, `status=${r.status}`)
    return r.data.code || r.data.error
  })

  await expect('创建上游', async () => {
    const r = await call('/api/v1/upstreams', {
      method: 'POST',
      body: { name: `官方-${Date.now()}`, baseUrl: 'https://api.deepseek.com', isDefault: false },
    })
    assert(r.status === 201 && r.data.upstream.id, `status=${r.status} ${JSON.stringify(r.data)}`)
    upstreamId = r.data.upstream.id
    return upstreamId
  })

  await expect('测试上游连通性', async () => {
    const r = await call(`/api/v1/upstreams/${encodeURIComponent(upstreamId)}/test`, {
      method: 'POST',
      body: {},
    })
    assert(r.status === 200 && typeof r.data.ok === 'boolean', `status=${r.status}`)
    return `ok=${r.data.ok} status=${r.data.status}`
  })

  await expect('设为默认上游', async () => {
    const r = await call(`/api/v1/upstreams/${encodeURIComponent(upstreamId)}`, {
      method: 'PATCH',
      body: { isDefault: true },
    })
    assert(r.status === 200 && r.data.upstream.isDefault === true, `status=${r.status}`)
    return 'default'
  })

  await expect('删除上游并回落到兜底', async () => {
    const r = await call(`/api/v1/upstreams/${encodeURIComponent(upstreamId)}`, { method: 'DELETE' })
    assert(r.status === 200, `status=${r.status}`)
    const list = await call('/api/v1/upstreams')
    assert(list.data.upstreams.length === 0, '仍有上游')
    return 'ok'
  })

  await expect('DSH 账号列表为空', async () => {
    const r = await call('/api/v1/dsh/accounts')
    assert(r.status === 200 && Array.isArray(r.data.accounts), `status=${r.status}`)
    return `${r.data.accounts.length} 个`
  })

  await expect('管理员用户列表', async () => {
    const r = await call('/api/v1/users')
    assert(r.status === 200 && r.data.users.length >= 1, `status=${r.status}`)
    return `${r.data.users.length} 个`
  })

  await expect('非管理员不能读写上游（RBAC）', async () => {
    const adminToken = token
    const username = `viewer${String(Date.now()).slice(-8)}`
    const created = await call('/api/v1/users', {
      method: 'POST',
      body: { username, password: 'viewer-pass-123' },
    })
    assert(created.status === 201, `create status=${created.status}`)
    const loginViewer = await call('/api/v1/auth/login', {
      method: 'POST',
      auth: false,
      body: { username, password: 'viewer-pass-123', device: 'viewer' },
    })
    assert(loginViewer.status === 200 && loginViewer.data.token, 'viewer login failed')
    token = loginViewer.data.token
    const read = await call('/api/v1/upstreams')
    const write = await call('/api/v1/upstreams', {
      method: 'POST',
      body: { name: 'viewer-try', baseUrl: 'https://api.deepseek.com' },
    })
    token = adminToken
    await call(`/api/v1/users/${encodeURIComponent(created.data.user.id)}`, { method: 'DELETE' })
    assert(read.status === 403, `read status=${read.status}`)
    assert(write.status === 403 && write.data.code === 'forbidden', `write status=${write.status}`)
    return 'read 403 / write 403'
  })

  await expect('WebUI 生成令牌', async () => {
    cookie = ''
    await call('/web/login', {
      method: 'POST',
      auth: false,
      body: { username: USERNAME, password: PASSWORD },
    })
    const saved = token
    token = ''
    try {
      const r = await call('/web/tokens', {
        method: 'POST',
        body: { device: 'smoke-web' },
        headers: { origin: BASE },
      })
      assert(r.status === 200 && r.data.token && r.data.token.startsWith('shr_'), `status=${r.status}`)
      return r.data.token.slice(0, 10) + '…'
    } finally {
      token = saved
    }
  })

  await expect('WebUI 登录（Cookie）', async () => {
    cookie = ''
    const r = await call('/web/login', {
      method: 'POST',
      auth: false,
      body: { username: USERNAME, password: PASSWORD },
    })
    assert(r.status === 200 && cookie.startsWith('dshr='), `status=${r.status} cookie=${cookie.slice(0, 12)}`)
    return 'cookie set'
  })

  await expect('WebUI state', async () => {
    const r = await call('/web/state')
    assert(r.status === 200 && r.data.stats && Array.isArray(r.data.upstreams), `status=${r.status}`)
    return `sessions=${r.data.stats.sessions} dsh=${r.data.dshAccounts.length}`
  })

  await expect('WebUI 页面与 CSP nonce', async () => {
    cookie = ''
    const r = await call('/', { auth: false, raw: true, headers: { cookie } })
    assert(r.status === 200 && r.text.includes('id="app"'), `status=${r.status}`)
    const csp = r.headers.get('content-security-policy') || ''
    assert(/script-src 'nonce-/.test(csp), '缺少 nonce CSP')
    return 'html ok'
  })

  await expect('CORS 放行本机来源', async () => {
    const r = await call('/api/v1/relay/info', {
      auth: false,
      headers: { origin: 'http://127.0.0.1:8080' },
      raw: true,
    })
    assert(r.status === 200, `status=${r.status}`)
    assert(r.headers.get('access-control-allow-origin') === 'http://127.0.0.1:8080', 'CORS 未放行')
    return 'allow'
  })

  await expect('CORS 放行 Android WebView 来源', async () => {
    const origin = 'https://appassets.androidplatform.net'
    const r = await call('/api/v1/relay/info', { auth: false, headers: { origin }, raw: true })
    assert(r.status === 200, `status=${r.status}`)
    assert(r.headers.get('access-control-allow-origin') === origin, 'CORS 未放行 WebView')
    const preflight = await fetch(`${BASE}/api/v1/sync/batch`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-relay-token,content-type',
      },
    })
    assert(preflight.status === 204, `preflight=${preflight.status}`)
    assert(preflight.headers.get('access-control-allow-origin') === origin, '预检未放行 WebView')
    return '200 / 204'
  })

  await expect('CORS 拒绝未知公网来源', async () => {
    const r = await call('/api/v1/relay/info', {
      auth: false,
      headers: { origin: 'https://evil.example' },
      raw: true,
    })
    assert(r.status === 403, `status=${r.status}`)
    return 'blocked'
  })

  await expect('Cookie 写操作校验同源（CSRF）', async () => {
    const saved = token
    token = ''
    try {
      cookie = ''
      await call('/web/login', {
        method: 'POST',
        auth: false,
        body: { username: USERNAME, password: PASSWORD },
      })
      const r = await call('/api/v1/users', {
        method: 'POST',
        body: { username: 'csrf-test', password: '12345678' },
        headers: { origin: 'http://127.0.0.1:9999' },
      })
      assert(r.status === 403 && r.data.code === 'csrf_blocked', `status=${r.status} ${JSON.stringify(r.data)}`)
      return 'blocked'
    } finally {
      token = saved
    }
  })

  const failed = results.filter((item) => !item.ok)
  console.log('')
  console.log(`合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`)
  if (failed.length) process.exit(1)
}

main().catch((error) => {
  console.error('SMOKE CRASH', error)
  process.exit(1)
})
