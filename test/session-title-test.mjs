/**
 * 会话标题清洗单测。
 * 运行：node test/session-title-test.mjs
 */
import assert from 'node:assert/strict'
import { cleanSessionTitle } from '../src/session-title.mjs'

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

check('网页元信息标题取首条消息', () => {
  assert.equal(cleanSessionTitle('2026-12-06,星期日,,Web,中文\n\n你是谁\n\n我是'), '你是谁')
})

check('单行元信息 + 内容也能剥掉', () => {
  assert.equal(cleanSessionTitle('2026-12-06,星期日,,Web,中文 你是谁 我是'), '你是谁')
})

check('普通标题保持原样', () => {
  assert.equal(cleanSessionTitle('AI API协议总结'), 'AI API协议总结')
  assert.equal(cleanSessionTitle('你好'), '你好')
  assert.equal(cleanSessionTitle('星期计算原理'), '星期计算原理')
})

check('纯元信息标题回退到 fallback', () => {
  assert.equal(cleanSessionTitle('2026-12-06,星期日,,Web,中文', '首句'), '首句')
  assert.equal(cleanSessionTitle('2026-12-06,星期日,,Web,中文'), '')
})

check('空标题回退', () => {
  assert.equal(cleanSessionTitle('', '兜底'), '兜底')
  assert.equal(cleanSessionTitle(null, '兜底'), '兜底')
})

check('超长标题被截断到 60 字', () => {
  const long = '很长的标题'.repeat(20)
  assert.ok(cleanSessionTitle(long).length <= 60)
})

check('幂等：清洗过的标题再洗一次不变', () => {
  const once = cleanSessionTitle('2026-12-06,星期日,,Web,中文\n\n你是谁\n\n我是')
  assert.equal(cleanSessionTitle(once), once)
})

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
