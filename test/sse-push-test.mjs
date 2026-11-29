/**
 * 验证 SSE 推送：一台设备写入会话，另一台订阅 /api/v1/sync/stream 应立刻收到事件。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18750
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const dir = mkdtempSync(join(tmpdir(), 'relay-sse-'))
const child = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT), RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: dir, RELAY_FILES_DIR: join(dir, 'files'),
    RELAY_ADMIN_PASSWORD: 'sse123456', RELAY_LOG_LEVEL: 'error',
    RELAY_BACKUP_DIR: join(dir, 'backups'), RELAY_BACKUP_INTERVAL_HOURS: '0',
  },
  stdio: 'ignore',
})
await sleep(2600)

try {
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'sse123456', device: 'sse' }),
  }).then((r) => r.json())
  const H = { 'x-relay-token': login.token }

  /**
   * 订阅端必须是「另一台设备」：v2.6.9 起发送方不会收到自己的变更通知，
   * 用同一个 token 订阅会永远收不到事件（这正是要让测试覆盖的语义）。
   */
  const second = await fetch(`${BASE}/web/tokens`, {
    method: 'POST',
    headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'sse-listener', days: 1 }),
  }).then((r) => r.json())
  const HB = { 'x-relay-token': second.token }
  check(Boolean(second.token), '创建订阅端设备令牌', JSON.stringify(second).slice(0, 90))

  // 订阅
  const controller = new AbortController()
  const received = []
  const streamPromise = (async () => {
    const res = await fetch(`${BASE}/api/v1/sync/stream`, { headers: HB, signal: controller.signal })
    check(res.ok && String(res.headers.get('content-type')).includes('text/event-stream'),
      'SSE 端点返回 event-stream', `${res.status} ${res.headers.get('content-type')}`)
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buf = ''
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        // 按空行切事件
        let idx
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '))
          if (dataLine) {
            try { received.push(JSON.parse(dataLine.slice(6))) } catch { /* ignore */ }
          }
        }
      }
    } catch { /* abort */ }
  })()

  await sleep(800)

  // 模拟另一台设备写入
  const session = {
    id: 'sse-session-1', baseRev: 0, updatedAt: Date.now(), deleted: false,
    payload: {
      id: 'sse-session-1', title: '推送测试', createdAt: Date.now(), updatedAt: Date.now(),
      messages: [{ id: 'm1', role: 'user', content: 'hello', files: [], createdAt: Date.now() }],
    },
  }
  const put = await fetch(`${BASE}/api/v1/sync/batch`, {
    method: 'POST', headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({ items: [session] }),
  }).then((r) => r.json())
  check(put.results?.[0]?.ok, '写入成功')

  await sleep(1200)
  const evt = received.find((e) => e.id === 'sse-session-1')
  check(Boolean(evt), '订阅端收到变更事件', JSON.stringify(received).slice(0, 160))
  check(evt && evt.rev >= 1, '事件带 rev', JSON.stringify(evt))
  check(evt && typeof evt.updatedAt === 'number', '事件带 updatedAt')
  check(evt && evt.deleted === false, '事件带 deleted 标记')

  // 删除也应推送
  await fetch(`${BASE}/api/v1/sync/batch`, {
    method: 'POST', headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({ items: [{ id: 'sse-session-1', baseRev: put.results[0].rev, updatedAt: Date.now(), deleted: true }] }),
  })
  await sleep(1000)
  const delEvt = received.filter((e) => e.id === 'sse-session-1').pop()
  check(delEvt && delEvt.deleted === true, '删除也推送 deleted=true', JSON.stringify(delEvt))

  controller.abort()
  await streamPromise
} finally {
  child.kill()
  await sleep(300)
  try { rmSync(dir, { recursive: true, force: true }) } catch {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
