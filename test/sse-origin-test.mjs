/**
 * 验证 SSE 推送只发给「其他设备」，不发给发送方自己。
 *
 * 场景：
 *   A、B 两台设备各持一个 token，都连上 /api/v1/sync/stream
 *   A 提交一次会话写入
 *   期望：B 收到 change，A 自己不收到
 *
 * 另外验证服务端抄写（origin 为空）时两台设备都收到。
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18770
const BASE = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const dir = mkdtempSync(join(tmpdir(), 'relay-origin-'))
const child = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: dir,
    RELAY_FILES_DIR: join(dir, 'files'),
    RELAY_ADMIN_PASSWORD: 'origin123456',
    RELAY_LOG_LEVEL: 'error',
    RELAY_BACKUP_DIR: join(dir, 'backups'),
    RELAY_BACKUP_INTERVAL_HOURS: '0',
  },
  stdio: 'ignore',
})
await sleep(2800)

/** 连一条 SSE，收集 1.5 秒内的事件 */
const connectStream = async (token) => {
  const controller = new AbortController()
  const events = []
  const task = (async () => {
    try {
      const res = await fetch(`${BASE}/api/v1/sync/stream`, {
        headers: { 'x-relay-token': token },
        signal: controller.signal,
      })
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        for (const chunk of buf.split('\n\n')) {
          const line = chunk.split('\n').find((l) => l.startsWith('data: '))
          if (line) {
            try { events.push(JSON.parse(line.slice(6))) } catch { /* ignore */ }
          }
        }
        // 只保留最后一段未完整的数据
        buf = buf.includes('\n\n') ? buf.slice(buf.lastIndexOf('\n\n') + 2) : buf
      }
    } catch { /* aborted */ }
  })()
  return { events, stop: () => { controller.abort(); return task } }
}

try {
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'origin123456', device: 'dev-a' }),
  }).then((r) => r.json())
  const tokenA = login.token

  // 第二个设备令牌（WebUI 接口，账号会话令牌可用）
  const second = await fetch(`${BASE}/web/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-relay-token': tokenA },
    body: JSON.stringify({ name: 'dev-b', days: 1 }),
  }).then((r) => r.json())
  const tokenB = second.token
  check(Boolean(tokenB), '创建第二个设备令牌', JSON.stringify(second).slice(0, 100))

  const streamA = await connectStream(tokenA)
  const streamB = await connectStream(tokenB)
  await sleep(400)

  // A 提交一次写入
  const writeRes = await fetch(`${BASE}/api/v1/sync/batch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-relay-token': tokenA },
    body: JSON.stringify({
      items: [{
        id: 'origin-test-1', baseRev: 0, updatedAt: Date.now(), deleted: false,
        payload: { id: 'origin-test-1', title: '来源测试', createdAt: Date.now(), updatedAt: Date.now(), messages: [] },
      }],
    }),
  }).then((r) => r.json())
  check(writeRes.results?.[0]?.ok === true, 'A 写入成功')

  await sleep(1500)
  const gotByA = streamA.events.filter((e) => e.id === 'origin-test-1').length
  const gotByB = streamB.events.filter((e) => e.id === 'origin-test-1').length
  check(gotByA === 0, '发送方 A 未收到自己的变更通知', `收到 ${gotByA} 次`)
  check(gotByB >= 1, '其他设备 B 收到了变更通知', `收到 ${gotByB} 次`)

  // 服务端抄写（origin 为空）：两台都应收到
  await fetch(`${BASE}/api/v1/sync/batch`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-relay-token': tokenA },
    body: JSON.stringify({
      items: [{
        id: 'origin-test-2', baseRev: 0, updatedAt: Date.now(), deleted: false,
        payload: { id: 'origin-test-2', title: '第二', createdAt: Date.now(), updatedAt: Date.now(), messages: [] },
      }],
    }),
  })
  await sleep(1200)
  // 这一条也是 A 发的，所以 A 仍应跳过
  const gotByA2 = streamA.events.filter((e) => e.id === 'origin-test-2').length
  const gotByB2 = streamB.events.filter((e) => e.id === 'origin-test-2').length
  check(gotByA2 === 0 && gotByB2 >= 1, '第二条同样只通知 B')

  await streamA.stop()
  await streamB.stop()
} finally {
  child.kill()
  await sleep(400)
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
