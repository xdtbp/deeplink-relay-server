/**
 * DS Web 协议适配的纯函数测试（不联网）。
 * 运行：node test/dsweb-proxy-test.mjs
 */
import assert from 'node:assert/strict'
import { applyPatch, buildPrompt, dataUrlToBlob } from '../src/dsweb-proxy.mjs'

let pass = 0
let fail = 0
const check = (name, fn) => {
  try { fn(); pass += 1; console.log(`  ✓ ${name}`) }
  catch (error) { fail += 1; console.log(`  ✗ ${name}\n    ${error.message}`) }
}

console.log('对话拼装')
check('不加系统提示与角色标签，按自然顺序拼接', () => {
  const prompt = buildPrompt([
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '第一问' },
    { role: 'assistant', content: '第一答' },
    { role: 'user', content: '第二问' },
  ])
  assert.equal(prompt, '第一问\n\n第一答\n\n第二问')
  assert.ok(!/系统|用户：|助手：/.test(prompt))
})

check('单轮直接就是用户原话', () => {
  const prompt = buildPrompt([{ role: 'user', content: '  帮我看看这段代码  ' }])
  assert.equal(prompt, '  帮我看看这段代码  ')
})
check('content 数组只取 text', () => {
  const prompt = buildPrompt([{ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }])
  assert.equal(prompt, '看图')
})

console.log('SSE patch')
const makeState = () => {
  const deltas = []
  return { state: { path: '', fragments: [], usage: 0, finished: false, onDelta: (k, t) => deltas.push([k, t]) }, deltas }
}
check('快照 + APPEND + 纯 v 续写', () => {
  const { state, deltas } = makeState()
  applyPatch(state, { v: { response: { fragments: [{ type: 'RESPONSE', content: '' }], accumulated_token_usage: 0 } } })
  applyPatch(state, { p: 'response/fragments/-1/content', o: 'APPEND', v: 'Hello' })
  applyPatch(state, { v: ' world' })
  assert.equal(state.fragments[0].content, 'Hello world')
  assert.deepEqual(deltas, [['text', 'Hello'], ['text', ' world']])
})
check('THINK 片段标记为 thinking', () => {
  const { state, deltas } = makeState()
  applyPatch(state, { v: { response: { fragments: [{ type: 'THINK', content: '想' }] } } })
  assert.equal(deltas[0][0], 'thinking')
})
check('BATCH 结束标记', () => {
  const { state } = makeState()
  applyPatch(state, { p: 'response', o: 'BATCH', v: [{ p: 'accumulated_token_usage', v: 65 }, { p: 'quasi_status', v: 'FINISHED' }] })
  assert.equal(state.finished, true)
  assert.equal(state.usage, 65)
})

console.log('附件解析')
check('data URL 解码', () => {
  const parsed = dataUrlToBlob('data:image/png;base64,aGVsbG8=')
  assert.equal(parsed.mime, 'image/png')
  assert.equal(parsed.data.toString(), 'hello')
})
check('非法 data URL 返回 null', () => assert.equal(dataUrlToBlob('https://example.com/a.png'), null))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
