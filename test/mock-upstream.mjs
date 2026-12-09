/** 本地假上游：验证转发头、SSE 分块与服务端 Key 注入 */
import http from 'node:http'

const PORT = Number(process.env.MOCK_PORT || 19090)
let last = null

const read = (req) =>
  new Promise((resolve) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })

const server = http.createServer(async (req, res) => {
  // /last 返回「上一条」业务请求（便于断言中继发给上游的鉴权头）；不要覆盖 last 本身
  if (req.url === '/last') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(last))
    return
  }

  const body = await read(req)
  last = { method: req.method, url: req.url, headers: req.headers, body, at: Date.now() }

  if (req.url?.startsWith('/models')) {
    const auth = req.headers.authorization || ''
    const key = req.headers['x-api-key'] || ''
    if (!auth && !key) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'missing key' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json', 'x-request-id': 'mock-req-1' })
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }], auth, key }))
    return
  }

  if (req.url === '/anthropic/v1/messages') {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    const events = [
      'event: message_start\ndata: {"type":"message_start","message":{"id":"m1"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"你好"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"，世界"}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]
    let i = 0
    const timer = setInterval(() => {
      if (i >= events.length) {
        clearInterval(timer)
        res.end()
        return
      }
      res.write(events[i])
      i += 1
    }, 120)
    req.on('close', () => clearInterval(timer))
    return
  }

  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'mock not found' } }))
})

server.listen(PORT, '127.0.0.1', () => console.log(`mock upstream on ${PORT}`))
