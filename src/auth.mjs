/**
 * 鉴权：同一个账号体系同时服务 App（Bearer / X-Relay-Token）与 WebUI（Cookie）。
 *
 * 关键点：
 *  - Authorization 默认留给上游 API Key，中继令牌优先走 X-Relay-Token；
 *  - 令牌只存哈希，登录失败按 IP 与用户名双维度限速；
 *  - Cookie 只用于 WebUI，写操作校验 Origin 防 CSRF。
 */
import { config } from './config.mjs'
import { verifyPassword, hashPassword, needsRehash } from './crypto.mjs'
import { fail, parseCookies, clientIp, isSecureRequest, log } from './http.mjs'

export const COOKIE = 'dshr'

const tokenFrom = (req) => {
  const header = String(req.headers['x-relay-token'] ?? '').trim()
  if (header) return { token: header, via: 'header' }
  const authorization = String(req.headers.authorization ?? '')
  if (/^bearer\s+/i.test(authorization)) {
    const value = authorization.replace(/^bearer\s+/i, '').trim()
    // sk- 开头是上游 Key，不能当成本服务令牌
    if (value && !value.startsWith('sk-')) return { token: value, via: 'bearer' }
  }
  const cookie = parseCookies(req.headers.cookie)[COOKIE]
  if (cookie) return { token: cookie, via: 'cookie' }
  return { token: '', via: '' }
}

export const authenticate = (req, store) => {
  const { token, via } = tokenFrom(req)
  if (!token) return null
  const row = store.findToken(token)
  if (!row) return null
  // 临时禁用按「未通过」处理，具体原因由 requireAuth 给出可读提示
  if (row.disabled_at) return null
  const user = store.findUserById(row.user_id)
  if (!user || user.disabled) return null
  // last_seen 每次请求都写会产生大量 WAL；60 秒粒度足够
  const now = Date.now()
  if (!row.last_seen || now - row.last_seen > 60_000) {
    store.touchToken(row.id, now)
  }
  return { user, tokenRow: row, token, via }
}

export const requireAuth = (req, res, store) => {
  const auth = authenticate(req, store)
  if (!auth) {
    // 区分「被临时禁用」和「彻底失效」，否则用户只会看到一句未登录
    const { token } = tokenFrom(req)
    const raw = token ? store.findTokenRaw(token) : null
    if (raw && raw.disabled_at && !raw.revoked_at) {
      fail(req, res, 403, 'token_disabled', '该令牌已被临时禁用，请在 WebUI 令牌管理中启用')
      return null
    }
    fail(req, res, 401, 'unauthorized', '未登录或令牌已失效')
    return null
  }
  if (auth.via === 'cookie' && !csrfSafe(req, auth)) {
    fail(req, res, 403, 'csrf_blocked', '来源校验失败，请从本站页面操作')
    return null
  }
  return auth
}

/**
 * 令牌级能力白名单。空表示不限制（跟账号能力取交集）。
 * 返回 null 代表「无限制」，数组代表只允许这些。
 */
export const tokenCapabilities = (auth) => {
  const raw = String(auth?.tokenRow?.capabilities ?? '').trim()
  if (!raw) return null
  try {
    const list = JSON.parse(raw)
    if (!Array.isArray(list) || !list.length) return null
    return list.filter((x) => typeof x === 'string')
  } catch {
    return null
  }
}

/** Cookie 会话的写操作必须来自同源；跨域白名单只放行显式配置的域名 */
export const csrfSafe = (req, auth) => {
  if (auth?.via !== 'cookie') return true
  if (['GET', 'HEAD', 'OPTIONS'].includes(String(req.method))) return true
  const origin = String(req.headers.origin ?? '')
  if (!origin || origin === 'null') return false
  try {
    if (new URL(origin).host === String(req.headers.host ?? '')) return true
  } catch {
    return false
  }
  return config.allowedOrigins.includes(origin)
}

export const setSessionCookie = (req, res, token, days = 30) => {
  const parts = [
    `${COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${days * 86400}`,
  ]
  if (isSecureRequest(req)) parts.push('Secure')
  res.setHeader('Set-Cookie', parts.join('; '))
}

export const clearSessionCookie = (res) => {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`)
}

/** 用户不存在时也跑一次同等开销的校验，避免用响应时间枚举用户名 */
const DUMMY_HASH = await hashPassword('dummy-password-for-timing')

export const login = async (req, res, store, { username, password, device, days = 90, limiter, kind = 'device' }) => {
  const ip = clientIp(req)
  const name = String(username ?? '').trim().slice(0, 64)
  const pass = String(password ?? '')

  const ipKey = `login:${ip}`
  const nameKey = `login:${name}`
  const byIp = limiter.ip.check(ipKey, config.rate.loginPerIp)
  const byName = limiter.user.check(nameKey, 5)
  if (!byIp.ok || !byName.ok) {
    res.setHeader('Retry-After', String(Math.max(byIp.retryAfter, byName.retryAfter, 30)))
    store.audit('', 'login.rate_limited', name, `ip=${ip}`, ip)
    fail(req, res, 429, 'rate_limited', '尝试次数过多，请稍后再试')
    return null
  }

  const user = store.findUserByName(name)
  const ok = user && !user.disabled ? await verifyPassword(pass, user.pass_hash) : false
  if (!ok) {
    if (!user) await verifyPassword(pass, DUMMY_HASH)
    // 只有失败才计数，避免正常用户频繁登录把自己锁住
    limiter.ip.take(ipKey, config.rate.loginPerIp, config.rate.loginWindowMs)
    limiter.user.take(nameKey, 5, config.rate.loginWindowMs)
    store.audit(user?.id ?? '', 'login.failed', name, `ip=${ip}`, ip)
    fail(req, res, 401, 'invalid_credentials', '用户名或密码错误')
    return null
  }

  limiter.ip.reset(ipKey)
  limiter.user.reset(nameKey)
  // 旧 scrypt 口令在成功登录后静默升级为 argon2id，不打断当前会话
  if (needsRehash(user.pass_hash)) {
    try {
      store.upgradePasswordHash(user.id, await hashPassword(pass))
      store.audit(user.id, 'login.rehash', name, '', ip)
    } catch (error) {
      log.warn('login.rehash_failed', { message: error?.message ?? String(error) })
    }
  }
  const issued = store.issueToken(user.id, device ?? '', days, kind)
  store.audit(user.id, 'login.ok', name, `device=${String(device ?? '').slice(0, 40)}`, ip)
  return {
    token: issued.token,
    expiresAt: issued.expiresAt,
    user: { id: user.id, username: user.username, isAdmin: Boolean(user.is_admin) },
  }
}
