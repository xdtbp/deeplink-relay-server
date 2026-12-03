/**
 * 导出 ↔ 导入 回环：坏合并会话经规整导出成官方 zip，再用导入器解析回去，
 * 验证消息顺序（提问在前）与思考/搜索片段完整。
 *
 * 运行：node test/export-roundtrip-test.mjs
 */
import assert from 'node:assert/strict'
import { Writable } from 'node:stream'
import { normalizeMessages } from '../src/session-shape.mjs'
import { buildDeepSeekSession } from '../src/export-deepseek.mjs'
import { ZipWriter } from '../src/zip-writer.mjs'
import { openZipBuffer, linearize } from '../src/archive-import.mjs'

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

const broken = [
  { role: 'assistant', content: '', createdAt: 1000, status: 'done',
    blocks: [{ type: 'search', query: 'q', results: [{ title: 't', url: 'https://e.com', snippet: 's' }] },
             { type: 'text', text: '第一段回答（带引用的完' }], thinking: null },
  { role: 'assistant', content: '第一段回答（带引用的完整版本）[citation:1]', createdAt: 1000, status: 'done',
    blocks: [{ type: 'text', text: '第一段回答（带引用的完整版本）[citation:1]' }], thinking: '想一想' },
  { role: 'user', content: '第一问', createdAt: 1005 },
  { role: 'assistant', content: '第二回答', createdAt: 2000, status: 'done',
    blocks: [{ type: 'text', text: '第二回答' }], thinking: null },
  { role: 'user', content: '第二问', createdAt: 2005 },
]

const normalized = normalizeMessages(broken)
const built = buildDeepSeekSession(
  { id: 'bad-session', title: '坏合并会话', createdAt: 1000, updatedAt: 3000, messages: normalized },
  new Map()
)

const chunks = []
const sink = new Writable({
  write(chunk, _enc, cb) { chunks.push(chunk); cb() },
})
const zip = new ZipWriter(sink)

;(async () => {
  try {
    await zip.addBuffer('manifest.json', JSON.stringify({ export_format_version: 3 }))
    await zip.addBuffer('chat_session_index.json', JSON.stringify([{
      id: built.session.id, title: built.session.title, pinned: false,
      message_count: built.session.messages.length,
      inserted_at: built.session.inserted_at, updated_at: built.session.updated_at,
    }]))
    await zip.addBuffer(`chat_sessions/${built.session.id}.json`, JSON.stringify(built.session))
    await zip.end()

    const archive = openZipBuffer(Buffer.concat(chunks))
    const sessionJson = JSON.parse(archive.read(`chat_sessions/${built.session.id}.json`).toString('utf8'))
    const line = linearize(sessionJson)

    check('会话 JSON 可解析并线性化', () => {
      assert.equal(line.length, normalized.length)
    })
    check('顺序为「提问 → 回答」', () => {
      assert.equal(line[0].role, 'USER')
      assert.equal(line[0].fragments.find((f) => f.type === 'REQUEST')?.content, '第一问')
      assert.equal(line[2]?.role, 'USER')
      assert.equal(line[2]?.fragments.find((f) => f.type === 'REQUEST')?.content, '第二问')
    })
    check('回答包含完整文本（不是被截断的部分）', () => {
      const responses = line.filter((m) => m.role === 'ASSISTANT')
        .flatMap((m) => m.fragments.filter((f) => f.type === 'RESPONSE').map((f) => f.content))
      assert.ok(responses.some((t) => t.includes('完整版本')))
      assert.equal(responses.some((t) => t.includes('带引用的完') && !t.includes('完整版本')), false, '重复的部分回答没有合并掉')
    })
    check('思考与搜索片段保留', () => {
      assert.ok(line.some((m) => m.fragments.some((f) => f.type === 'THINK')))
      assert.ok(line.some((m) => m.fragments.some((f) => f.type === 'TOOL_SEARCH')))
    })

    console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
    process.exit(fail === 0 ? 0 : 1)
  } catch (error) {
    console.log('  ✗ 回环异常\n   ', error.message)
    console.log(`\n结果：${pass} 通过 / ${fail + 1} 失败`)
    process.exit(1)
  }
})()
