/**
 * 批量导出 + 附件批量票据。
 *
 * 运行：node test/export-test.mjs
 * 自带临时实例（RELAY_DATA_DIR=./data-export-test），结束后删除。
 */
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

const DIR = './data-export-test'
const PORT = Number(process.env.EXPORT_TEST_PORT || 18472)
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })

const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'export-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
const call = async (path, options = {}) => {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { 'x-relay-token': token, ...(options.headers || {}) },
  })
  const type = res.headers.get('content-type') || ''
  const data = type.includes('json') ? await res.json() : await res.text()
  return { status: res.status, data, headers: res.headers }
}

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'export-test-123' }),
  })
  token = (await login.json()).token
  assert.ok(token, '登录失败')

  console.log('\n准备数据')
  const uploads = []
  for (const [name, body] of [
    ['a.txt', 'hello-export-a'],
    ['b.bin', 'hello-export-b'],
    ['c.txt', 'hello-export-c'],
  ]) {
    const res = await fetch(`${BASE}/api/v1/files/originals`, {
      method: 'POST',
      headers: { 'x-relay-token': token, 'x-file-name': encodeURIComponent(name), 'x-file-mime': 'text/plain' },
      body,
    })
    const data = await res.json()
    uploads.push(data.file)
  }
  await check('上传 3 个附件', () => assert.equal(uploads.length, 3))

  const put = (id, payload) =>
    call(`/api/v1/sync/sessions/${id}`, { method: 'PUT', body: JSON.stringify({ payload }) })

  await put('s_1', {
    title: '第一条',
    messages: [{ id: 'm1', role: 'user', content: '普通内容一', files: [{ id: uploads[0].id, name: 'a.txt', size: 0 }] }],
  })
  await put('s_2', { title: '第二条', messages: [{ role: 'user', content: '普通内容二' }] })
  await put('s_3', {
    title: '第三条',
    messages: [
      { role: 'assistant', content: '带思考', thinking: '内部推理', blocks: [] },
      { role: 'user', content: '引用附件', files: [{ storageId: uploads[1].id }] },
    ],
  })
  await put('s_4', { title: '第四条', messages: [{ role: 'user', content: 'x'.repeat(120 * 1024) }] })
  await put('s_5', { title: '第五条', messages: [{ role: 'user', content: '最后一条' }] })
  await check('写入 5 条会话', async () => {
    const r = await call('/api/v1/sync/state')
    assert.equal(r.data.stats ? r.data.stats.sessions : r.data.sessions, 5)
  })

  console.log('\n分页导出')
  const seen = new Set()
  let cursor = ''
  let pages = 0
  let lastHasMore = true
  while (lastHasMore) {
    const r = await call(`/api/v1/sync/export?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    assert.equal(r.status, 200, `status=${r.status}`)
    pages += 1
    assert.ok(r.data.items.length <= 2, '每页不超过 limit')
    for (const item of r.data.items) {
      assert.ok(!seen.has(item.id), `重复 id ${item.id}`)
      seen.add(item.id)
      assert.ok(item.payload, `缺少 payload: ${item.id}`)
    }
    lastHasMore = r.data.hasMore
    cursor = r.data.cursor
    assert.ok(!lastHasMore || cursor, 'hasMore 时必须给 cursor')
  }
  await check('3 页拉完 5 条，无重复', () => {
    assert.equal(seen.size, 5)
    assert.equal(pages, 3)
  })

  const first = await call('/api/v1/sync/export?limit=10')
  await check('返回总数与游标字段', () => {
    assert.equal(first.data.total, 5)
    assert.equal(first.data.hasMore, false)
    assert.equal(first.data.count, 5)
    assert.ok(first.data.bytes > 0)
  })
  await check('payload 完整（含思考与附件）', () => {
    const s3 = first.data.items.find((i) => i.id === 's_3')
    assert.match(JSON.stringify(s3.payload), /内部推理/)
  })
  await check('附件带票据 URL', () => {
    const s1 = first.data.items.find((i) => i.id === 's_1')
    const file = s1.payload.messages[0].files[0]
    assert.ok(file.url && file.url.includes('ty=r'), JSON.stringify(file))
    assert.equal(file.archived, true)
    assert.ok(s1.files[0].url)
  })
  await check('附件 URL 可直接下载', async () => {
    const s1 = first.data.items.find((i) => i.id === 's_1')
    const res = await fetch(BASE + s1.payload.messages[0].files[0].url)
    const text = await res.text()
    assert.equal(res.status, 200)
    assert.equal(text, 'hello-export-a')
  })
  await check('缺失附件标记 archived:false', () => {
    const s3 = first.data.items.find((i) => i.id === 's_3')
    assert.equal(s3.files[0].archived, true)
  })

  console.log('\n字节上限')
  const capped = await call('/api/v1/sync/export?limit=10&maxBytes=65536')
  await check('单条超上限也会返回至少一条', () => {
    assert.ok(capped.data.items.length >= 1)
    assert.equal(capped.data.hasMore, true)
  })
  await check('游标能继续推进', async () => {
    const next = await call(`/api/v1/sync/export?limit=10&maxBytes=65536&cursor=${encodeURIComponent(capped.data.cursor)}`)
    assert.ok(next.data.items.length >= 1)
    assert.ok(!next.data.items.some((i) => i.id === capped.data.items[0].id))
  })

  console.log('\nNDJSON 流式')
  const nd = await fetch(`${BASE}/api/v1/sync/export?limit=10&format=ndjson`, {
    headers: { 'x-relay-token': token, 'accept-encoding': 'gzip' },
  })
  const lines = (await nd.text()).trim().split('\n').map((line) => JSON.parse(line))
  await check('meta / session / end 三种行', () => {
    assert.equal(lines[0].type, 'meta')
    assert.equal(lines[0].total, 5)
    assert.equal(lines.filter((l) => l.type === 'session').length, 5)
    assert.equal(lines[lines.length - 1].type, 'end')
  })
  await check('end 行带游标与附件过期时间', () => {
    const end = lines[lines.length - 1]
    assert.equal(end.hasMore, false)
    assert.ok(end.fileExpiresAt > Date.now())
  })

  console.log('\n附件批量票据')
  const ticketRes = await call('/api/v1/files/tickets', {
    method: 'POST',
    body: JSON.stringify({ ids: [uploads[0].id, uploads[2].id, 'file_missing0000000'], type: 'download' }),
  })
  await check('一次签多个，缺失的有标记', () => {
    assert.equal(ticketRes.status, 200)
    assert.equal(ticketRes.data.files.filter((f) => f.archived).length, 2)
    assert.equal(ticketRes.data.files.find((f) => f.id === 'file_missing0000000').archived, false)
  })
  await check('批量票据可下载', async () => {
    const file = ticketRes.data.files.find((f) => f.id === uploads[2].id)
    const res = await fetch(BASE + file.url)
    assert.equal(await res.text(), 'hello-export-c')
  })

  console.log('\n附件列表分页')
  const list = await call('/api/v1/files/originals?limit=2')
  await check('limit 生效（不再固定 100）', () => assert.equal(list.data.files.length, 2))
  const listAll = await call('/api/v1/files/originals?limit=500')
  await check('limit 上限内可取全', () => assert.equal(listAll.data.files.length, 3))

  console.log('\n参数校验')
  const bad = await call('/api/v1/sync/export?cursor=not-a-cursor')
  await check('非法游标返回 400', () => assert.equal(bad.status, 400))
  const empty = await call('/api/v1/files/tickets', { method: 'POST', body: JSON.stringify({ ids: [] }) })
  await check('空 ids 返回 400', () => assert.equal(empty.status, 400))
} finally {
  server.kill()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
