/**
 * 抄写时序：先落库、再补网页标题。
 * 直接走 Store + transcribe + renameSession，不依赖 DS 网页网络。
 *
 * 运行：node test/mirror-test.mjs
 */
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'

const DIR = './data-mirror'
rmSync(DIR, { recursive: true, force: true })
process.env.RELAY_DATA_DIR = DIR
process.env.RELAY_LOG_LEVEL = 'error'

const { Store } = await import('../src/store.mjs')
const { transcribe } = await import('../src/transcript.mjs')

const store = new Store()
const userId = store.listUsers()[0]?.id || (await store.createUser('admin', 'mirror-test-123', true)).id

let pass = 0
let fail = 0
const check = (name, fn) => {
  try {
    fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    fail += 1
    console.log(`  ✗ ${name}\n    ${error.message}`)
  }
}

const messages = [
  { role: 'user', text: '你是谁' },
  { role: 'assistant', text: '我是 DeepSeek AI 助手，由深度求索公司创造。' },
  { role: 'user', text: '？我上一句话发送了什么' },
]
const sessionId = 'mirror-session-1'

check('先落库：标题用首句兜底', () => {
  const row = transcribe(store, {
    userId,
    sessionId,
    messages,
    reply: '你上一句话发送的是：「你是谁」。',
    thinking: '',
    title: '',
    startedAt: Date.now(),
  })
  assert.ok(row, '没有写入')
  const payload = store.sessionPayload(store.getSession(userId, sessionId))?.payload
  assert.equal(payload.title, '你是谁')
  assert.equal(payload.messages.length, 4)
})

check('补网页标题：只改标题，消息不变', () => {
  const before = store.sessionPayload(store.getSession(userId, sessionId))?.payload
  const renamed = store.renameSession(userId, sessionId, '用户询问身份', '')
  assert.equal(renamed, '用户询问身份')
  const after = store.sessionPayload(store.getSession(userId, sessionId))?.payload
  assert.equal(after.title, '用户询问身份')
  assert.equal(after.messages.length, before.messages.length)
  assert.equal(after.messages[0].content ?? after.messages[0].text ?? '', before.messages[0].content ?? before.messages[0].text ?? '')
})

check('同名不重复写（避免无意义的 rev 变化）', () => {
  const row = store.getSession(userId, sessionId)
  const rev = row.rev
  assert.equal(store.renameSession(userId, sessionId, '用户询问身份', ''), null)
  assert.equal(store.getSession(userId, sessionId).rev, rev)
})

check('空标题不改', () => {
  assert.equal(store.renameSession(userId, sessionId, '   ', ''), null)
})

check('已删除的会话不会被改名', () => {
  store.upsertSession(userId, 'mirror-deleted', { deleted: true, payload: null })
  assert.equal(store.renameSession(userId, 'mirror-deleted', '不该出现', ''), null)
})

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
store.close?.()
rmSync(DIR, { recursive: true, force: true })
process.exit(fail === 0 ? 0 : 1)
