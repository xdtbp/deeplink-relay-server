import { writeFileSync } from 'node:fs'
const PORT = '9240'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
const page = targets.find((t) => t.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) }
})
const send = (method, params = {}) => new Promise((r) => {
  const i = ++id
  pending.set(i, r)
  ws.send(JSON.stringify({ id: i, method, params }))
})
const ev = async (exp) => {
  const r = await send('Runtime.evaluate', { expression: exp, returnByValue: true, awaitPromise: true })
  return r.result?.result?.value
}
let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

// 打开含代码块的会话（走 openChat）
await ev(`document.querySelector('[data-tab=chats]').click()`)
await sleep(700)
await ev(`(()=>{const i=[...document.querySelectorAll('.chat-item')].find(n=>n.textContent.includes('static非只赋初值')); if(i)i.click()})()`)
await sleep(1100)
const code = await ev(`JSON.stringify({
  codeBlocks: document.querySelectorAll('.md-code').length,
  bars: document.querySelectorAll('.md-code-bar').length,
  copyBtns: [...document.querySelectorAll('.md-code-bar button')].map(b=>b.textContent),
  highlighted: document.querySelectorAll('.md-code .tok-kw, .md-code .tok-str, .md-code .tok-num, .md-code .tok-com').length,
  preText: (document.querySelector('.md-code pre')||{}).textContent?.slice(0,80),
})`)
console.log('代码块:', code)
const c = JSON.parse(code)
check(c.codeBlocks > 0, '代码块渲染')
check(c.copyBtns.includes('复制'), '代码块有复制按钮')
check(c.highlighted > 0, '语法高亮生效', String(c.highlighted))
const shot1 = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('test/ui-v26-code.png', Buffer.from(shot1.result.data, 'base64'))

// 打开含附件的会话
await ev(`(()=>{const i=[...document.querySelectorAll('.chat-item')].find(n=>n.textContent.includes('线性代数')); if(i)i.click()})()`)
await sleep(1100)
const files = await ev(`JSON.stringify({
  fileLinks: document.querySelectorAll('a.file').length,
  hasDl: [...document.querySelectorAll('a.file .dl')].length,
  href: (document.querySelector('a.file')||{}).href,
})`)
console.log('附件:', files)
const f = JSON.parse(files)
check(f.fileLinks > 0, '附件渲染为可点击链接', String(f.fileLinks))
check(f.hasDl > 0, '附件有下载标记')
const shot2 = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('test/ui-v26-files.png', Buffer.from(shot2.result.data, 'base64'))

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
ws.close()
process.exit(fail ? 1 : 0)
