/**
 * 端到端：模拟客户端上传图片 + 带 ?files= 发起对话请求，
 * 验证中继抄写的存档里 files[].id 就是归档 id（WebUI 靠它取原图）。
 *
 * 用 mock 上游，避免真的打 DeepSeek。
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18690
const UPSTREAM = 18691
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

// mock 上游：返回一个最简 OpenAI 流
const upstream = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: '收到图片' } }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }))
  })
})
await new Promise((r) => upstream.listen(UPSTREAM, '127.0.0.1', r))

const dir = mkdtempSync(join(tmpdir(), 'relay-e2e-'))
const env = {
  ...process.env,
  RELAY_PORT: String(PORT),
  RELAY_HOST: '127.0.0.1',
  RELAY_DATA_DIR: dir,
  RELAY_FILES_DIR: join(dir, 'files'),
  RELAY_ADMIN_PASSWORD: 'e2e12345',
  RELAY_LOG_LEVEL: 'error',
  // 测试用 mock 上游在 127.0.0.1，需要放开内网限制
  RELAY_ALLOW_PRIVATE_UPSTREAM: '1',
}
const child = spawn(process.execPath, ['src/server.mjs'], { env, stdio: 'ignore' })
await sleep(2500)

try {
  // 登录
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'e2e12345', device: 'e2e' }),
  }).then((r) => r.json())
  check(Boolean(login.token), '登录拿到令牌')
  const token = login.token
  const H = { 'x-relay-token': token }

  // 建一个上游指向 mock
  const up = await fetch(`${BASE}/api/v1/upstreams`, {
    method: 'POST', headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'mock', baseUrl: `http://127.0.0.1:${UPSTREAM}/v1`, isDefault: true }),
  }).then((r) => r.json())
  check(Boolean(up.upstream?.id), '创建上游', JSON.stringify(up).slice(0, 120))

  // 上传图片
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  const upload = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST',
    headers: { ...H, 'content-type': 'image/png', 'x-file-name': encodeURIComponent('测试图片.png'), 'x-file-mime': 'image/png' },
    body: png,
  }).then((r) => r.json())
  check(Boolean(upload.file?.id), '上传图片得到归档 id', JSON.stringify(upload).slice(0, 120))
  check(upload.file?.name === '测试图片.png', '文件名已解码（不是 %E6%B5%8B…）', upload.file?.name)
  const fileId = upload.file.id

  // 带 files 参数发起对话
  const sessionId = 'e2e-session-0001'
  const filesMap = JSON.stringify({ 0: [fileId] })
  const chat = await fetch(`${BASE}/api/v1/proxy/v1/chat/completions?session_id=${sessionId}&files=${encodeURIComponent(filesMap)}`, {
    method: 'POST',
    headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
          { type: 'text', text: '这张图是什么' },
        ],
      }],
    }),
  })
  check(chat.ok, '代理转发成功', String(chat.status))
  await sleep(900)

  // 检查抄写结果
  const detail = await fetch(`${BASE}/api/v1/sync/sessions/${sessionId}`, { headers: H }).then((r) => r.json())
  const msgs = detail.payload?.messages ?? []
  const userMsg = msgs.find((m) => m.role === 'user')
  console.log('  抄写到的 files:', JSON.stringify(userMsg?.files))
  check(userMsg?.files?.[0]?.id === fileId, '存档里图片带上了归档 id', userMsg?.files?.[0]?.id)
  check(Boolean(userMsg?.files?.[0]?.kind === 'image'), '类型识别为 image')

  // 用该 id 换签名地址（WebUI 取缩略图的路径）
  const signed = await fetch(`${BASE}/api/v1/files/originals/${encodeURIComponent(fileId)}/url?type=inline`, { headers: H }).then((r) => r.json())
  check(Boolean(signed.url), '能换取签名地址', JSON.stringify(signed).slice(0, 100))
  const content = await fetch(`${BASE}${signed.url}`)
  check(content.ok, '签名地址可直接取到原图', String(content.status))
} finally {
  child.kill()
  upstream.close()
  await sleep(300)
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
