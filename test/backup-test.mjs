/** 备份管理 + 令牌彻底删除 + 维护接口的端到端验证 */
const BASE = (process.env.BASE || 'http://127.0.0.1:18443').replace(/\/+$/, '')
const PASSWORD = process.env.RELAY_PASSWORD || 'backup-test'

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let token = ''
const api = async (path, { method = 'GET', body, headers = {}, raw = false } = {}) => {
  const init = { method, headers: { ...headers } }
  if (token) init.headers['x-relay-token'] = token
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}${path}`, init)
  if (raw) return { status: res.status, headers: res.headers, buffer: Buffer.from(await res.arrayBuffer()) }
  const text = await res.text()
  let data = {}
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { text }
  }
  return { status: res.status, headers: res.headers, data }
}

const main = async () => {
  const login = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: PASSWORD, device: 'backup-test' },
  })
  if (!login.data.token) throw new Error('login failed ' + JSON.stringify(login.data))
  token = login.data.token

  // 自动备份：启动 3 秒后应生成第一份
  let list = []
  for (let i = 0; i < 30; i += 1) {
    const r = await api('/api/v1/backups')
    list = r.data.backups || []
    if (list.length > 0) break
    await sleep(300)
  }
  check('自动备份已生成', list.length > 0, list[0]?.name || 'none')

  const created = await api('/api/v1/backups', { method: 'POST', body: {} })
  check(
    '手动创建备份',
    created.status === 201 && created.data.backup?.name?.endsWith('.db'),
    `${created.data.backup?.name} ${created.data.backup?.size}B`
  )
  const name = created.data.backup?.name

  const listed = await api('/api/v1/backups')
  check(
    '备份列表与策略',
    listed.status === 200 && listed.data.backups.some((b) => b.name === name) && listed.data.policy.auto === true,
    `count=${listed.data.backups.length} keep=${listed.data.policy.keep}`
  )

  const download = await api(`/api/v1/backups/${encodeURIComponent(name)}/download`, { raw: true })
  check(
    '下载备份',
    download.status === 200 &&
      (download.headers.get('content-type') || '').includes('sqlite') &&
      download.buffer.length > 0,
    `${download.buffer.length}B`
  )

  const verify = await api(`/api/v1/backups/${encodeURIComponent(name)}/verify`, { method: 'POST', body: {} })
  check('校验备份完整性', verify.status === 200 && verify.data.ok === true, `${verify.data.integrity} ${verify.data.ms}ms`)

  // 令牌：另登一次拿第二枚，吊销后彻底删除
  const login2 = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: PASSWORD, device: 'temp-token' },
  })
  const tempToken = login2.data.token
  const before = await api('/api/v1/auth/tokens')
  const target = before.data.tokens.find((t) => t.device === 'temp-token')
  check('新令牌出现在列表', Boolean(target), target?.id)

  const revoke = await api(`/api/v1/auth/tokens/${encodeURIComponent(target.id)}`, { method: 'DELETE' })
  const afterRevoke = await api('/api/v1/auth/tokens')
  const revoked = afterRevoke.data.tokens.find((t) => t.id === target.id)
  check('吊销后仍保留记录', revoke.status === 200 && Boolean(revoked?.revoked_at), `revoked_at=${revoked?.revoked_at}`)

  const purge = await api(`/api/v1/auth/tokens/${encodeURIComponent(target.id)}?purge=1`, { method: 'DELETE' })
  const afterPurge = await api('/api/v1/auth/tokens')
  check(
    '彻底删除已吊销令牌',
    purge.status === 200 && !afterPurge.data.tokens.some((t) => t.id === target.id),
    `purged=${purge.data.purged}`
  )

  const login3 = await api('/api/v1/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: PASSWORD, device: 'bulk-purge' },
  })
  await api(`/api/v1/auth/tokens/${encodeURIComponent((await api('/api/v1/auth/tokens')).data.tokens.find((t) => t.device === 'bulk-purge').id)}`, { method: 'DELETE' })
  const bulk = await api('/api/v1/auth/tokens/purge', { method: 'POST', body: {} })
  check('一键清理已吊销', bulk.status === 200 && bulk.data.count >= 1, `count=${bulk.data.count}`)

  const checkpoint = await api('/web/maintenance', { method: 'POST', body: { action: 'checkpoint' } })
  check(
    '维护接口返回可读结果',
    checkpoint.status === 200 && checkpoint.data.result && 'checkpointed' in checkpoint.data.result,
    JSON.stringify(checkpoint.data.result)
  )

  const del = await api(`/api/v1/backups/${encodeURIComponent(name)}`, { method: 'DELETE' })
  check('删除备份', del.status === 200, `status=${del.status}`)

  const failed = results.filter((x) => !x).length
  console.log(`\n合计 ${results.length} 项，失败 ${failed}`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error('CRASH', error)
  process.exit(1)
})
