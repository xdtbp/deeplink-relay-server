/**
 * DSH（DeepSeek Harness）账号托管。
 *
 * 目标：账号只在服务端授权一次，客户端不再各自保存 DSH 令牌；转发时用
 * `x-relay-dsh: <账号id|default>` 让中继注入 `x-dsh-auth-token`。
 *
 * 授权走平台 PKCE：
 *   POST /auth-api/v0/dsh/auth_init  -> authorize_url
 *   浏览器授权后回跳 /oauth/callback?code&state
 *   POST /auth-api/v0/dsh/auth_exchange -> token
 *
 * 注意：平台通常只接受回环回调地址。中继部署在公网时，请设置
 * RELAY_PUBLIC_ORIGIN / RELAY_DSH_REDIRECT_URI；若平台拒绝，可用
 * 「粘贴回调地址」的手动完成接口兜底。
 */
import { createHash, randomUUID } from 'node:crypto'
import { config } from './config.mjs'
import { randomToken, b64url } from './crypto.mjs'
import { HttpError, TtlMap, sendHtml, log } from './http.mjs'

const sessions = new TtlMap(10 * 60_000)
const results = new TtlMap(10 * 60_000)
const loginIndex = new Map()

export const sweepDsh = () => {
  sessions.sweep()
  results.sweep()
  const at = Date.now()
  for (const [loginId, state] of loginIndex) {
    if (!sessions.get(state)) loginIndex.delete(loginId)
  }
  return at
}

