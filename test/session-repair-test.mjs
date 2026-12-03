/**
 * 会话自愈：补消息 id、还原被误改的 updated_at、结构规整、幂等。
 *
 * 运行：node test/session-repair-test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const dir = mkdtempSync(path.join(tmpdir(), 'relay-repair-'))
process.env.RELAY_DATA_DIR = dir
process.env.RELAY_LOG_LEVEL = 'error'

const { Store } = await import('../src/store.mjs')
const { repairSessions } = await import('../src/session-repair.mjs')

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

const store = new Store(path.join(dir, 'relay.db'))
const user = await store.createUser('repair-user', 'repair-test-123', true)
const T = 1790000000000
const payload = {
  id: 's-repair',
  title: '测试会话',
  createdAt: T,
  updatedAt: T,
  messages: [
    { role: 'assistant', content: '回答一', createdAt: T + 5, blocks: [{ type: 'text', text: '回答一' }] },
    { role: 'user', content: '提问一', createdAt: T + 10, files: [] },
  ],
}
store.upsertSession(user.id, 's-repair', { baseRev: 0, updatedAt: T, payload, force: true })

console.log('首次修复：补 id + 归位')
const first = repairSessions(store, user.id)
await check('检测到缺 id 并补齐', () => {
  assert.equal(first.fixedIds, 1)
  const p = store.sessionPayload(store.getSession(user.id, 's-repair')).payload
  assert.deepEqual(p.messages.map((m) => m.id), ['m_1', 'm_2'])
  assert.deepEqual(p.messages.map((m) => m.role), ['user', 'assistant'])
})
await check('updated_at 未被改动', () => {
  assert.equal(store.getSession(user.id, 's-repair').updated_at, T)
})

console.log('模拟被误改成当前时间')
store.upsertSession(user.id, 's-repair', {
  baseRev: store.getSession(user.id, 's-repair').rev,
  updatedAt: Date.now(),
  payload: { ...store.sessionPayload(store.getSession(user.id, 's-repair')).payload },
  force: true,
})
const second = repairSessions(store, user.id)
await check('时间按 payload.updatedAt 还原', () => {
  assert.equal(second.restoredAt, 1)
  assert.equal(store.getSession(user.id, 's-repair').updated_at, T)
})

console.log('幂等')
const third = repairSessions(store, user.id)
await check('再次执行不改任何东西', () => {
  assert.deepEqual(third, { scanned: 1, changed: 0, fixedIds: 0, restoredAt: 0 })
})

store.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
