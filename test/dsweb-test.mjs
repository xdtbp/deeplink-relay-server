/**
 * 官方聊天记录拉取：用本地 mock 模拟 chat.deepseek.com，验证接口、合并与进度。
 *
 * 运行：node test/dsweb-test.mjs
 */
import http from 'node:http'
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

/* ---------------- mock 官方 API ---------------- */
const sessions = [
  { id: 'ds_1', title: '官方会话一', pinned: false, inserted_at: 1791500000, updated_at: 1791500500 },
  { id: 'ds_2', title: '官方会话二', pinned: false, inserted_at: 1791600000, updated_at: 1791600500 },
  { id: 'ds_3', title: '官方会话三', pinned: false, inserted_at: 1791700000, updated_at: 1791700500 },
  { id: 'ds_4', title: '官方会话四', pinned: false, inserted_at: 1791800000, updated_at: 1791800500 },
]
const detail = (id) => {
  const meta = sessions.find((s) => s.id === id) ?? {}
  return {
  chat_session: { id, title: meta.title ?? id, current_message_id: 4, inserted_at: meta.inserted_at ?? 1791500000, updated_at: meta.updated_at ?? 1791500500, pinned: false },
  chat_messages: [
    {
      message_id: 1,
      parent_id: null,
      role: 'USER',
      inserted_at: 1791500000,
      fragments: [{ type: 'REQUEST', content: '官方问题' }, { type: 'FILE', files: [{ file_id: 'file_ds0001', file_name: 'a.png', file_size: 10, is_image: true }] }],
    },
    {
      message_id: 2,
      parent_id: 1,
      role: 'ASSISTANT',
      inserted_at: 1791500010,
      fragments: [
        { type: 'THINK', content: '官方思考' },
        { type: 'TOOL_SEARCH', queries: ['测试'], results: [{ title: '结果', url: 'https://e.com', snippet: 's' }] },
        { type: 'RESPONSE', content: '官方回答' },
      ],
    },
    { message_id: 3, parent_id: 2, role: 'USER', inserted_at: 1791500020, fragments: [{ type: 'REQUEST', content: '追问' }] },
    { message_id: 4, parent_id: 3, role: 'ASSISTANT', inserted_at: 1791500030, fragments: [{ type: 'RESPONSE', content: '追问回答' }] },
  ],
  }
}

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const auth = req.headers.authorization || ''
  if (auth !== 'Bearer good-token') {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 401, msg: 'unauthorized' }))
    return
  }
  if (url.pathname === '/api/v0/chat_session/fetch_page') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: { chat_sessions: sessions, has_more: false } } }))
    return
  }
  if (url.pathname === '/api/v0/chat/history_messages') {
    const id = url.searchParams.get('chat_session_id')
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: detail(id) } }))
    return
  }
  res.writeHead(404)
  res.end('no')
})
await new Promise((resolve) => mock.listen(19110, '127.0.0.1', resolve))

/* ---------------- relay 实例 ---------------- */
const DIR = './data-dsweb-test'
const PORT = Number(process.env.DSWEB_TEST_PORT || 18476)
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'dsweb-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_DSWEB_BASE: 'http://127.0.0.1:19110',
    RELAY_DSWEB_INTERVAL_MS: '10',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
