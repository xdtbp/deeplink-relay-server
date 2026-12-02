/**
 * 语音实验接口：用本地 mock 的 ASR WebSocket + TTS voices 验证链路，
 * 不依赖真实账号，也不会触发官方风控。
 *
 * 运行：node test/dsweb-voice-test.mjs
 */
import http from 'node:http'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'

let pass = 0
let fail = 0
const check = async (name, fn) => {
  try {
    await fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    fail += 1
    console.log(`  ✗ ${name}\n    ${error.message}`)
  }
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const encodeFrame = (opcode, payload) => {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8')
  let head
  if (data.length < 126) {
    head = Buffer.from([0x80 | opcode, data.length])
  } else if (data.length < 65536) {
    head = Buffer.alloc(4)
    head[0] = 0x80 | opcode
    head[1] = 126
    head.writeUInt16BE(data.length, 2)
  } else {
    head = Buffer.alloc(10)
    head[0] = 0x80 | opcode
    head[1] = 127
    head.writeBigUInt64BE(BigInt(data.length), 2)
  }
  return Buffer.concat([head, data])
}

const sessions = [
  { id: 'ds_1', title: '语音测试', pinned: false, inserted_at: 1791500000, updated_at: 1791500500 },
]

const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const auth = req.headers.authorization || ''
  if (auth !== 'Bearer good-token') {
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 401, msg: 'unauthorized' }))
    return
  }
  if (url.pathname === '/api/v0/chat_session/fetch_page') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: { chat_sessions: sessions, has_more: false } } }))
    return
  }
  if (url.pathname === '/api/v0/chat/tts/voices') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      code: 0,
      data: { biz_code: 0, biz_data: { voices: [
        { voice_id: 'mira', name_i18n: { zh: '贝壳', en: 'Mira' }, description_i18n: { zh: '百变活泼' }, gender: 'female', languages: ['zh', 'en'] },
      ] } },
    }))
    return
  }
  res.writeHead(404)
  res.end('no')
})

let wsOpened = 0
let binaryBytes = 0
mock.on('upgrade', (req, socket) => {
  if (!req.url.startsWith('/api/v0/asr/ws')) {
    socket.destroy()
    return
  }
  const key = req.headers['sec-websocket-key']
  const accept = createHash('sha1').update(key + WS_GUID).digest('base64')
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  )
  wsOpened += 1
  socket.write(encodeFrame(1, JSON.stringify({ type: 'start', audio_id: 'mock-audio' })))

  let buffer = Buffer.alloc(0)
  const onData = (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 2) {
      const opcode = buffer[0] & 0x0f
      const masked = (buffer[1] & 0x80) !== 0
      let len = buffer[1] & 0x7f
      let offset = 2
      if (len === 126) {
        if (buffer.length < 4) return
        len = buffer.readUInt16BE(2)
        offset = 4
      } else if (len === 127) {
        if (buffer.length < 10) return
        len = Number(buffer.readBigUInt64BE(2))
        offset = 10
      }
      const maskLen = masked ? 4 : 0
      if (buffer.length < offset + maskLen + len) return
      const mask = masked ? buffer.subarray(offset, offset + 4) : null
      const payload = Buffer.from(buffer.subarray(offset + maskLen, offset + maskLen + len))
      if (mask) for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4]
      buffer = buffer.subarray(offset + maskLen + len)

      if (opcode === 2) {
        binaryBytes += payload.length
        // 收够 1 秒 16k PCM 就回结果
        if (binaryBytes >= 32000) {
          socket.write(encodeFrame(1, JSON.stringify({ type: 'partial', text: '你好' })))
          socket.write(encodeFrame(1, JSON.stringify({ type: 'final', text: '你好，这是一段测试语音' })))
        }
      }
      if (opcode === 1) {
        try {
          const msg = JSON.parse(payload.toString('utf8'))
          if (msg.type === 'end' && !binaryBytes) {
            socket.write(encodeFrame(1, JSON.stringify({ type: 'end', code: 4, msg: 'invalid_input' })))
          }
        } catch { /* 忽略非 JSON */ }
      }
      if (opcode === 8) {
        socket.end()
        return
      }
    }
  }
  socket.on('data', onData)
  socket.on('error', () => {})
})
await new Promise((resolve) => mock.listen(19112, '127.0.0.1', resolve))

const DIR = './data-dsweb-voice-test'
const PORT = 18511
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'voice-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_DSWEB_BASE: 'http://127.0.0.1:19112',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
const call = async (path, options = {}) => {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { 'x-relay-token': token, 'content-type': 'application/json', ...(options.headers || {}) },
  })
  return { status: res.status, data: await res.json().catch(() => ({})) }
}

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'voice-test-123' }),
  })
  token = (await login.json()).token
  const conn = await call('/api/v1/dsweb/accounts', { method: 'POST', body: JSON.stringify({ token: 'good-token' }) })
  assert.equal(conn.status, 200)

  console.log('语音列表')
  const voices = await call('/api/v1/dsweb/voice/voices')
  await check('返回 voice_id / 中文名', () => {
    assert.equal(voices.status, 200)
    assert.equal(voices.data.voices[0].id, 'mira')
    assert.equal(voices.data.voices[0].name, '贝壳')
    assert.equal(voices.data.experimental, true)
  })

  console.log('语音识别')
  const pcm = Buffer.alloc(32000, 1) // 1 秒 16k 静音
  const asr = await call('/api/v1/dsweb/voice/asr', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: pcm,
  })
  await check('PCM 分帧后拿到识别文本', () => {
    assert.equal(asr.status, 200)
    assert.equal(asr.data.text, '你好，这是一段测试语音')
    assert.equal(asr.data.partial, '你好')
    assert.equal(asr.data.experimental, true)
  })
  await check('WebSocket 只开一次、音频确实发出', () => {
    assert.equal(wsOpened, 1)
    assert.ok(binaryBytes >= 32000, `bytes=${binaryBytes}`)
  })

  console.log('WAV 容器')
  const head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8)
  head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(16000, 24); head.writeUInt32LE(32000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34)
  head.write('data', 36); head.writeUInt32LE(pcm.length, 40)
  const wav = Buffer.concat([head, pcm])
  binaryBytes = 0
  const asrWav = await call('/api/v1/dsweb/voice/asr', {
    method: 'POST',
    headers: { 'content-type': 'audio/wav' },
    body: wav,
  })
  await check('WAV 头被剥掉后同样能识别', () => {
    assert.equal(asrWav.status, 200)
    assert.equal(asrWav.data.text, '你好，这是一段测试语音')
  })

  const bad = await call('/api/v1/dsweb/voice/asr', {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: Buffer.alloc(0),
  })
  await check('空音频返回 400', () => assert.equal(bad.status, 400))
} finally {
  server.kill()
  mock.close()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
