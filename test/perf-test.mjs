/** 存储性能与压缩往返：批量 200 条、payload 压缩、增量拉取 */
const BASE = (process.env.BASE || 'http://127.0.0.1:18443').replace(/\/+$/, '')
const PASSWORD = process.env.RELAY_PASSWORD || 'smoke-test-123'

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}

const api = async (path, { method = 'GET', body, token } = {}) => {
  const headers = {}
  if (token) headers['x-relay-token'] = token
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let data = {}
  try {
    data = JSON.parse(text)
  } catch {
    data = { text }
  }
  return { status: res.status, data }
}

const main = async () => {
  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: PASSWORD, device: 'perf' },
  })
  const token = login.data.token
  if (!token) throw new Error('login failed')

  const marker = `perf-${Date.now()}`
  const text = 'x'.repeat(8000)
  const items = Array.from({ length: 200 }, (_, i) => ({
    id: `${marker}-${i}`,
    baseRev: 0,
    updatedAt: Date.now(),
    deleted: false,
    payload: { id: `${marker}-${i}`, title: `会话 ${i}`, text, updatedAt: Date.now() },
  }))

  const started = Date.now()
  const batch = await api('/api/v1/sync/batch', { method: 'POST', body: { items }, token })
  const batchMs = Date.now() - started
  check('批量 200 条一次事务写入', batch.status === 200 && batch.data.results.filter((r) => r.ok).length === 200, `${batchMs}ms`)

  const readStart = Date.now()
  const one = await api(`/api/v1/sync/sessions/${encodeURIComponent(marker + '-42')}`, { token })
  const readMs = Date.now() - readStart
  check('压缩 payload 读取正确', one.status === 200 && one.data.payload.text.length === 8000, `${readMs}ms`)

  const state = await api('/api/v1/sync/state', { token })
  const expected = 200 * 8000
  check('stats 按未压缩体积统计', state.data.bytes >= expected, `bytes=${state.data.bytes}`)

  const changes = await api('/api/v1/sync/changes?since=0&limit=500', { token })
  check('changes 分页拉取', changes.status === 200 && changes.data.changes.length >= 200, `changes=${changes.data.changes.length} cursor=${changes.data.cursor}`)

  const singleStart = Date.now()
  for (let i = 0; i < 20; i += 1) {
    await api(`/api/v1/sync/sessions/${encodeURIComponent(marker + '-0')}`, {
      method: 'PUT',
      body: { baseRev: i + 1, updatedAt: Date.now(), deleted: false, payload: { title: `v${i}`, text } },
      token,
    })
  }
  const singleMs = Date.now() - singleStart
  check('单条写入 20 次', singleMs < 5000, `${singleMs}ms (${Math.round(singleMs / 20)}ms/次)`)

  const failed = results.filter((x) => !x).length
  console.log(`\n合计 ${results.length} 项，失败 ${failed}`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error('CRASH', error)
  process.exit(1)
})