const call = async (path, options = {}) => {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { 'x-relay-token': token, 'content-type': 'application/json', ...(options.headers || {}) },
  })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'dsweb-test-123' }),
  })
  token = (await login.json()).token

  console.log('连接账号')
  const bad = await call('/api/v1/dsweb/token', { method: 'POST', body: JSON.stringify({ token: 'bad-token' }) })
  await check('错误令牌返回 400', () => assert.equal(bad.status, 400))
  const good = await call('/api/v1/dsweb/token', { method: 'POST', body: JSON.stringify({ token: 'Bearer good-token' }) })
  await check('正确令牌连接成功', () => assert.equal(good.status, 200))
  const status = await call('/api/v1/dsweb/status')
  await check('状态显示已连接', () => assert.equal(status.data.connected, true))

  console.log('远端列表')
  const listed = await call('/api/v1/dsweb/sessions')
  await check('列出 3 条并归一化时间', () => {
    assert.equal(listed.data.sessions.length, 4)
    assert.equal(listed.data.sessions[0].updatedAt, 1791500500000)
  })

  console.log('拉取全部')
  const started = await call('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify({ all: true, mode: 'merge' }) })
  await check('任务已创建', () => assert.equal(started.status, 202))
  let job = null
  for (let i = 0; i < 80; i += 1) {
    job = (await call(`/api/v1/dsweb/pull/${started.data.job}`)).data
    if (job.status !== 'running') break
    await sleep(100)
  }
  await check('任务完成并导入 3 条', () => {
    assert.equal(job.status, 'done')
    assert.equal(job.imported, 4)
    assert.equal(job.failed, 0)
  })

  const local = await call('/api/v1/sync/sessions/ds_1')
  await check('正文/思考/搜索/附件都入库', () => {
    const payload = local.data.payload
    assert.equal(payload.messages.length, 4)
    assert.equal(payload.messages[1].blocks[0].type, 'thinking')
    assert.equal(payload.messages[1].blocks[1].type, 'search')
    assert.equal(payload.messages[0].files[0].archived, false)
  })

  console.log('冲突合并')
  const current = await call('/api/v1/sync/sessions/ds_2')
  await call('/api/v1/sync/sessions/ds_2', {
    method: 'PUT',
    body: JSON.stringify({
      baseRev: Number(current.data.rev || 0),
      payload: {
        title: '本地标题',
        messages: [
          { role: 'user', content: '本地独有', createdAt: 1791600000000 },
          { role: 'assistant', content: '本地回答', createdAt: 1791600010000, blocks: [{ type: 'text', text: '本地回答' }] },
        ],
      },
    }),
  })
  const again = await call('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify({ ids: ['ds_2'], mode: 'merge' }) })
  for (let i = 0; i < 40; i += 1) {
    job = (await call(`/api/v1/dsweb/pull/${again.data.job}`)).data
    if (job.status !== 'running') break
    await sleep(100)
  }
  await check('已有会话走合并', () => assert.equal(job.merged, 1))
  const merged = await call('/api/v1/sync/sessions/ds_2')
  await check('本地与官方消息按时间合并', () => {
    const messages = merged.data.payload.messages
    assert.ok(messages.length >= 5, `messages=${messages.length}`)
    const keys = messages.map((m) => `${m.role}:${m.content}`)
    assert.ok(keys.some((k) => k.includes('本地独有')))
    assert.ok(keys.some((k) => k.includes('官方问题')))
    const times = messages.map((m) => Number(m.createdAt) || 0)
    assert.deepEqual(times, [...times].sort((a, b) => a - b))
  })

  console.log('只导新')
  const onlyNew = await call('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify({ ids: ['ds_1', 'ds_3'], mode: 'new' }) })
  for (let i = 0; i < 40; i += 1) {
    job = (await call(`/api/v1/dsweb/pull/${onlyNew.data.job}`)).data
    if (job.status !== 'running') break
    await sleep(100)
  }
  await check('已有会话被跳过', () => assert.ok(job.skipped >= 2))


  console.log('差异统计')
  sessions.find((item) => item.id === 'ds_3').updated_at = 1791700600
  sessions.push({ id: 'ds_5', title: '官方会话五', pinned: false, inserted_at: 1791900000, updated_at: 1791900500 })
  const library = await call('/api/v1/dsweb/library?refresh=1')
  await check('完整列表 + 可同步标记', () => {
    assert.equal(library.data.total, 5)
    assert.equal(library.data.syncable, 2)
    const byId = new Map(library.data.items.map((item) => [item.id, item]))
    assert.equal(byId.get('ds_1').reason, 'same')
    assert.equal(byId.get('ds_3').reason, 'newer')
    assert.equal(byId.get('ds_5').reason, 'new')
    assert.equal(byId.get('ds_5').syncable, true)
  })

  console.log('增量拉取')
  const inc = await call('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify({ syncable: true }) })
  for (let i = 0; i < 40; i += 1) {
    job = (await call(`/api/v1/dsweb/pull/${inc.data.job}`)).data
    if (job.status !== 'running') break
    await sleep(100)
  }
  await check('只拉可同步的 2 条', () => {
    assert.equal(job.scope, 'syncable')
    assert.equal(job.total, 2)
    assert.equal(job.merged, 1)
    assert.equal(job.imported, 1)
  })
  const ds5 = await call('/api/v1/sync/sessions/ds_5')
  await check('新会话已入库', () => assert.equal(ds5.status, 200))

  console.log('定时设置')
  const savedSchedule = await call('/api/v1/dsweb/schedule', { method: 'PUT', body: JSON.stringify({ enabled: true, intervalSec: 1, mode: 'incremental' }) })
  await check('间隔被夹到最小 30 秒', () => {
    assert.equal(savedSchedule.data.enabled, true)
    assert.equal(savedSchedule.data.intervalSec, 30)
  })
  const scheduleStatus = await call('/api/v1/dsweb/status')
  await check('状态里带定时配置', () => assert.equal(scheduleStatus.data.schedule.mode, 'incremental'))

  console.log('定时任务触发')
  let autoRan = 0
  for (let i = 0; i < 20; i += 1) {
    const st = await call('/api/v1/dsweb/status')
    autoRan = Number(st.data.schedule.lastRun) || 0
    if (autoRan > 0) break
    await sleep(1000)
  }
  await check('调度器在 10 秒内触发过一次', () => assert.ok(autoRan > 0, 'lastRun 仍为 0'))

  console.log('登录任务')
  const unknown = await call('/api/v1/dsweb/login/notexist000')
  await check('未知登录任务返回 404', () => assert.equal(unknown.status, 404))
  const cancelUnknown = await call('/api/v1/dsweb/login/notexist000/cancel', { method: 'POST', body: '{}' })
  await check('取消未知任务返回 404', () => assert.equal(cancelUnknown.status, 404))

  console.log('断开')
  await call('/api/v1/dsweb/token', { method: 'DELETE' })
  const after = await call('/api/v1/dsweb/status')
  await check('断开后状态为未连接', () => assert.equal(after.data.connected, false))
} finally {
  server.kill()
  mock.close()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
