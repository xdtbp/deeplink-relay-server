/**
 * 代理凭据选择单元测试：不连真实上游，只检查最终发给上游的鉴权头。
 * 覆盖：自动默认 DSH、客户端 Key、profile Key、显式 x-relay-dsh、relay 令牌不外泄。
 */
process.env.RELAY_ALLOW_PRIVATE_UPSTREAM = '1'
process.env.RELAY_UPSTREAM = 'http://127.0.0.1:1'

const { handleProxy } = await import('../src/proxy.mjs')

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}

const makeRes = () => ({
  headersSent: false,
  writableEnded: false,
  writeHead(status, headers) {
    this.status = status
    this.headers = headers
    this.headersSent = true
  },
  end() {
    this.writableEnded = true
  },
  on() {},
  destroy() {},
})

const makeReq = (headers = {}) => ({
  method: 'GET',
  headers: { host: 'relay.local', ...headers },
  on() {},
  pipe() {},
  destroy() {},
})

const makeStore = ({ profileKey = '', dshToken = 'dsh-token-123', hasDsh = true } = {}) => ({
  defaultUpstream: () => null,
  decryptUpstreamKey: () => profileKey,
  defaultDsh: () => (hasDsh ? { id: 'dsh_1', status: 'ok' } : null),
  decryptDshToken: () => dshToken,
  recordCall() {},
  touchDsh() {},
  // proxy 路由 v2.13+ 会先做「来源编排 / DS 独立路线」判定，真实 Store 提供以下方法；
  // 本单元测试用最小 stub 保持与其签名一致，避免 handleProxy 在编排阶段崩溃。
  getUpstream: () => null,
  listAllUpstreams: () => [],
  listUpstreamRoutes: (userId, capability) => (capability ? [] : { chat: [], files: [], search: [], speech: [] }),
  listDsWebCandidates: () => [],
  getUpstreamDsLane: () => null,
})

let captured = null
globalThis.fetch = async (target, options) => {
  captured = { target, options }
  return new Response(null, { status: 204, headers: { 'content-type': 'application/json' } })
}

const run = async ({ headers = {}, profileKey = '', hasDsh = true } = {}) => {
  captured = null
  const store = makeStore({ profileKey, hasDsh })
  const res = makeRes()
  await handleProxy(makeReq(headers), res, new URL('http://relay.local/api/v1/proxy/models'), { user: { id: 'u1' } }, store, {
    proxyGate: { run: (fn) => fn() },
  })
  return captured?.options?.headers ?? {}
}

const main = async () => {
  let headers = await run()
  check(
    '无任何 Key 时自动用默认 DSH',
    headers['x-dsh-auth-token'] === 'dsh-token-123' && !headers.authorization,
    headers['x-dsh-auth-token'] ? 'x-dsh-auth-token=dsh-token-123' : 'missing'
  )

  headers = await run({ headers: { authorization: 'Bearer sk-client-key' } })
  check(
    '客户端 Key 优先于自动 DSH',
    headers.authorization === 'Bearer sk-client-key' && !headers['x-dsh-auth-token'],
    headers.authorization
  )

  headers = await run({ headers: { authorization: 'Bearer shr_relay_token' } })
  check(
    '中继令牌不会被透传给上游',
    !headers.authorization && headers['x-dsh-auth-token'] === 'dsh-token-123',
    'relay token stripped'
  )

  headers = await run({ headers: { authorization: 'Bearer' } })
  check(
    '空的 Bearer 视为无凭据',
    headers['x-dsh-auth-token'] === 'dsh-token-123' && !headers.authorization,
    'empty bearer'
  )

  headers = await run({ profileKey: 'profile-key-456' })
  check(
    '上游 profile Key 优先',
    headers.authorization === 'Bearer profile-key-456' && !headers['x-dsh-auth-token'],
    headers.authorization
  )

  headers = await run({ headers: { 'x-relay-dsh': 'default' } })
  check('显式 x-relay-dsh 生效', headers['x-dsh-auth-token'] === 'dsh-token-123', 'explicit dsh')

  headers = await run({ headers: { 'x-dsh-auth-token': 'client-dsh-token' } })
  check(
    '客户端 DSH 令牌优先于自动 DSH',
    headers['x-dsh-auth-token'] === 'client-dsh-token',
    headers['x-dsh-auth-token']
  )

  headers = await run({ hasDsh: false })
  check('没有 DSH 账号时不注入', !headers['x-dsh-auth-token'] && !headers.authorization, 'none')

  const failed = results.filter((x) => !x).length
  console.log(`\n合计 ${results.length} 项，失败 ${failed}`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error('CRASH', error)
  process.exit(1)
})


