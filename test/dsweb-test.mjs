/**
 * 官方聊天记录拉取：用本地 mock 模拟 chat.deepseek.com（含文件服务），
 * 验证多账号、差异统计、合并、附件归档、定时与异步队列。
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
// 1x1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)
const TEXT_FILE = Buffer.from('#include <stdio.h>\nint main() { return 0; }\n', 'utf8')
const FILE_ID = 'file-ds0001'
const TEXT_ID = 'file-ds0002'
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
        fragments: [
          { type: 'REQUEST', content: '官方问题' },
          {
            type: 'FILE',
            files: [
              { id: FILE_ID, file_name: 'a.png', file_size: PNG.length, is_image: true, signed_path: '/file?file_id=ds0001&state=s1' },
              { id: TEXT_ID, file_name: 'hello.c', file_size: TEXT_FILE.length, is_image: false, signed_path: '/file?file_id=ds0002&state=s2' },
            ],
          },
        ],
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
  // 文件服务不带令牌
  if (url.pathname === '/api/file') {
    const ty = url.searchParams.get('ty')
    const id = url.searchParams.get('file_id')
    if (id === 'ds0002' && ty === 'r') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      res.end(TEXT_FILE)
      return
    }
    if (id === 'ds0001' && ty === 'p') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PNG)
      return
    }
    res.writeHead(400)
    res.end('bad ty')
    return
  }
  if (!/^Bearer (good-token|second-token|third-token|fourth-token)$/.test(auth)) {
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
  if (url.pathname === '/api/v0/file/fetch_files') {
    const ids = String(url.searchParams.get('file_ids') || '').split(',').filter(Boolean)
    const files = ids.map((id) => (id === TEXT_ID
      ? { id: TEXT_ID, file_name: 'hello.c', signed_path: '/file?file_id=ds0002&state=s2', status: 'SUCCESS' }
      : { id: FILE_ID, file_name: 'a.png', signed_path: '/file?file_id=ds0001&state=s1', status: 'SUCCESS' }))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: { files } } }))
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
    RELAY_DSWEB_FILES_BASE: 'http://127.0.0.1:19110/api',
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

const waitJob = async (id, rounds = 100) => {
  let job = null
  for (let i = 0; i < rounds; i += 1) {
    job = (await call(`/api/v1/dsweb/pull/${id}`)).data
    if (job.status !== 'running') return job
    await sleep(100)
  }
  return job
}

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'dsweb-test-123' }),
  })
  token = (await login.json()).token

  console.log('多账号')
  const bad = await call('/api/v1/dsweb/accounts', { method: 'POST', body: JSON.stringify({ token: 'bad-token' }) })
  await check('错误令牌返回 400', () => assert.equal(bad.status, 400))
  const good = await call('/api/v1/dsweb/accounts', {
    method: 'POST',
    body: JSON.stringify({ token: 'Bearer good-token', label: '工作号' }),
  })
  await check('添加第一个账号成功', () => assert.equal(good.status, 200))
  const second = await call('/api/v1/dsweb/accounts', {
    method: 'POST',
    body: JSON.stringify({ token: 'second-token', label: '生活号', isDefault: false }),
  })
  await check('添加第二个账号成功', () => assert.equal(second.status, 200))
  const accList = await call('/api/v1/dsweb/accounts')
  await check('账号列表 2 个且默认账号唯一', () => {
    assert.equal(accList.data.accounts.length, 2)
    assert.equal(accList.data.accounts.filter((a) => a.isDefault).length, 1)
    assert.equal(accList.data.accounts[0].label, '工作号')
  })
  console.log('作为特殊上游')
  const upstreams = await call('/api/v1/upstreams/all')
  const dsRow = (upstreams.data.upstreams || []).find((row) => row.accountId === good.data.id)
  await check('已配置的上游里出现 DS 网页账号', () => {
    assert.ok(dsRow, '找不到 dsweb 上游')
    assert.equal(dsRow.source, 'dsweb')
    assert.equal(dsRow.kind, 'dsweb')
    assert.equal(dsRow.priority, 50)
  })
  const renamed = await call('/api/v1/upstreams/' + encodeURIComponent(dsRow.id), {
    method: 'PATCH', body: JSON.stringify({ name: '工作号改名' }),
  })
  await check('上游改名同步账号备注', async () => {
    assert.equal(renamed.status, 200)
    const list = await call('/api/v1/dsweb/accounts')
    const hit = list.data.accounts.find((a) => a.id === good.data.id)
    assert.equal(hit.label, '工作号改名')
  })

  console.log('停用 DS 上游')
  await call('/api/v1/upstreams/' + encodeURIComponent(dsRow.id), {
    method: 'PATCH', body: JSON.stringify({ enabled: false }),
  })
  const disabledList = await call('/api/v1/upstreams/all')
  const disabledRow = disabledList.data.upstreams.find((row) => row.accountId === good.data.id)
  await check('停用后上游标记为关闭', () => assert.equal(disabledRow.enabled, false))
  const libWhileOff = await call('/api/v1/dsweb/library?refresh=1')
  await check('停用不影响同步聊天记录', () => assert.equal(libWhileOff.status, 200))
  await call('/api/v1/upstreams/' + encodeURIComponent(dsRow.id), {
    method: 'PATCH', body: JSON.stringify({ enabled: true }),
  })

  const asyncDefault = await call('/api/v1/dsweb/async')
  await check('异步拉取默认 120 秒', () => assert.equal(asyncDefault.data.intervalSec, 120))

  const status = await call('/api/v1/dsweb/status')
  await check('状态显示已连接并带账号', () => {
    assert.equal(status.data.connected, true)
    assert.equal(status.data.accounts.length, 2)
    assert.equal(status.data.accountId, good.data.id)
  })

  console.log('远端列表')
  const listed = await call('/api/v1/dsweb/sessions')
  await check('列出 4 条并归一化时间', () => {
    assert.equal(listed.data.sessions.length, 4)
    assert.equal(listed.data.sessions[0].updatedAt, 1791500500000)
  })

  console.log('拉取全部（含附件）')
  const started = await call('/api/v1/dsweb/pull', { method: 'POST', body: JSON.stringify({ all: true, mode: 'merge' }) })
  await check('任务已创建', () => assert.equal(started.status, 202))
  let job = await waitJob(started.data.job)
  await check('任务完成并导入 4 条', () => {
    assert.equal(job.status, 'done')
    assert.equal(job.imported, 4)
    assert.equal(job.failed, 0)
  })
  await check('图片与文本附件都下载归档', () => {
    // 两个唯一附件，其余会话复用同一份归档
    assert.ok(job.files >= 2, `files=${job.files}`)
    assert.equal(job.fileFailed, 0, JSON.stringify(job.fileErrors))
  })

  const local = await call('/api/v1/sync/sessions/ds_1')
  await check('正文/思考/搜索都入库', () => {
    const payload = local.data.payload
    assert.equal(payload.messages.length, 4)
    assert.equal(payload.messages[1].blocks[0].type, 'thinking')
    assert.equal(payload.messages[1].blocks[1].type, 'search')
  })
  await check('附件换成本地归档 id 且可下载', async () => {
    const files = local.data.payload.messages[0].files
    assert.equal(files.length, 2)
    for (const file of files) {
      assert.equal(file.archived, true)
      assert.ok(String(file.id).startsWith('file_'), `id=${file.id}`)
      assert.equal(file.remoteId.startsWith('file-'), true)
      const url = await call(`/api/v1/files/originals/${file.id}/url?type=download`)
      assert.equal(url.status, 200)
      assert.ok(url.data.url, '没有下载地址')
    }
  })

  console.log('批量导出覆盖官方会话')
  const exported = await call('/api/v1/sync/export?limit=50')
  const hit = (exported.data.items || []).find((item) => item.id === 'ds_1')
  await check('导出里带官方会话与附件票据', () => {
    assert.ok(hit, '导出找不到 ds_1')
    assert.ok(hit.files.length >= 2, `files=${hit.files.length}`)
    assert.ok(String(hit.files[0].url).includes('/api/v1/files/content'))
    assert.equal(hit.files[0].archived, true)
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
  job = await waitJob(again.data.job)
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
  job = await waitJob(onlyNew.data.job)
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
  job = await waitJob(inc.data.job)
  await check('只拉可同步的 2 条', () => {
    assert.equal(job.scope, 'syncable')
    assert.equal(job.total, 2)
    assert.equal(job.merged, 1)
    assert.equal(job.imported, 1)
  })
  const ds5 = await call('/api/v1/sync/sessions/ds_5')
  await check('新会话已入库', () => assert.equal(ds5.status, 200))

  console.log('按账号的定时设置')
  const savedSchedule = await call(`/api/v1/dsweb/accounts/${good.data.id}/schedule`, {
    method: 'PUT',
    body: JSON.stringify({ enabled: true, intervalSec: 1, mode: 'incremental' }),
  })
  await check('间隔被夹到最小 30 秒', () => {
    assert.equal(savedSchedule.data.enabled, true)
    assert.equal(savedSchedule.data.intervalSec, 30)
  })
  const otherSchedule = await call('/api/v1/dsweb/schedule?account=' + second.data.id)
  await check('另一个账号的定时不受影响', () => assert.equal(otherSchedule.data.enabled, false))
  const scheduleStatus = await call('/api/v1/dsweb/status')
  await check('状态里带当前账号的定时配置', () => assert.equal(scheduleStatus.data.schedule.mode, 'incremental'))

  console.log('定时任务触发')
  let autoRan = 0
  for (let i = 0; i < 20; i += 1) {
    const st = await call('/api/v1/dsweb/accounts')
    const row = st.data.accounts.find((a) => a.id === good.data.id)
    autoRan = Number(row?.schedule?.lastRun) || 0
    if (autoRan > 0) break
    await sleep(1000)
  }
  await check('调度器在 10 秒内触发过一次', () => assert.ok(autoRan > 0, 'lastRun 仍为 0'))

  console.log('异步拉取（全局）')
  // 第三个账号：全新的，用来验证「仅影响第一次拉取」的节奏
  const third = await call('/api/v1/dsweb/accounts', {
    method: 'POST',
    body: JSON.stringify({ token: 'third-token', label: '小号', isDefault: false }),
  })
  const asyncSaved = await call('/api/v1/dsweb/async', { method: 'PUT', body: JSON.stringify({ enabled: true, intervalSec: 1 }) })
  await check('异步设置已保存', () => {
    assert.equal(asyncSaved.data.enabled, true)
    assert.equal(asyncSaved.data.intervalSec, 1)
  })
  const paced = await call('/api/v1/dsweb/pull', {
    method: 'POST',
    body: JSON.stringify({ account: third.data.id, ids: ['ds_1', 'ds_2'], mode: 'merge' }),
  })
  await check('首次拉取按自定义秒数排队', () => assert.equal(paced.data.paceSec, 1))
  job = await waitJob(paced.data.job, 200)
  await check('异步任务跑完', () => assert.equal(job.status, 'done'))

  // 新账号的第一次拉取还在跑时，再来一个请求应进队列而不是 409
  const fourth = await call('/api/v1/dsweb/accounts', {
    method: 'POST',
    body: JSON.stringify({ token: 'fourth-token', label: '备用号', isDefault: false }),
  })
  const slow = await call('/api/v1/dsweb/pull', {
    method: 'POST',
    body: JSON.stringify({ account: fourth.data.id, ids: ['ds_1', 'ds_2', 'ds_3'], mode: 'merge' }),
  })
  const busy = await call('/api/v1/dsweb/pull', {
    method: 'POST',
    body: JSON.stringify({ account: fourth.data.id, ids: ['ds_4'] }),
  })
  await check('已有任务时进入队列', () => assert.equal(busy.data.queued, true))
  const accAfter = await call('/api/v1/dsweb/accounts')
  await check('队列里能看到等待任务', () => assert.ok((accAfter.data.queue || []).length >= 1))
  await waitJob(slow.data.job, 200)

  console.log('登录任务')
  const unknown = await call('/api/v1/dsweb/login/notexist000')
  await check('未知登录任务返回 404', () => assert.equal(unknown.status, 404))
  const cancelUnknown = await call('/api/v1/dsweb/login/notexist000/cancel', { method: 'POST', body: '{}' })
  await check('取消未知任务返回 404', () => assert.equal(cancelUnknown.status, 404))

  console.log('删除账号')
  const del = await call('/api/v1/upstreams/dsweb_' + second.data.id, { method: 'DELETE' })
  await check('从上游列表删除会一并删账号', () => assert.equal(del.status, 200))
  const afterDel = await call('/api/v1/dsweb/accounts')
  await check('列表少一个账号', () => assert.equal(afterDel.data.accounts.length, 3))
  const after = await call('/api/v1/dsweb/status?account=' + second.data.id)
  await check('指定已删账号返回未连接', () => assert.equal(after.data.connected, false))
} finally {
  server.kill()
  mock.close()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
