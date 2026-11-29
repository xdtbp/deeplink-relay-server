/**
 * 内置 HTTPS 桥：监听一个本地端口，把请求转发给主端口，并补上
 * `X-Forwarded-Proto: https`。
 *
 * 存在的理由：
 *   公网 HTTPS → frp/Cloudflare/ngrok → 本地明文 HTTP。
 *   隧道通常在服务端终止 TLS，转发时不带 X-Forwarded-Proto，
 *   中继只能认为「用户是 HTTP 连进来的」，于是 Cookie 不带 Secure、
 *   界面显示 HTTP、审计日志协议判断错误。
 *   把隧道出口指向本桥，问题一次解决，且不需要额外装 Caddy/Nginx。
 *
 * 设计要点：
 *   - 纯 http.request 管道，零依赖
 *   - **不缓冲**：SSE 与 AI 流式响应必须逐块透传，所以不收集 body、不设 Content-Length
 *   - 关闭 socket 超时：对话流可能持续几分钟
 *   - X-Forwarded-For 追加而非覆盖：保留隧道传来的真实客户端 IP
 *   - 只监听 127.0.0.1：桥本身不该被局域网直接访问
 */
import http from 'node:http'
import { log } from './http.mjs'

/** 逐跳头不应转发（RFC 7230 6.1） */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/**
 * @param {{ port: number, targetPort: number, targetHost?: string }} options
 * @returns {import('node:http').Server | null}
 */
export const startHttpsBridge = ({ port, targetPort, targetHost = '127.0.0.1' }) => {
  if (!port || port <= 0) return null
  if (port === targetPort) {
    log.warn('bridge.invalid', { message: '桥端口与主端口相同，已跳过', port })
    return null
  }

  const server = http.createServer((req, res) => {
    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (HOP_BY_HOP.has(key)) continue
      headers[key] = value
    }

    // 协议：桥的语义就是「对外是 https」，直接声明
    headers['x-forwarded-proto'] = 'https'
    // 真实 IP 追加在末尾：中继取第一个，所以隧道给的原始地址优先
    const prior = headers['x-forwarded-for']
    const remote = req.socket?.remoteAddress ?? ''
    headers['x-forwarded-for'] = prior ? `${prior}, ${remote}` : remote
    // 保留原始 Host，让中继生成绝对 URL 时用的是隧道域名
    if (req.headers.host) headers['x-forwarded-host'] = req.headers.host

    const upstream = http.request(
      {
        host: targetHost,
        port: targetPort,
        method: req.method,
        path: req.url,
        headers,
        // 对话流可能持续很久，别让默认超时把它掐断
        timeout: 0,
      },
      (upRes) => {
        const outHeaders = {}
        for (const [key, value] of Object.entries(upRes.headers)) {
          if (key === 'transfer-encoding') continue
          outHeaders[key] = value
        }
        res.writeHead(upRes.statusCode ?? 502, outHeaders)
        // SSE 必须立刻把响应头推出去，否则客户端要等到第一个数据块
        if (typeof res.flushHeaders === 'function') res.flushHeaders()
        upRes.pipe(res)
        upRes.on('error', () => res.destroy())
      }
    )

    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')))
    upstream.on('error', (error) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      // 上游没起来时给一个明确的 502，而不是让浏览器一直转圈
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`HTTPS 桥无法连接主服务（127.0.0.1:${targetPort}）：${error.message}`)
    })

    // 客户端提前断开时，别忘了关掉上游连接，否则会泄漏
    req.on('aborted', () => upstream.destroy())
    res.on('close', () => {
      if (!res.writableEnded) upstream.destroy()
    })

    req.pipe(upstream)
  })

  // 上传大文件（导入归档）可能很慢，别用默认的 requestTimeout
  server.requestTimeout = 0
  server.headersTimeout = 60_000
  server.timeout = 0

  server.on('error', (error) => {
    log.warn('bridge.listen_failed', { port, message: error.message })
  })

  server.listen(port, '127.0.0.1', () => {
    log.info('bridge.listening', { port, target: `${targetHost}:${targetPort}` })
  })
  return server
}
