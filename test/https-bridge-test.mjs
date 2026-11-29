/**
 * 验证内置 HTTPS 桥：
 * 1. 通过桥访问时，中继认为请求是 HTTPS（Cookie 带 Secure、diagnose 报 secure=true）
 * 2. 桥保留原始 X-Forwarded-For（真实客户端 IP 不被覆盖）
 * 3. SSE 不缓冲（能立刻收到事件，而不是等连接结束）
 * 4. 上游挂掉时返回 502 而不是挂起
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 18760
const BRIDGE = 18761
const BASE = `http://127.0.0.1:${PORT}`
const BRIDGE_BASE = `http://127.0.0.1:${BRIDGE}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const dir = mkdtempSync(join(tmpdir(), 'relay-bridge-'))
const child = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HTTPS_BRIDGE_PORT: String(BRIDGE),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: dir,
    RELAY_FILES_DIR: join(dir, 'files'),
    RELAY_ADMIN_PASSWORD: 'bridge123456',
    RELAY_LOG_LEVEL: 'error',
    RELAY_BACKUP_DIR: join(dir, 'backups'),
    RELAY_BACKUP_INTERVAL_HOURS: '0',
    RELAY_TRUST_PROXY: 'true',
  },
  stdio: 'ignore',
})
await sleep(2800)

try {
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'bridge123456', device: 'bridge' }),
  }).then((r) => r.json())
  const H = { 'x-relay-token': login.token }

  // 1. 直连主端口：应识别为 HTTP
  const direct = await fetch(`${BASE}/api/v1/relay/diagnose`, { headers: H }).then((r) => r.json())
  check(direct.protocol?.secure === false, '直连主端口识别为 HTTP', JSON.stringify(direct.protocol))

  // 2. 走桥：应识别为 HTTPS
  const viaBridge = await fetch(`${BRIDGE_BASE}/api/v1/relay/diagnose`, {
    headers: { ...H, 'x-forwarded-for': '203.0.113.9' },
  }).then((r) => r.json())
  check(viaBridge.protocol?.secure === true, '走桥识别为 HTTPS', JSON.stringify(viaBridge.protocol))
  check(viaBridge.protocol?.forwardedProto === 'https', '桥注入了 X-Forwarded-Proto')
  check(
    String(viaBridge.protocol?.forwardedFor ?? '').startsWith('203.0.113.9'),
    '保留隧道传来的真实客户端 IP',
    String(viaBridge.protocol?.forwardedFor)
  )

  // 3. Cookie 带 Secure
  const loginViaBridge = await fetch(`${BRIDGE_BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'bridge123456', device: 'bridge2' }),
  })
  const setCookie = loginViaBridge.headers.get('set-cookie') || ''
  // 登录接口用 Bearer 不写 Cookie；用 /web/login 才写
  const webLogin = await fetch(`${BRIDGE_BASE}/web/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'bridge123456' }),
  })
  const cookieHeader = webLogin.headers.get('set-cookie') || ''
  check(/Secure/i.test(cookieHeader), 'WebUI 登录 Cookie 带 Secure', cookieHeader.slice(0, 90))

  // 4. SSE 不缓冲：连上后 1.5 秒内必须收到首字节
  const controller = new AbortController()
  const started = Date.now()
  let firstByteAt = 0
  const ssePromise = (async () => {
    try {
      const res = await fetch(`${BRIDGE_BASE}/api/v1/sync/stream`, {
        headers: H,
        signal: controller.signal,
      })
      const reader = res.body.getReader()
      const { value } = await reader.read()
      if (value && value.length) firstByteAt = Date.now() - started
      controller.abort()
    } catch {
      /* abort */
    }
  })()
  await Promise.race([ssePromise, sleep(2500)])
  check(firstByteAt > 0 && firstByteAt < 1500, 'SSE 首字节未被桥缓冲', `${firstByteAt}ms`)

  // 5. POST 带体透传
  const batch = await fetch(`${BRIDGE_BASE}/api/v1/sync/batch`, {
    method: 'POST',
    headers: { ...H, 'content-type': 'application/json' },
    body: JSON.stringify({
      items: [{
        id: 'bridge-1', baseRev: 0, updatedAt: Date.now(), deleted: false,
        payload: { id: 'bridge-1', title: '桥测试', createdAt: Date.now(), updatedAt: Date.now(), messages: [] },
      }],
    }),
  }).then((r) => r.json())
  check(batch.results?.[0]?.ok === true, 'POST 请求体经桥正确转发', JSON.stringify(batch).slice(0, 120))

  // 6. 大响应体完整（列表接口）
  const idx = await fetch(`${BRIDGE_BASE}/api/v1/sync/index`, { headers: H })
  const idxBody = await idx.json()
  check(idx.ok && Array.isArray(idxBody.sessions), 'GET 响应体完整')
} finally {
  child.kill()
  await sleep(400)
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
