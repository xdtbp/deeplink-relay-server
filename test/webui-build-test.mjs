/**
 * WebUI 产出自检：把渲染出的 HTML 里的内联脚本丢给 V8 编译一次。
 * 专门拦「模板字符串吃反斜杠」这类只在运行期才暴露的语法错误——
 * node --check 检查的是 webui.mjs 本身，查不出内层脚本被转义破坏。
 */
import vm from 'node:vm'
import { renderWebUi } from '../src/webui.mjs'

const html = renderWebUi({ nonce: 'test' })
const scripts = []
const re = /<script nonce="[^"]*">([\s\S]*?)<\/script>/g
let m
while ((m = re.exec(html))) scripts.push(m[1])

if (!scripts.length) {
  console.error('FAIL 没有找到内联脚本')
  process.exit(1)
}

let failed = 0
scripts.forEach((src, i) => {
  const lineOffset = html.slice(0, html.indexOf(src)).split('\n').length - 1
  try {
    new vm.Script(src, { filename: `inline-${i}.js` })
  } catch (error) {
    failed += 1
    console.error(`FAIL 内联脚本 #${i} 语法错误：${error.message}`)
    const at = /\n\s*\^/.exec(String(error.stack ?? ''))
    const stackLine = String(error.stack ?? '').split('\n').slice(0, 6).join('\n')
    console.error(stackLine)
    console.error(`提示：脚本起始于 HTML 第 ${lineOffset} 行`)
    if (at) console.error('（上面的 ^ 指向出错位置）')
  }
})

if (failed) process.exit(1)
console.log(`OK 内联脚本 ${scripts.length} 段编译通过（HTML ${html.length} 字节）`)
