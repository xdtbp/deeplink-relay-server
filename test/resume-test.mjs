/**
 * SSE 断点续推端到端：假上游逐帧输出，客户端中途断开后带 Last-Event-ID 重连，
 * 验证：1) 不重复打上游；2) 从游标接回、无丢帧；3) relay_end 正常收场。
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { streamBuffer, encodeFrame } from '../src/stream-buffer.mjs'

const upstreamHits = []
const upstream = createServer((req, res) => {
  upstreamHits.push(req.url)
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  let n = 0
  const timer = setInterval(() => {
    n += 1
    res.write(encodeFrame({ event: 'content_block_delta', data: JSON.stringify({ index: 0, delta: { text: `t${n}` } }) }))
    if (n >= 12) {
      clearInterval(timer)
      res.write(encodeFrame({ event: 'message_stop', data: '{}' }))
      res.end()
    }
  }, 60)
  req.on('close', () => clearInterval(timer))
})

const listen = (server, port) => new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
await listen(upstream, 19191)

const BASE = process.env.BASE ?? 'http://127.0.0.1:18443'
const KEY = process.env.RELAY_PASSWORD ?? 'resume-test'

const login = async () => {
  const r = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: KEY, device: 'resume-test' }),
  })
  return (await r.json()).token
}

const token = await login()
const streamId = 'resume_test_0001'
const body = {
  model: 'deepseek-chat',
  messages: [{ role: 'user', content: 'hi' }],
  max_tokens: 32,
}

let passed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    console.log('PASS  ', name, detail)
    passed += 1
  } else {
    console.error('FAIL  ', name, detail)
    process.exitCode = 1
  }
}

const readFrames = async (response, count) => {
  const frames = []
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let split
    while ((split = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, split)
      buffer = buffer.slice(split + 2)
      const id = /^id:\s*(\d+)/m.exec(block)?.[1]
      const event = /^event:\s*(\S+)/m.exec(block)?.[1]
      const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
      if (event) frames.push({ id: Number(id ?? 0), event, data })
    }
    if (frames.length >= count) break
  }
  return frames
}

try {
  // 第一次请求：只读 3 帧就断开
  const first = await fetch(`${BASE}/api/v1/proxy/anthropic/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-relay-token': token,
      'x-relay-stream-id': streamId,
      'x-relay-upstream': 'resume-mock',
    },
    body: JSON.stringify(body),
  })
  check('首次请求 200', first.status === 200, `status=${first.status}`)
  const firstFrames = await readFrames(first, 4)
  const deltaFrames = firstFrames.filter((f) => f.event === 'content_block_delta')
  check('首批帧到达', deltaFrames.length >= 2, `frames=${deltaFrames.length}`)
  const cursor = deltaFrames.at(-1)?.id ?? 0
  check('帧带递增 id', cursor > 0, `cursor=${cursor}`)

  // 生产者继续跑，等几帧缓冲
  await new Promise((r) => setTimeout(r, 500))

  // 第二次请求：带 Last-Event-ID 续推
  const hitsBefore = upstreamHits.length
  const second = await fetch(`${BASE}/api/v1/proxy/anthropic/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      'x-relay-token': token,
      'x-relay-stream-id': streamId,
      'last-event-id': String(cursor),
    },
    body: JSON.stringify(body),
  })
  check('续推请求 200', second.status === 200, `status=${second.status}`)
  const secondFrames = await readFrames(second, 40)
  const resumed = secondFrames.filter((f) => f.event === 'content_block_delta')
  check('续推从游标之后接回', resumed.length > 0 && resumed[0].id > cursor, `first=${resumed[0]?.id} cursor=${cursor}`)
  check('续推帧 id 连续', resumed.every((f, i) => i === 0 || f.id === resumed[i - 1].id + 1), `count=${resumed.length}`)
  check('续推未重复打上游', upstreamHits.length === hitsBefore, `hits ${hitsBefore}→${upstreamHits.length}`)
  check('收到 message_stop', secondFrames.some((f) => f.event === 'message_stop'))
  check('收到 relay_end', secondFrames.some((f) => f.event === 'relay_end'))
} finally {
  upstream.close()
  streamBuffer.close()
}

console.log(`\n${passed} 项通过`)
