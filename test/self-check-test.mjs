/**
 * 回归哨兵：把「曾经删错/漏导入」的点钉成断言，防止同一个坑踩第二次。
 * 这些都是纯静态检查，跑得很快，放在任何测试之前都行。
 *
 * 运行：node test/self-check-test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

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
const read = (path) => readFileSync(path, 'utf8')

check('dsweb 响应 id 有声明（漏了会让客户端报 id is not defined）', () => {
  const src = read('src/dsweb-proxy.mjs')
  assert.match(src, /const id = `chatcmpl-/)
  assert.match(src, /import \{ randomUUID \} from 'node:crypto'/)
})

check('transcript 引入了标题清洗（漏了会让抄写整体抛错）', () => {
  const src = read('src/transcript.mjs')
  assert.match(src, /import \{ cleanSessionTitle \} from '\.\/session-title\.mjs'/)
})

check('转录解析支持 OpenAI 非流式回复', () => {
  const src = read('src/transcript.mjs')
  assert.match(src, /choices\?\.\[0\]\?\.message/)
})

check('上游标签栏有点击绑定（删旧代码时误删过）', () => {
  const src = read('src/webui.mjs')
  assert.match(src, /tabs\.addEventListener\('click', function \(e\) \{[\s\S]{0,200}switchUpTab/)
})

check('连通性/服务调度包在 configured 面板里', () => {
  const src = read('src/webui.mjs')
  assert.match(src, /<div class="tab-panel" data-upanel="configured">/)
})

check('设置页第一个卡片是显示身份', () => {
  const src = read('src/webui.mjs')
  const start = src.indexOf('<section data-view="settings"')
  const card = src.indexOf('id="identityCard"', start)
  const firstCard = src.indexOf('<div class="card"', start)
  assert.ok(card > 0 && firstCard > 0, '找不到身份卡片')
  assert.ok(src.slice(firstCard, firstCard + 120).includes('identityCard'), 'identityCard 不是设置页第一张卡片')
})

check('压缩面板没有终端式日志块', () => {
  const src = read('src/webui.mjs')
  assert.ok(!src.includes('id="czLog"'))
  assert.ok(!src.includes('czLogAdd'))
})

check('前端注册了运行时错误上报', () => {
  const src = read('src/webui.mjs')
  assert.match(src, /reportClientError/)
  assert.match(src, /'\/web\/client-error'/)
})

check('服务端有前端错误接收端点', () => {
  const src = read('src/routes.mjs')
  assert.match(src, /url\.pathname === '\/web\/client-error'/)
})

check('store 有 v19 标题迁移', () => {
  const src = read('src/store.mjs')
  assert.match(src, /#migrateV19\(\)/)
})

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
