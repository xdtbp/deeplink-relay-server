/**
 * 连通性检测：给「已配置的上游」顶部的检测卡片用。
 *
 * 每类来源用最轻的请求探活，不做对话、不消耗额度：
 *   - DS 网页账号：拉一页会话列表（同时能看出是否被限额/令牌失效）
 *   - DSH 账号：刷新一次账号信息（余额接口）
 *   - 官方 API：查 /user/balance
 *   - 第三方 / 自建网关：GET {base_url}/models
 */
import { config } from './config.mjs'
import { SecretBox } from './crypto.mjs'
import { checkUpstreamBalance, isOfficialApi } from './upstream-balance.mjs'
import { probeQuota } from './dsweb.mjs'
import { refreshAccount } from './dsh.mjs'

const fail = (error, hint = '', extra = {}) => ({ ok: false, error, hint, ...extra })

const httpHint = (status) => {
  if (status === 401 || status === 403) return '鉴权失败：检查 Key / 令牌是否有效'
  if (status === 404) return '接口不存在：检查 Base URL 是否包含正确的路径前缀'
  if (status === 429) return '被限流：稍后再试或更换账号'
  if (status >= 500) return '上游服务异常'
  return ''
}

const probeDsWeb = async (store, userId, id) => {
  const accountId = id.replace(/^dsweb_/, '')
  const row = store.getDsWebAccount(userId, accountId)
  if (!row) return fail('账号不存在')
  let token = ''
  try {
    token = SecretBox.open(row.token_enc, `dsweb:${userId}`)
  } catch {
    token = ''
  }
  if (!token) return fail('令牌缺失或无法解密，请重新登录该账号')
  const quota = await probeQuota(token)
  if (quota?.unauthorized) return fail(`令牌已失效（HTTP ${quota.status}）`, '请重新登录该账号', { status: quota.status })
  if (quota?.limited) return { ok: true, hint: quota.reason || '额度已用完', warning: true }
  return { ok: true, hint: '正常' }
}

const probeDsh = async (store, userId, id) => {
  const accountId = id.replace(/^dsh:/, '')
  const row = store.getDsh(userId, accountId)
  if (!row) return fail('账号不存在')
  if (row.disabled) return fail('账号已停用')
  await refreshAccount(store, userId, accountId)
  return { ok: true, hint: '正常' }
}

const probeApi = async (store, row) => {
  if (isOfficialApi(row)) {
    const result = await checkUpstreamBalance(store, row)
    const balance = result?.balance
    return {
      ok: true,
      hint: Number.isFinite(Number(balance)) ? `余额 ¥${balance}` : '正常',
      balance: Number.isFinite(Number(balance)) ? Number(balance) : null,
    }
  }
  // 第三方 / 自建网关：用 /models 探活，成本最低
  const key = store.decryptUpstreamKey(row)
  const base = String(row.base_url || '').replace(/\/+$/, '')
  const response = await fetch(`${base}/models`, {
    method: 'GET',
    headers: {
      accept: 'application/json',
      'user-agent': `deeplink-relay-server/${config.version}`,
      ...(key ? { authorization: `Bearer ${key}`, 'x-api-key': key } : {}),
    },
    signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) return fail(`HTTP ${response.status}`, httpHint(response.status), { status: response.status })
  return { ok: true, hint: '正常' }
}

/** 探一个来源；返回统一结构 { id, ok, ms, hint, error, status } */
export const probeTarget = async (store, userId, id) => {
  const started = Date.now()
  try {
    let result
    if (String(id).startsWith('dsweb_')) result = await probeDsWeb(store, userId, id)
    else if (String(id).startsWith('dsh:')) result = await probeDsh(store, userId, id)
    else {
      const row = store.getUpstream(id)
      result = row ? await probeApi(store, row) : fail('上游不存在')
    }
    return { id, ms: Date.now() - started, ...result }
  } catch (error) {
    return {
      id,
      ok: false,
      ms: Date.now() - started,
      error: error?.message ?? String(error),
      hint: error?.status ? httpHint(error.status) : '',
    }
  }
}
