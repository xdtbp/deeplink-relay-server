/** 验证：客户端通过 ?files= 传来的归档 id 能回填到抄写的 files[].id */
import { parseRequestMessages } from '../src/transcript.mjs'

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const body = JSON.stringify({
  messages: [
    {
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA' } },
        { type: 'text', text: '看图' },
      ],
    },
    { role: 'assistant', content: [{ type: 'text', text: '收到' }] },
    {
      role: 'user',
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg' } }],
    },
  ],
})

console.log('=== 带归档 id ===')
const withIds = parseRequestMessages(body, { 0: ['f_aaa111'], 2: ['f_bbb222'] })
console.log(JSON.stringify(withIds.map((m) => ({ role: m.role, files: m.files })), null, 2))
check(withIds[0].files[0].id === 'f_aaa111', '第 0 条消息图片带上归档 id', withIds[0].files[0]?.id)
check(withIds[1].files.length === 0 && withIds[1].role === 'assistant', '助手消息无附件')
check(withIds[2].files[0].id === 'f_bbb222', '第 2 条消息图片带上归档 id', withIds[2].files[0]?.id)
check(withIds[0].files[0].kind === 'image', '文件类型正确')

console.log('\n=== 不带归档 id（旧客户端）===')
const noIds = parseRequestMessages(body)
check(noIds[0].files[0].id === '', 'id 为空但不崩', JSON.stringify(noIds[0].files[0]))
check(noIds.length === 3, '消息条数不变')

console.log('\n=== 脏数据 ===')
const dirty = parseRequestMessages(body, { 0: [null, 123], 1: 'not-array', abc: ['x'] })
check(dirty[0].files[0].id === '', '非法 id 被忽略')
check(dirty.length === 3, '脏数据不影响解析')

console.log('\n=== 无 files 参数但 content 含图片 ===')
const plain = parseRequestMessages(body, null)
check(plain[0].files.length === 1, '仍然识别出图片元数据')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
