/**
 * 会话结构规整：坏合并（回答在前 + 重复回答）、空提问、正常数据不受影响、导出合法。
 *
 * 运行：node test/session-shape-test.mjs
 */
import assert from 'node:assert/strict'
import { normalizeMessages } from '../src/session-shape.mjs'
import { buildDeepSeekSession } from '../src/export-deepseek.mjs'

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

const assistant = (text, at, extra = {}) => ({
  role: 'assistant', content: text, createdAt: at, status: 'done',
  blocks: [{ type: 'text', text }], ...extra,
})
const seq = (messages) => messages.map((m) => m.role[0]).join('')

console.log('坏合并：回答在前 + 同刻重复')
const broken = [
  { ...assistant('第一段回答', 1000, { blocks: [{ type: 'text', text: '第一段回答' }], content: '' }) },
  { ...assistant('第一段回答（带引用完整版）[citation:1]', 1000, { blocks: [{ type: 'text', text: '第一段回答（带引用完整版）[citation:1]' }], content: '第一段回答（带引用完整版）[citation:1]' }) },
  { role: 'user', content: '第一问', createdAt: 1005 },
  { ...assistant('第二段回答', 2000, { blocks: [{ type: 'text', text: '第二段回答' }], content: '第二段回答' }) },
  { ...assistant('第二段回答（完整）', 2000, { blocks: [{ type: 'text', text: '第二段回答（完整）' }], content: '第二段回答（完整）' }) },
  { role: 'user', content: '第二问', createdAt: 2005 },
]
const fixed = normalizeMessages(broken)
check('提问提前、重复合并', () => {
  assert.equal(seq(fixed), 'uaua')
  assert.equal(fixed[0].content, '第一问')
  assert.equal(fixed[2].content, '第二问')
  assert.ok(fixed[1].content.includes('完整版'), '保留更长文本')
  assert.equal(fixed.length, 4)
})
check('重新编号成线性链', () => {
  fixed.forEach((m, i) => {
    assert.equal(m.id, `m_${i + 1}`)
    assert.equal(m.parentId, i ? `m_${i}` : null)
  })
})
check('重复回答保留搜索块', () => {
  broken[0].blocks.push({ type: 'search', query: 'q', results: [] })
  const merged = normalizeMessages(broken)
  assert.ok((merged[1].blocks ?? []).some((b) => b.type === 'search'))
})

console.log('正常数据不受影响')
const normal = [
  { role: 'user', content: '问一', createdAt: 100 },
  { role: 'assistant', content: '答一', createdAt: 200, blocks: [{ type: 'text', text: '答一' }] },
  { role: 'user', content: '问二', createdAt: 3000 },
  { role: 'assistant', content: '答二', createdAt: 3100, blocks: [{ type: 'text', text: '答二' }] },
]
const same = normalizeMessages(normal)
check('顺序与条数保持原样', () => {
  assert.equal(same.length, normal.length)
  assert.equal(seq(same), 'uaua')
  assert.deepEqual(same.map((m) => m.content ?? ''), ['问一', '答一', '问二', '答二'])
})

console.log('边界情况')
check('空提问保留（维持角色交替），内容为空', () => {
  const list = normalizeMessages([
    { role: 'user', content: '', createdAt: 100 },
    { role: 'assistant', content: '答案', createdAt: 150, blocks: [{ type: 'text', text: '答案' }] },
    { role: 'user', content: '真问题', createdAt: 500 },
  ])
  assert.equal(seq(list), 'uau')
  assert.equal(list[0].content, '')
  assert.equal(list[2].content, '真问题')
})
check('没有提问的会话清空（导出会跳过）', () => {
  assert.deepEqual(normalizeMessages([{ role: 'assistant', content: 'x', createdAt: 1 }]), [])
})
check('等距回答归给更早的提问', () => {
  const list = normalizeMessages([
    { role: 'user', content: '问一', createdAt: 0 },
    { role: 'user', content: '问二', createdAt: 2000 },
    { role: 'assistant', content: '答', createdAt: 1000, blocks: [{ type: 'text', text: '答' }] },
  ])
  assert.equal(list[0].content, '问一')
  assert.equal(list[1].content, '答')
  assert.equal(list[2].content, '问二')
})

console.log('导出合法性')
const exported = buildDeepSeekSession({ id: 's1', title: 't', messages: normalizeMessages(broken) }, new Map())
check('首条 USER、片段非空、链完整', () => {
  const msgs = exported.session.messages
  assert.ok(msgs.length > 0)
  assert.equal(msgs[0].role, 'USER')
  for (const [i, m] of msgs.entries()) {
    assert.ok(Array.isArray(m.fragments) && m.fragments.length, '空片段')
    if (i === 0) assert.equal(m.parent_id, null)
    else assert.equal(m.parent_id, msgs[i - 1].id)
  }
  assert.equal(msgs.every((m, i) => i === 0 || m.parent_id === msgs[i - 1].id), true)
  assert.equal(exported.session.current_message_id, msgs[msgs.length - 1].id)
})

console.log('官方格式字段')
const withFile = buildDeepSeekSession({
  id: 's2', title: 't2', messages: normalizeMessages([
    { role: 'user', content: '', createdAt: 100, files: [{ id: '6ba873f2-a184', name: 'a.jpg', size: 10, isImage: true }] },
    { role: 'assistant', content: '', createdAt: 200, blocks: [] },
  ]),
}, new Map())
check('USER 带 thinking/search/token 字段（官方校验器要求）', () => {
  const user = withFile.session.messages[0]
  assert.equal(user.thinking_enabled, false)
  assert.equal(user.search_enabled, false)
  assert.equal(user.accumulated_token_usage, 0)
})
check('空回答也保留 RESPONSE，维持交替', () => {
  const msgs = withFile.session.messages
  assert.equal(msgs.length, 2)
  assert.equal(msgs[1].fragments[0].type, 'RESPONSE')
  assert.equal(msgs[1].role, 'ASSISTANT')
})
check('附件条目始终带 export_path 键', () => {
  const file = withFile.session.messages[0].fragments.find((f) => f.type === 'FILE').files[0]
  assert.ok('export_path' in file)
  assert.equal(file.export_path, null)
})

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
