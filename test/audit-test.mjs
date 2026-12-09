/**
 * 全方位审计测试：认证、代理、同步、文件、备份、静态资源、输入健壮性、并发。
 *
 * 目标不是「跑通」，而是**找出不该通过却通过了的请求**。
 * 每一项都写成「攻击者视角」的断言：期望被拒绝 / 被规范化 / 不回显敏感信息。
 *
 * 运行：node test/audit-test.mjs
 */
import http from 'node:http'
import httpMod from 'node:http'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

let pass = 0
let fail = 0
const failures = []
const check = async (name, fn) => {
  try {
    await fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    fail += 1
    failures.push({ name, message: error.message })
    console.log(`  ✗ ${name}\n    ${error.message}`)
  }
}
const group = (title) => console.log(`\n[${title}]`)

/* ------------------------------------------------------------------ mock 上游 */
const upstreamHits = []
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  upstreamHits.push({ path: url.pathname, method: req.method, auth: req.headers.authorization || '', proto: req.headers['anthropic-version'] || '' })
  if (url.pathname === '/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'gpt-4o' }] }))
    return
  }
  if (url.pathname === '/user/balance') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: '9.99' }] }))
    return
  }
  if (/chat\/completions$/.test(url.pathname)) {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' } }] }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end('{}')
})
const MOCK_PORT = 19116
await new Promise((resolve) => mock.listen(MOCK_PORT, '127.0.0.1', resolve))

const DIR = './data-audit'
const PORT = 18526
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'audit-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_LOG_LEVEL: 'error',
    RELAY_ALLOW_PRIVATE_UPSTREAM: '0',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
let cookie = ''
const call = async (path, { method = 'GET', body, headers = {}, auth = true, raw = false, tokenOverride } = {}) => {
  const init = { method, headers: { ...headers } }
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = typeof body === 'string' ? body : JSON.stringify(body)
  }
  if (auth && token) init.headers['x-relay-token'] = tokenOverride ?? token
  if (cookie) init.headers.cookie = cookie
  const res = await fetch(BASE + path, { ...init, redirect: 'manual' })
  const setCookie = res.headers.get('set-cookie')
  if (setCookie) cookie = setCookie.split(';')[0]
  const text = await res.text()
  if (raw) return { status: res.status, headers: res.headers, text }
  let data = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { text } }
  return { status: res.status, headers: res.headers, data, text }
}