const platformRequest = async (endpoint, { method = 'GET', body, token } = {}) => {
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent':
      'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
    'x-client-platform': 'web',
    'x-client-version': '1.0.0',
    'x-client-locale': 'zh_CN',
    'x-client-timezone-offset': String(-new Date().getTimezoneOffset() * 60),
    Origin: config.platform,
    Referer: `${config.platform}/`,
  }
  if (token) headers['x-dsh-auth-token'] = token

  const response = await fetch(`${config.platform}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new HttpError(502, 'dsh_error', `平台返回非 JSON（HTTP ${response.status}）`)
  }
  if (!response.ok) {
    throw new HttpError(502, 'dsh_error', `平台 HTTP ${response.status}：${text.slice(0, 160)}`)
  }
  if (payload.code !== undefined && payload.code !== 0) {
    throw new HttpError(
      502,
      'dsh_error',
      `平台错误 ${payload.code}${payload.msg ? `：${payload.msg}` : ''}`
    )
  }
  const data = payload.data ?? {}
  if (data.biz_code) {
    throw new HttpError(
      502,
      'dsh_error',
      `业务错误 ${data.biz_code}${data.biz_msg ? `：${data.biz_msg}` : ''}`
    )
  }
  return { ...data, ...(data.biz_data ?? {}) }
}

const wallets = (value) =>
  Array.isArray(value)
    ? value.map((item) => ({
        currency: item.currency ?? 'CNY',
        balance: String(item.balance ?? '0'),
      }))
    : []

/** 拉头像 / 昵称 / 余额；结构与安卓端 loadAccount 对齐 */
export const loadAccount = async (token, exchangeUser) => {
  let profile = null
  try {
    profile = await platformRequest('/auth-api/v0/users/current', { token })
  } catch {
    profile = exchangeUser ?? null
  }
  let summary = null
  try {
    summary = await platformRequest('/api/v0/users/get_user_summary', { token })
  } catch {
    /* 余额失败不影响账号可用 */
  }
  const identity = profile?.id_profile ?? {}
  return {
    name: identity.name ?? exchangeUser?.name ?? '',
    avatar: identity.picture ?? '',
    email: profile?.email ?? profile?.mobile ?? exchangeUser?.email ?? '',
    balance: wallets(summary?.normal_wallets),
    bonus: wallets(summary?.bonus_wallets),
    checkedAt: Date.now(),
  }
}

export const publicAccount = (row) => {
  let profile = {}
  try {
    profile = JSON.parse(row.profile || '{}')
  } catch {
    profile = {}
  }
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    disabled: Boolean(row.disabled),
    isDefault: Boolean(row.is_default),
    profile,
    hasToken: Boolean(row.token_enc),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsed: row.last_used,
  }
}

const redirectUri = () =>
  config.dshRedirectUri ||
  `${config.publicOrigin || `http://127.0.0.1:${config.port}`}/oauth/callback`

/** 发起授权：返回给前端的只有 loginId 与授权地址，verifier 留在服务端 */
export const startLogin = async (userId, { deviceId } = {}) => {
  const state = randomToken('', 32)
  const verifier = randomToken('', 48)
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const loginId = randomToken('lg_', 12)
  const redirect = redirectUri()
  const device = String(deviceId || randomUUID()).slice(0, 100)

  let init
  try {
    init = await platformRequest('/auth-api/v0/dsh/auth_init', {
      method: 'POST',
      body: {
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        redirect_uri: redirect,
        locale: 'zh_CN',
        login_source: 'web',
      },
    })
  } catch (error) {
    log.warn('dsh.auth_init_failed', { message: error.message })
    throw error
  }
  if (!init.authorize_url) {
    throw new HttpError(502, 'dsh_error', '平台未返回授权地址')
  }

  sessions.set(state, { loginId, userId, state, verifier, redirect, deviceId: device })
  loginIndex.set(loginId, state)
  results.delete(loginId)
  log.info('dsh.login_started', { user: userId, loginId: loginId.slice(0, 10), redirect })
  return {
    loginId,
    authorizeUrl: init.authorize_url,
    redirectUri: redirect,
    expiresIn: 600,
  }
}

/** 用 code 换令牌；成功即落库（令牌加密） */
export const completeLogin = async (store, { state, code, loginId }) => {
  const key = String(state ?? '')
  const session = key ? sessions.get(key) : null
  const id = loginId || session?.loginId || ''
  if (!session) {
    const payload = { status: 'error', message: '登录会话已过期，请重新发起授权' }
    if (id) results.set(id, payload)
    throw new HttpError(400, 'dsh_login_expired', payload.message)
  }
  sessions.delete(key)
  if (session.loginId) loginIndex.delete(session.loginId)
  if (!code) {
    const payload = { status: 'error', message: '缺少授权码' }
    results.set(session.loginId, payload)
    throw new HttpError(400, 'dsh_no_code', payload.message)
  }

  let exchanged
  try {
    exchanged = await platformRequest('/auth-api/v0/dsh/auth_exchange', {
      method: 'POST',
      body: {
        code,
        code_verifier: session.verifier,
        redirect_uri: session.redirect,
        device_id: session.deviceId,
        device_model: 'relay-server',
        os_version: `${process.platform}-${process.arch}`,
      },
    })
  } catch (error) {
    results.set(session.loginId, { status: 'error', message: error.message })
    throw error
  }
  const token = exchanged.token
  if (!token) {
    const payload = { status: 'error', message: '平台未返回令牌' }
    results.set(session.loginId, payload)
    throw new HttpError(502, 'dsh_error', payload.message)
  }

  const account = await loadAccount(token, exchanged.user)
  const count = store.countDsh(session.userId)
  if (count >= config.limits.dshAccounts) {
    const payload = { status: 'error', message: `最多只能绑定 ${config.limits.dshAccounts} 个账号` }
    results.set(session.loginId, payload)
    throw new HttpError(400, 'dsh_limit', payload.message)
  }
  const dshId = store.createDsh(session.userId, {
    name: account.name || `DSH 账号 ${count + 1}`,
    token,
    profile: account,
    deviceId: session.deviceId,
    isDefault: count === 0,
  })
  const row = store.getDsh(session.userId, dshId)
  const payload = { status: 'ok', account: publicAccount(row) }
  results.set(session.loginId, payload)
  store.audit(session.userId, 'dsh.login', dshId, account.email ?? '')
  log.info('dsh.login_ok', { user: session.userId, dsh: dshId })
  return payload
}

export const pollLogin = (loginId) => results.get(String(loginId ?? '')) ?? { status: 'pending' }

export const cancelLogin = (loginId) => {
  const state = loginIndex.get(String(loginId ?? ''))
  if (state) {
    sessions.delete(state)
    loginIndex.delete(String(loginId))
  }
  results.delete(String(loginId))
}

/** 导入已有令牌（平台已登录的旧设备可以直接搬过来） */
export const importAccount = async (store, userId, { name, token }) => {
  const value = String(token ?? '').trim()
  if (!value) throw new HttpError(400, 'invalid_request', '缺少令牌')
  if (/^sk-/i.test(value)) {
    throw new HttpError(400, 'invalid_request', '这是 API Key，不是 DSH 登录令牌；请通过「API 接入」添加')
  }
  if (store.countDsh(userId) >= config.limits.dshAccounts) {
    throw new HttpError(400, 'dsh_limit', `最多只能绑定 ${config.limits.dshAccounts} 个账号`)
  }
  const profile = await loadAccount(value)
  const dshId = store.createDsh(userId, {
    name: String(name || profile.name || 'DSH 账号').slice(0, 60),
    token: value,
    profile,
    isDefault: store.countDsh(userId) === 0,
  })
  store.audit(userId, 'dsh.import', dshId, profile.email ?? '')
  return publicAccount(store.getDsh(userId, dshId))
}

/** 重新拉资料 / 余额；令牌失效时把状态标成 error，避免继续转发 */
export const refreshAccount = async (store, userId, id) => {
  const row = store.getDsh(userId, id)
  if (!row) throw new HttpError(404, 'not_found', '账号不存在')
  const token = store.decryptDshToken(row)
  if (!token) throw new HttpError(400, 'dsh_token_invalid', '令牌解密失败，请重新授权')
  try {
    const profile = await loadAccount(token)
    store.updateDsh(userId, id, { profile, status: 'ok' })
    return publicAccount(store.getDsh(userId, id))
  } catch (error) {
    store.updateDsh(userId, id, { status: 'error' })
    throw error
  }
}

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch])

/** 回调页：postMessage 给 opener，同时轮询接口也能拿到结果 */
export const callbackPage = (req, res, nonce, payload) => {
  const data = JSON.stringify({ type: 'dsh-auth-result', ...payload }).replace(/</g, '\\u003c')
  const ok = payload.status === 'ok'
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${ok ? '授权成功' : '授权失败'}</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f7f8fa;color:#111827;font:15px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.card{text-align:center;padding:40px 28px;max-width:420px}
.mark{font-size:44px;line-height:1;color:${ok ? '#16a34a' : '#dc2626'}}
p{margin:14px 0 0}.hint{color:#6b7280;font-size:13px;margin-top:10px}
</style></head>
<body><div class="card"><div class="mark">${ok ? '✓' : '!'}</div>
<p>${ok ? `授权成功：${escapeHtml(payload.account?.name || 'DSH 账号')}` : escapeHtml(payload.message || '授权失败')}</p>
<p class="hint">${ok ? '正在同步到中继，此窗口会自动关闭' : '请回到中继页面重试，此窗口会自动关闭'}</p></div>
<script nonce="${nonce}">
try { if (window.opener) window.opener.postMessage(${data}, '*') } catch (e) {}
setTimeout(function () { window.close() }, 1800);
</script></body></html>`
  sendHtml(req, res, ok ? 200 : 400, html, nonce)
}
