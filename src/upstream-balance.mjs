/**
 * 官方 API 上游的余额刷新策略（全局，存 settings 表的 upstreams:balanceRefresh）。
 *
 *   enabled     是否开启定时刷新
 *   intervalSec 刷新间隔（秒，最小 1，默认 5 秒）
 *   afterCall   每次调用完某个官方 API 上游后，顺手刷一次它的余额
 *
 * 只覆盖「官方 API」来源：DS 网页账号（dsweb）与第三方网关（thirdparty）不参与，
 * 因为它们不一定提供 /user/balance。定时器每秒检查一次（到设定间隔才真正请求）；调用后刷新做 60 秒节流。
 */
import { log } from './http.mjs'

const KEY = 'upstreams:balanceRefresh'


export const UPSTREAM_REFRESH_DEFAULT = { enabled: false, intervalSec: 5, afterCall: false }

const clampSec = (value, fallback) => Math.min(86_400, Math.max(1, Number(value) || fallback))

export const readUpstreamRefresh = (store) => {
  try {
    const raw = store.getSetting(KEY)
    const data = raw ? JSON.parse(raw) : {}
    return {
      enabled: Boolean(data.enabled),
      intervalSec: clampSec(data.intervalSec, UPSTREAM_REFRESH_DEFAULT.intervalSec),
      afterCall: Boolean(data.afterCall),
    }
  } catch {
    return { ...UPSTREAM_REFRESH_DEFAULT }
  }
}

export const writeUpstreamRefresh = (store, patch = {}) => {
  const current = readUpstreamRefresh(store)
  const next = {
    enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
    intervalSec: patch.intervalSec === undefined
      ? current.intervalSec
      : clampSec(patch.intervalSec, current.intervalSec),
    afterCall: patch.afterCall === undefined ? current.afterCall : Boolean(patch.afterCall),
  }
  store.setSetting(KEY, JSON.stringify(next))
  return next
}

/** 官方 API：排除 DS 网页账号与第三方网关 */
export const isOfficialApi = (row) => {
  const kind = String(row?.kind ?? '')
  if (kind === 'dsweb' || kind === 'thirdparty') return false
  return Boolean(row?.base_url) && /^https?:\/\//i.test(String(row.base_url))
}

/** DeepSeek 兼容余额返回：优先 balance_infos 里的 CNY，其次第一条；再退到顶层字段 */
const balanceFromPayload = (payload) => {
  const root = payload?.data && typeof payload.data === 'object' ? payload.data : payload
  const infos = Array.isArray(root?.balance_infos) ? root.balance_infos : []
  const picked = infos.find((item) => String(item?.currency ?? '').toUpperCase() === 'CNY') ?? infos[0]
  const raw = picked
    ? (picked.total_balance ?? picked.balance ?? picked.totalBalance)
    : (root?.balance ?? root?.total_balance ?? root?.totalBalance)
  const balance = Number(raw)
  if (!Number.isFinite(balance)) return null
  return {
    balance,
    currency: String(picked?.currency ?? root?.currency ?? 'CNY').toUpperCase(),
  }
}

/** 查一个上游的余额并写回缓存；没有 Key 或接口不支持时抛错 */
export const checkUpstreamBalance = async (store, row) => {
  const key = store.decryptUpstreamKey(row)
  if (!key) {
    store.setUpstreamBalance(row.id, { error: '未配置 API Key' })
    throw Object.assign(new Error('该上游没有 API Key，无法查询余额'), { status: 400, code: 'no_key' })
  }
  // 官方与部分兼容网关是 <base>/user/balance；base 已带 /v1 的网关要退回上一层
  const base = String(row.base_url).replace(/\/+$/, '')
  const candidates = [`${base}/user/balance`]
  const stripped = base.replace(/\/v1$/i, '')
  if (stripped !== base) candidates.push(`${stripped}/user/balance`)
  let lastError = null
  for (const url of candidates) {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}`, 'x-api-key': key },
        signal: AbortSignal.timeout(8000),
      })
      const text = await response.text()
      let payload
      try {
        payload = JSON.parse(text)
      } catch {
        lastError = new Error(`余额接口返回非 JSON（HTTP ${response.status}）`)
        continue
      }
      if (!response.ok) {
        lastError = new Error(`余额接口 HTTP ${response.status}：${text.slice(0, 120)}`)
        continue
      }
      const money = balanceFromPayload(payload)
      if (!money) {
        lastError = new Error('余额接口返回无法识别')
        continue
      }
      store.setUpstreamBalance(row.id, { balance: money.balance, currency: money.currency, error: '' })
      return money
    } catch (error) {
      lastError = error
    }
  }
  store.setUpstreamBalance(row.id, { error: String(lastError?.message ?? '余额接口不可用').slice(0, 200) })
  throw lastError ?? new Error('余额接口不可用')
}

/** 刷新全部官方 API 上游（串行，单个失败不影响其它） */
export const refreshAllUpstreams = async (store, { onlyId = '' } = {}) => {
  const rows = store.listUpstreams().filter((row) => row.enabled && isOfficialApi(row))
  const list = onlyId ? rows.filter((row) => row.id === onlyId) : rows
  let ok = 0
  let failed = 0
  for (const item of list) {
    // listUpstreams 不返回 api_key_enc，取完整行再解密
    const row = store.getUpstream(item.id) ?? item
    try {
      await checkUpstreamBalance(store, row)
      ok += 1
    } catch (error) {
      failed += 1
      log.debug('upstream.balance_refresh_failed', {
        upstream: row.id,
        message: error?.message ?? String(error),
      })
    }
  }
  return { total: list.length, ok, failed }
}

/** 调用后刷新（不节流，调用完就刷） */
export const refreshAfterUpstreamCall = (store, upstreamId) => {
  if (!upstreamId) return
  const cfg = readUpstreamRefresh(store)
  if (!cfg.afterCall) return
  setTimeout(() => {
    void refreshAllUpstreams(store, { onlyId: upstreamId }).catch(() => {})
  }, 800).unref?.()
}

/** 定时器：每秒检查一次，到点刷新全部官方 API 余额 */
export const createUpstreamBalanceTimer = (store) => {
  let lastRun = 0
  let running = false
  const timer = setInterval(async () => {
    const cfg = readUpstreamRefresh(store)
    if (!cfg.enabled || running) return
    if (Date.now() - lastRun < cfg.intervalSec * 1000) return
    running = true
    lastRun = Date.now()
    try {
      const result = await refreshAllUpstreams(store)
      if (result.total) log.info('upstream.balance_timer', result)
    } catch (error) {
      log.warn('upstream.balance_timer_failed', { message: error?.message ?? String(error) })
    } finally {
      running = false
    }
  }, 1_000)
  timer.unref?.()
  return timer
}