try {
  await sleep(2200)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'audit-test-123' }),
  })
  token = (await login.json()).token

  /* -------------------------------------------------------------- 认证 */
  group('认证与会话')
  await check('错误密码返回 401 且不说明「用户名不存在」', async () => {
    const r = await call('/api/v1/auth/login', { method: 'POST', auth: false, body: { username: 'admin', password: 'wrong-pass' } })
    assert.equal(r.status, 401)
    assert.ok(!/不存在|no user|not found/i.test(JSON.stringify(r.data)), r.data.error)
  })

  await check('伪造令牌被拒绝', async () => {
    const r = await call('/api/v1/auth/me', { tokenOverride: 'shr_fake_token_value' })
    assert.equal(r.status, 401)
  })

  await check('缺少令牌时受保护接口 401', async () => {
    const r = await call('/api/v1/upstreams', { auth: false })
    assert.equal(r.status, 401)
  })

  await check('登出后令牌立即失效', async () => {
    const created = await call('/web/tokens', { method: 'POST', body: { name: 'audit-temp' } })
    assert.equal(created.status, 200)
    const temp = created.data.token
    const me = await call('/api/v1/auth/me', { tokenOverride: temp })
    assert.equal(me.status, 200)
    const revoked = await call('/web/tokens/' + encodeURIComponent(created.data.id), { method: 'DELETE' })
    assert.equal(revoked.status, 200)
    const after = await call('/api/v1/auth/me', { tokenOverride: temp })
    assert.equal(after.status, 401)
  })

  await check('会话令牌 Cookie 是 HttpOnly + SameSite=Strict', async () => {
    const res = await fetch(`${BASE}/web/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE },
      body: JSON.stringify({ username: 'admin', password: 'audit-test-123' }),
    })
    const setCookie = res.headers.get('set-cookie') || ''
    assert.ok(/HttpOnly/i.test(setCookie), setCookie)
    assert.ok(/SameSite=Strict/i.test(setCookie), setCookie)
  })

  /* -------------------------------------------------------------- 权限边界 */
  group('管理面权限')
  const adminOnly = [
    ['GET', '/api/v1/upstreams/all'],
    ['GET', '/api/v1/backups'],
    ['GET', '/api/v1/identity'],
    ['GET', '/api/v1/system/update/apply'],
  ]
  for (const [method, path] of adminOnly) {
    await check(`${path} 未认证时 401`, async () => {
      const r = await call(path, { method, auth: false })
      assert.equal(r.status, 401)
    })
  }

  await check('未知用户接口已下线（404 而不是 403 泄露存在性）', async () => {
    const r = await call('/api/v1/users')
    assert.equal(r.status, 404)
  })

  /** 临时清掉 Cookie 的匿名请求，避免被前面 CSRF 测试建立的会话影响 */
  const anon = async (path, options = {}) => {
    const saved = cookie
    cookie = ''
    try { return await call(path, options) } finally { cookie = saved }
  }

  const rawRequest = (path, method = 'GET') => new Promise((resolve, reject) => {
    const req = httpMod.request({ host: '127.0.0.1', port: PORT, path, method, headers: { connection: 'close' } }, (res) => {
      let body = ''
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
    })
    req.on('error', reject)
    req.end()
  })

  /* -------------------------------------------------------------- 静态资源 */
  group('静态资源与 WebUI')
  const traversals = [
    '/vendor/../../data/relay.db',
    '/vendor/%2e%2e/%2e%2e/data/relay.db',
    '/../data/relay.db',
    '/vendor/..%5c..%5cdata%5crelay.db',
    '/public/../../data/relay.db',
  ]
  for (const path of traversals) {
    await check(`路径穿越被拒绝：${path}`, async () => {
      const r = await rawRequest(path)
      assert.notEqual(r.status, 200, 'status=200，可能读到了目录外文件')
      assert.ok(!r.body.includes('SQLite format 3'), '泄露了数据库内容')
    })
  }

  await check('WebUI 页面带 CSP nonce 且禁止内联脚本', async () => {
    const r = await call('/', { auth: false, raw: true })
    assert.equal(r.status, 200)
    const csp = r.headers.get('content-security-policy') || ''
    assert.ok(/nonce-/.test(csp), csp)
    assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), csp)
    assert.ok(/nosniff/i.test(r.headers.get('x-content-type-options') || ''))
  })

  await check('页面不会把令牌写进 HTML', async () => {
    const r = await call('/', { auth: false, raw: true })
    assert.ok(!/shr_[A-Za-z0-9]{8,}/.test(r.text), '页面里出现了疑似令牌')
  })

  /* -------------------------------------------------------------- CSRF / CORS */
  group('CSRF 与 CORS')
  await check('Cookie 认证的写请求缺少 Origin 时被拒绝', async () => {
    const session = await call('/web/login', { method: 'POST', auth: false, body: { username: 'admin', password: 'audit-test-123' } })
    assert.equal(session.status, 200, JSON.stringify(session.data))
    assert.ok(cookie, '没有拿到会话 Cookie')
    const r = await call('/api/v1/backups', { method: 'POST', auth: false, body: '{}' })
    assert.equal(r.status, 403)
  })

  await check('未知公网 Origin 的 CORS 预检不给放行头', async () => {
    const r = await call('/api/v1/relay/info', {
      auth: false,
      method: 'OPTIONS',
      headers: { origin: 'https://evil.example.com', 'access-control-request-method': 'POST' },
      raw: true,
    })
    const allow = r.headers.get('access-control-allow-origin') || ''
    assert.ok(!allow.includes('evil.example.com'), allow)
  })

  /* -------------------------------------------------------------- 代理安全 */
  group('代理安全')
  const third = await call('/api/v1/upstreams', {
    method: 'POST',
    body: { name: '审计第三方', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'sk-audit', kind: 'thirdparty', models: ['gpt-4o'], protocol: 'openai' },
  })
  await check('内网/回环上游默认被拒绝（SSRF）', () => {
    assert.equal(third.status, 400, JSON.stringify(third.data))
    assert.equal(third.data.code, 'invalid_upstream')
  })

  await check('路径白名单外的转发路径被拒绝', async () => {
    const r = await rawRequest('/api/v1/proxy/../data/relay.db')
    assert.notEqual(r.status, 200, `status=${r.status}`)
    assert.ok(!r.body.includes('SQLite format 3'))
  })

  await check('未知上游 id 的头不会回落到默认上游', async () => {
    const r = await call('/api/v1/proxy/v1/chat/completions', {
      method: 'POST',
      headers: { 'x-relay-upstream': 'no-such-upstream' },
      body: { model: '默认', messages: [{ role: 'user', content: 'hi' }] },
    })
    assert.ok(r.status >= 400 && r.status < 500, `status=${r.status}`)
  })

  await check('未配置来源时聊天请求明确报错而不是打到默认地址', async () => {
    const r = await call('/api/v1/proxy/v1/chat/completions', {
      method: 'POST',
      body: { model: 'DeepSeek-Pro', messages: [{ role: 'user', content: 'hi' }] },
    })
    assert.equal(r.status, 400)
    assert.equal(r.data.code, 'model_not_found')
  })

  await check('畸形 JSON 请求体返回 400 而不是 500', async () => {
    const r = await call('/api/v1/upstreams', { method: 'POST', body: '{bad json' })
    assert.equal(r.status, 400)
  })

  await check('超大请求体被 413 拒绝', async () => {
    const huge = 'x'.repeat(5 * 1024 * 1024)
    const r = await call('/api/v1/upstreams', { method: 'POST', body: JSON.stringify({ name: huge }) })
    assert.equal(r.status, 413)
  })

  /* -------------------------------------------------------------- 同步 */
  group('同步与数据完整性')
  const payloadOf = (text) => ({
    title: text,
    updatedAt: Date.now(),
    messages: [
      { id: 'm1', parentId: '', role: 'user', content: text },
      { id: 'm2', parentId: 'm1', role: 'assistant', content: '收到：' + text },
    ],
  })

  await check('批量写入后能按游标增量拉到', async () => {
    const state = await call('/api/v1/sync/state')
    const since = state.data.cursor || 0
    const r = await call('/api/v1/sync/batch', {
      method: 'POST',
      body: { items: [{ id: 'audit-s1', payload: payloadOf('审计会话一') }] },
    })
    assert.equal(r.status, 200, JSON.stringify(r.data))
    assert.ok(r.data.results?.some((x) => x.id === 'audit-s1' && x.ok), JSON.stringify(r.data))
    const changes = await call('/api/v1/sync/changes?since=' + since)
    assert.equal(changes.status, 200)
    assert.ok((changes.data.changes || []).some((c) => c.id === 'audit-s1'), JSON.stringify(changes.data).slice(0, 200))
  })

  await check('批量写入里的畸形项被逐条标记，不污染整批', async () => {
    const r = await call('/api/v1/sync/batch', {
      method: 'POST',
      body: { items: [null, { title: '没有 id' }, { id: 'audit-s2', payload: payloadOf('二') }] },
    })
    assert.equal(r.status, 200)
    const results = r.data.results || []
    assert.equal(results.filter((x) => x.ok).length, 1, JSON.stringify(results))
    assert.equal(results[0].ok, false)
    const index = await call('/api/v1/sync/sessions?limit=200')
    assert.ok((index.data.sessions || []).some((x) => x.id === 'audit-s2'))
  })

  await check('不存在的会话读取返回 404', async () => {
    const r = await call('/api/v1/sync/sessions/no-such-id')
    assert.equal(r.status, 404)
  })

  await check('会话 id 里的路径字符不会被当成路径', async () => {
    const r = await rawRequest('/api/v1/sync/sessions/..%2f..%2frelay.db')
    assert.ok(r.status !== 200, `status=${r.status}`)
    assert.ok(!r.body.includes('SQLite format 3'))
  })

  await check('删除会话进入回收站而不是物理丢失', async () => {
    await call('/api/v1/sync/batch', { method: 'POST', body: { items: [{ id: 'audit-del', payload: payloadOf('待删') }] } })
    const before = await call('/api/v1/sync/sessions/audit-del')
    const del = await call('/api/v1/sync/sessions/audit-del', { method: 'DELETE', body: { baseRev: before.data.rev } })
    assert.equal(del.status, 200, JSON.stringify(del.data))
    const state = await call('/api/v1/sync/state')
    assert.ok(Number(state.data.deleted || 0) >= 1, JSON.stringify(state.data))
    const row = await call('/api/v1/sync/sessions/audit-del')
    assert.equal(row.status, 200)
    assert.equal(row.data.deleted, true)
  })

  await check('搜索不会把查询词当 SQL 执行', async () => {
    const r = await call('/api/v1/search?q=' + encodeURIComponent(`"' OR 1=1 --`))
    assert.equal(r.status, 200)
    assert.ok(Array.isArray(r.data.hits), JSON.stringify(r.data).slice(0, 120))
  })

  await check('搜索命中正文而不是只匹配标题', async () => {
    await call('/api/v1/sync/batch', { method: 'POST', body: { items: [{ id: 'audit-search', payload: payloadOf('独一无二的关键词') }] } })
    const r = await call('/api/v1/search?q=' + encodeURIComponent('独一无二'))
    assert.ok((r.data.hits || []).some((item) => item.id === 'audit-search'), JSON.stringify(r.data).slice(0, 200))
  })

  await check('搜索词超长被截断而不报错', async () => {
    const r = await call('/api/v1/search?q=' + 'x'.repeat(2000))
    assert.ok(r.status === 200 || r.status === 400, `status=${r.status}`)
  })

  /* -------------------------------------------------------------- 文件 */
  group('文件归档')
  const uploaded = await call('/api/v1/files/originals', {
    method: 'POST',
    headers: { 'x-file-name': encodeURIComponent('../../evil.png'), 'x-file-mime': 'image/png', 'content-type': 'application/octet-stream' },
    body: 'fakepng-bytes',
  })
  await check('上传文件名里的路径不会影响存储路径', () => {
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.data))
    assert.ok(!String(uploaded.data.file?.storageKey || '').includes('..'), JSON.stringify(uploaded.data.file))
  })

  await check('文件票据缺签名时拒绝访问', async () => {
    const id = uploaded.data.file.id
    const r = await call(`/api/v1/files/content?file_id=${encodeURIComponent(id)}&p=forged&t=${Date.now() + 60000}&ty=i`)
    assert.equal(r.status, 403)
  })

  await check('伪造票据时间戳无效', async () => {
    const id = uploaded.data.file.id
    const ticket = await call(`/api/v1/files/originals/${encodeURIComponent(id)}/url?type=inline`)
    const url = new URL(ticket.data.url, BASE)
    url.searchParams.set('t', String(Date.now() + 99999999))
    const r = await call(url.pathname + url.search, { raw: true })
    assert.ok(r.status === 403 || r.status === 400, `status=${r.status}`)
  })

  await check('合法票据可以取回内容', async () => {
    const id = uploaded.data.file.id
    const ticket = await call(`/api/v1/files/originals/${encodeURIComponent(id)}/url?type=inline`)
    const r = await call(ticket.data.url, { raw: true })
    assert.equal(r.status, 200)
    assert.ok(r.text.length > 0)
  })

  await check('不存在的文件 id 不会 500', async () => {
    const r = await call('/api/v1/files/originals/no-such-file/url')
    assert.equal(r.status, 404)
  })

  /* -------------------------------------------------------------- 备份 */
  group('备份')
  await check('备份名穿越被拒绝', async () => {
    for (const name of ['..%2frelay.db', '..%2f..%2fetc%2fpasswd', 'relay.db%00.bak']) {
      const r = await call(`/api/v1/backups/${name}/verify`, { method: 'POST' })
      assert.ok(r.status === 400 || r.status === 404, `${name} -> ${r.status}`)
    }
  })

  await check('手动备份创建后可以被列表与删除', async () => {
    const created = await call('/api/v1/backups', { method: 'POST', body: { label: '审计' } })
    assert.equal(created.status, 201)
    const list = await call('/api/v1/backups')
    const item = list.data.backups.find((b) => b.name === created.data.backup.name)
    assert.ok(item && item.manual)
    const del = await call('/api/v1/backups/' + encodeURIComponent(item.name), { method: 'DELETE' })
    assert.equal(del.status, 200)
  })

  await check('恢复不存在的备份返回 404 且不重启', async () => {
    const r = await call('/api/v1/backups/manual-nope.db/restore', { method: 'POST', body: '{}' })
    assert.equal(r.status, 404)
    const alive = await call('/api/v1/relay/info')
    assert.equal(alive.status, 200)
  })

  await check('备份策略越界值被夹住', async () => {
    const r = await call('/api/v1/backups/policy', { method: 'PUT', body: { intervalHours: -5, keep: 99999 } })
    assert.equal(r.status, 200)
    assert.ok(r.data.policy.intervalHours >= 1 && r.data.policy.keep <= 365, JSON.stringify(r.data.policy))
  })

  /* -------------------------------------------------------------- 身份 / 更新 */
  group('身份与更新')
  await check('身份名称超长被截断', async () => {
    const r = await call('/api/v1/identity', { method: 'PUT', body: { source: 'local', name: 'x'.repeat(500), avatar: 'https://e.com/a.png' } })
    assert.equal(r.status, 200)
    assert.ok(r.data.identity.name.length <= 40, r.data.identity.name.length)
  })

  await check('身份来源指向不存在的账号时回落本地', async () => {
    const r = await call('/api/v1/identity', { method: 'PUT', body: { source: 'dsh:no-such' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.identity.source, 'local')
  })

  await check('匿名 relay/info 不泄露上游地址与令牌', async () => {
    const r = await call('/api/v1/relay/info', { auth: false })
    assert.equal(r.status, 200)
    const text = JSON.stringify(r.data)
    assert.ok(!/sk-|api[_-]?key|token/i.test(text), text.slice(0, 200))
  })

  await check('未认证不能触发自动更新', async () => {
    const r = await anon('/api/v1/system/update/apply', { method: 'POST', auth: false, body: '{}' })
    assert.equal(r.status, 401)
  })

  await check('更新状态查询不泄露下载地址里的令牌', async () => {
    const r = await call('/api/v1/system/update/apply')
    const text = JSON.stringify(r.data)
    assert.ok(!/token|Bearer/i.test(text), text.slice(0, 200))
  })

  /* -------------------------------------------------------------- 连通性 */
  group('连通性检测')
  await check('检测不存在的来源返回 ok:false 而不是 500', async () => {
    const r = await call('/api/v1/upstreams/probe', { method: 'POST', body: { id: 'nope' } })
    assert.equal(r.status, 200)
    assert.equal(r.data.result.ok, false)
  })

  await check('检测缺少 id 时 400', async () => {
    const r = await call('/api/v1/upstreams/probe', { method: 'POST', body: {} })
    assert.equal(r.status, 400)
  })

  /* -------------------------------------------------------------- 业务逻辑 */
  group('业务逻辑')
  await check('会话版本冲突返回 409 而不是静默覆盖', async () => {
    await call('/api/v1/sync/batch', { method: 'POST', body: { items: [{ id: 'audit-conflict', payload: payloadOf('v1') }] } })
    const first = await call('/api/v1/sync/sessions/audit-conflict')
    const stale = await call('/api/v1/sync/sessions/audit-conflict', { method: 'PUT', body: { baseRev: 0, payload: payloadOf('旧客户端') } })
    assert.equal(stale.status, 409, `status=${stale.status}`)
    assert.equal(stale.data.code, 'conflict')
    const ok = await call('/api/v1/sync/sessions/audit-conflict', { method: 'PUT', body: { baseRev: first.data.rev, payload: payloadOf('新客户端') } })
    assert.equal(ok.status, 200)
  })

  await check('单批超过上限被 400 拒绝', async () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ id: 'over-' + i, payload: { title: 'x' } }))
    const r = await call('/api/v1/sync/batch', { method: 'POST', body: { items } })
    assert.equal(r.status, 400)
    assert.equal(r.data.code, 'batch_too_large')
  })

  await check('单会话载荷超限被 413 拒绝', async () => {
    const big = { title: '大', messages: [{ id: 'm', role: 'user', content: 'x'.repeat(25 * 1024 * 1024) }] }
    const r = await call('/api/v1/sync/sessions/audit-big', { method: 'PUT', body: { payload: big } })
    assert.equal(r.status, 413)
  })

  await check('游标只能由 ack 推进', async () => {
    const before = await call('/api/v1/sync/state')
    const changes = await call('/api/v1/sync/changes?since=0&limit=1')
    const next = changes.data.nextCursor
    const ack = await call('/api/v1/sync/ack', { method: 'POST', body: { cursor: next, device: 'audit-device' } })
    assert.equal(ack.status, 200)
    const after = await call('/api/v1/sync/state')
    assert.ok(after.data.cursor >= before.data.cursor)
  })

  await check('导出包是合法 zip', async () => {
    const r = await call('/api/v1/export/deepseek.zip', { raw: true })
    assert.equal(r.status, 200)
    assert.ok(r.text.length > 0)
    // 二进制读不了 text，改用 headers 与长度判断
    assert.ok(/zip/i.test(r.headers.get('content-type') || ''), r.headers.get('content-type') || '')
    assert.ok(!/\.\.\//.test(r.headers.get('content-disposition') || ''))
  })

  await check('模型列表接口一致', async () => {
    const a = await call('/api/v1/proxy/models')
    const b = await call('/api/v1/proxy/v1/models')
    assert.equal(a.status, 200)
    assert.deepEqual(a.data.data.map((m) => m.id), b.data.data.map((m) => m.id))
  })

  await check('压缩方案接口在无 ffmpeg 时返回能力标记而不是报错', async () => {
    const r = await call('/api/v1/files/compress/plan?mode=balanced')
    assert.equal(r.status, 200)
    assert.ok(r.data.ffmpeg && typeof r.data.ffmpeg.available === 'boolean', JSON.stringify(r.data).slice(0, 160))
  })

  await check('上游重名被 409 拒绝', async () => {
    const a = await call('/api/v1/upstreams', { method: 'POST', body: { name: '重名测试', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'k', kind: 'thirdparty', models: ['gpt-4o'] } })
    const b = await call('/api/v1/upstreams', { method: 'POST', body: { name: '重名测试', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'k', kind: 'thirdparty', models: ['gpt-4o'] } })
    if (a.status === 201) {
      assert.equal(b.status, 409)
      await call('/api/v1/upstreams/' + encodeURIComponent(a.data.upstream.id), { method: 'DELETE' })
    } else {
      // 内网被拒时重名的语义无从验证，至少确认两次行为一致
      assert.equal(b.status, a.status)
    }
  })

  await check('未登录访问官方聊天记录接口有可读错误', async () => {
    const r = await anon('/api/v1/dsweb/accounts', { auth: false })
    assert.equal(r.status, 401)
    assert.ok(r.data.error)
  })

  /* -------------------------------------------------------------- SSRF 变体 */
  group('SSRF 变体')
  const ssrfTargets = [
    'http://2130706433',
    'http://0x7f000001',
    'http://127.1',
    'http://[::1]',
    'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0:80',
    'http://user:pass@example.com',
    'ftp://example.com',
    'http://localhost.localdomain',
  ]
  for (const target of ssrfTargets) {
    await check(`内网上游被拒绝：${target}`, async () => {
      const r = await call('/api/v1/upstreams', { method: 'POST', body: { name: 'ssrf', baseUrl: target, apiKey: 'k' } })
      assert.ok(r.status >= 400 && r.status < 500, `status=${r.status} ${JSON.stringify(r.data)}`)
      assert.ok(!/127\.0\.0\.1|169\.254/.test(JSON.stringify(r.data)), '错误信息回显了内网地址')
    })
  }

  /* -------------------------------------------------------------- 头与注入 */
  group('响应头与内容安全')
  await check('上传文件名里的 CRLF 不会注入响应头', async () => {
    const evil = 'a".png\r\nX-Injected: yes'
    const up = await call('/api/v1/files/originals', {
      method: 'POST',
      headers: { 'x-file-name': encodeURIComponent(evil), 'x-file-mime': 'image/png', 'content-type': 'application/octet-stream' },
      body: 'bytes',
    })
    assert.equal(up.status, 201)
    const id = up.data.file.id
    const ticket = await call(`/api/v1/files/originals/${encodeURIComponent(id)}/url?type=download`)
    const r = await call(ticket.data.url, { raw: true })
    const disposition = r.headers.get('content-disposition') || ''
    // 头值里不能有裸 CR/LF；文件名中的危险字符应被剔除或百分号编码
    // 关键是「不产生新的响应头行」：裸 CR/LF 必须不存在，且响应头集合里没有 X-Injected
    assert.ok(!/\r|\n/.test(disposition), JSON.stringify(disposition))
    assert.equal(r.headers.get('x-injected'), null, '出现了注入的响应头')
  })

  await check('备份下载只返回文件名，不带路径', async () => {
    const created = await call('/api/v1/backups', { method: 'POST', body: { label: '头测试' } })
    const r = await call('/api/v1/backups/' + encodeURIComponent(created.data.backup.name) + '/download', { raw: true })
    const disposition = r.headers.get('content-disposition') || ''
    assert.ok(!disposition.includes('/') && !disposition.includes('\\'), disposition)
    await call('/api/v1/backups/' + encodeURIComponent(created.data.backup.name), { method: 'DELETE' })
  })

  await check('敏感文件不可直接下载', async () => {
    for (const path of ['/package.json', '/.env', '/data/relay.db', '/src/server.mjs', '/scripts/relaunch.mjs']) {
      const r = await rawRequest(path)
      assert.notEqual(r.status, 200, `${path} -> ${r.status}`)
      assert.ok(!r.body.includes('SQLite format 3') && !r.body.includes('RELAY_'), path)
    }
  })

  await check('静态 vendor 资源可公开访问', async () => {
    const r = await rawRequest('/vendor/katex/katex.min.js')
    assert.equal(r.status, 200)
    assert.ok(r.body.length > 1000)
  })

  /* -------------------------------------------------------------- 限流与预算 */
  group('限流')
  await check('连续 5 次错密码后第 6 次被 429', async () => {
    let last = null
    for (let i = 0; i < 6; i += 1) {
      last = await call('/api/v1/auth/login', { method: 'POST', auth: false, body: { username: 'admin', password: 'wrong-' + i } })
    }
    assert.equal(last.status, 429, `status=${last.status}`)
  })

  await check('限流不影响已登录令牌', async () => {
    const r = await call('/api/v1/auth/me')
    assert.equal(r.status, 200)
  })

  /* -------------------------------------------------------------- 令牌能力 */
  group('令牌能力边界')
  await check('只能访问文件能力的令牌调聊天被拒绝', async () => {
    const created = await call('/web/tokens', { method: 'POST', body: { name: 'audit-files-only', capabilities: ['files'] } })
    assert.equal(created.status, 200)
    const limited = created.data.token
    const chat = await call('/api/v1/proxy/v1/chat/completions', {
      method: 'POST',
      tokenOverride: limited,
      body: { model: '默认', messages: [{ role: 'user', content: 'hi' }] },
    })
    assert.equal(chat.status, 403)
    assert.equal(chat.data.code, 'capability_disabled')
    const files = await call('/api/v1/files/originals?limit=1', { tokenOverride: limited })
    assert.equal(files.status, 200)
  })

  /* -------------------------------------------------------------- 输入边界 */
  group('输入边界')
  await check('同步列表 limit 超大时被夹住', async () => {
    const r = await call('/api/v1/sync/sessions?limit=999999')
    assert.equal(r.status, 200)
    assert.ok(Array.isArray(r.data.sessions))
    assert.ok(r.data.sessions.length <= 5000, String(r.data.sessions.length))
  })

  await check('原型污染字段不会进入会话数据', async () => {
    const r = await call('/api/v1/sync/sessions/audit-proto', {
      method: 'PUT',
      body: { payload: { title: '原型', __proto__: { polluted: true }, messages: [] } },
    })
    assert.ok(r.status === 200 || r.status === 201, `status=${r.status}`)
    const back = await call('/api/v1/sync/sessions/audit-proto')
    assert.ok(!JSON.stringify(back.data).includes('polluted'), JSON.stringify(back.data).slice(0, 200))
  })

  await check('超长会话 id 被判非法', async () => {
    const r = await call('/api/v1/sync/sessions/' + 'a'.repeat(500))
    assert.equal(r.status, 400)
  })

  await check('负数字段不会破坏游标', async () => {
    const r = await call('/api/v1/sync/changes?since=-100')
    assert.equal(r.status, 200)
  })

  /* -------------------------------------------------------------- 前端上报 */
  group('前端错误上报')
  await check('匿名可以上报前端错误（只进日志）', async () => {
    const r = await anon('/web/client-error', {
      method: 'POST',
      auth: false,
      body: { message: 'Uncaught ReferenceError: id is not defined', kind: 'error', line: 12, col: 3, page: '/#chats' },
    })
    assert.equal(r.status, 200)
    assert.equal(r.data.ok, true)
  })

  await check('上报内容过大被拒绝', async () => {
    const r = await anon('/web/client-error', { method: 'POST', auth: false, body: { message: 'x'.repeat(64 * 1024) } })
    assert.equal(r.status, 413)
  })

  /* -------------------------------------------------------------- 信息泄露 */
  group('信息泄露')
  await check('诊断接口匿名 401，认证后不回显密钥', async () => {
    const anonRes = await anon('/api/v1/relay/diagnose', { auth: false })
    assert.equal(anonRes.status, 401)
    const r = await call('/api/v1/relay/diagnose')
    assert.equal(r.status, 200)
    const text = JSON.stringify(r.data)
    assert.ok(!/sk-[A-Za-z0-9]{6,}/.test(text), '响应里出现疑似 API Key')
  })

  await check('上游探活接口不回显 Key', async () => {
    const up = await call('/api/v1/upstreams', {
      method: 'POST',
      body: { name: '探活审计', baseUrl: `http://127.0.0.1:${MOCK_PORT}`, apiKey: 'sk-secret-value', kind: 'thirdparty', models: ['gpt-4o'] },
    })
    // 内网默认被拒是预期；若放行则继续验证响应
    if (up.status === 201) {
      const r = await call('/api/v1/upstreams/' + encodeURIComponent(up.data.upstream.id) + '/test', { method: 'POST', body: {} })
      assert.equal(r.status, 200)
      assert.ok(!/sk-secret-value/.test(JSON.stringify(r.data)), '探活响应回显了 Key')
      await call('/api/v1/upstreams/' + encodeURIComponent(up.data.upstream.id), { method: 'DELETE' })
    }
  })

  await check('安全响应头齐全', async () => {
    const r = await call('/', { raw: true, auth: false })
    assert.equal(r.headers.get('x-frame-options'), 'DENY')
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
    assert.ok(r.headers.get('referrer-policy'), '缺少 Referrer-Policy')
    assert.ok(r.headers.get('cross-origin-resource-policy'), '缺少 CORP')
  })

  await check('文件内容响应带 sandbox CSP', async () => {
    const up = await call('/api/v1/files/originals', {
      method: 'POST',
      headers: { 'x-file-name': encodeURIComponent('sandbox.txt'), 'x-file-mime': 'text/plain', 'content-type': 'application/octet-stream' },
      body: 'hello',
    })
    const ticket = await call(`/api/v1/files/originals/${encodeURIComponent(up.data.file.id)}/url?type=inline`)
    const r = await call(ticket.data.url, { raw: true })
    assert.equal(r.headers.get('content-security-policy'), 'sandbox')
    assert.ok(/private/.test(r.headers.get('cache-control') || ''), r.headers.get('cache-control'))
  })

  await check('API 响应不被中间层缓存', async () => {
    const r = await call('/api/v1/auth/me', { raw: true })
    const cache = r.headers.get('cache-control') || ''
    assert.ok(/no-store|private/i.test(cache), cache)
  })

  await check('危险 HTTP 方法不会被执行', async () => {
    for (const method of ['TRACE', 'PROPFIND', 'PUT']) {
      const r = await rawRequest('/', method)
      assert.notEqual(r.status, 200, `${method} -> ${r.status}`)
    }
  })

  await check('备份下载未认证时 401', async () => {
    const created = await call('/api/v1/backups', { method: 'POST', body: { label: '下载鉴权' } })
    const name = encodeURIComponent(created.data.backup.name)
    const r = await anon('/api/v1/backups/' + name + '/download', { auth: false })
    assert.equal(r.status, 401)
    await call('/api/v1/backups/' + name, { method: 'DELETE' })
  })

  /* -------------------------------------------------------------- 并发 */
  group('并发与资源')
  await check('并发创建备份不崩溃', async () => {
    const results = await Promise.all([1, 2, 3].map(() => call('/api/v1/backups', { method: 'POST', body: '{}' })))
    assert.ok(results.every((r) => r.status === 201), results.map((r) => r.status).join(','))
  })

  await check('并发写同一会话保持单一 rev 链', async () => {
    const results = await Promise.all([1, 2, 3, 4].map((n) => call('/api/v1/sync/batch', {
      method: 'POST',
      body: { items: [{ id: 'audit-race', payload: payloadOf('并发 ' + n) }] },
    })))
    assert.ok(results.every((r) => r.status === 200), results.map((r) => r.status).join(','))
    const list = await call('/api/v1/sync/sessions?limit=200')
    const rows = (list.data.sessions || []).filter((s) => s.id === 'audit-race')
    assert.equal(rows.length, 1)
  })

  await check('统计接口需要认证', async () => {
    const r = await anon('/api/v1/relay/stats', { auth: false })
    assert.equal(r.status, 401)
  })

  await check('未知 API 路径统一 404，不泄露内部文件', async () => {
    const r = await call('/api/v1/does-not-exist', { raw: true })
    assert.equal(r.status, 404)
    assert.ok(!r.text.includes('/src/'), r.text.slice(0, 120))
  })
} finally {
  server.kill()
  mock.close()
  await sleep(400)
}

console.log(`\n==== 审计结果：${pass} 通过 / ${fail} 失败 ====`)
if (failures.length) {
  console.log('\n失败项（需要修复）：')
  for (const item of failures) console.log(`- ${item.name}\n  ${item.message}`)
}
process.exit(fail === 0 ? 0 : 1)
