/**
 * DSH 余额刷新策略（全局，存 settings 表的 dsh:refresh）。
 *
 *   enabled   是否开启定时刷新
 *   intervalSec 刷新间隔（秒，最小 60）
 *   afterCall 每次用完某个 DSH 账号后，是否顺手刷一次它的余额
 *
 * 定时器每秒检查一次是否到点；调用后刷新不节流，用完就刷。
 */
import { log } from './http.mjs'
import { refreshAccount } from './dsh.mjs'

const KEY = 'dsh:refresh'


export const DSH_REFRESH_DEFAULT = { enabled: false, intervalSec: 5, afterCall: false }

export const readDshRefresh = (store) => {
  try {
    const raw = store.getSetting(KEY)
    const data = raw ? JSON.parse(raw) : {}
    return {
      enabled: Boolean(data.enabled),
      intervalSec: Math.min(86_400, Math.max(1, Number(data.intervalSec) || DSH_REFRESH_DEFAULT.intervalSec)),
      afterCall: Boolean(data.afterCall),
    }
  } catch {
    return { ...DSH_REFRESH_DEFAULT }
  }
}

export const writeDshRefresh = (store, patch = {}) => {
  const current = readDshRefresh(store)
  const next = {
    enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
    intervalSec: patch.intervalSec === undefined
      ? current.intervalSec
      : Math.min(86_400, Math.max(1, Number(patch.intervalSec) || current.intervalSec)),
    afterCall: patch.afterCall === undefined ? current.afterCall : Boolean(patch.afterCall),
  }
  store.setSetting(KEY, JSON.stringify(next))
  return next
}

/** 刷新某个用户的全部 DSH 账号（串行，失败不影响其它账号） */
export const refreshUserDsh = async (store, userId, { onlyId = '' } = {}) => {
  const rows = store.listDsh(userId).filter((row) => !row.disabled && row.status === 'ok')
  const list = onlyId ? rows.filter((row) => row.id === onlyId) : rows
  let ok = 0
  let failed = 0
  for (const row of list) {
    try {
      await refreshAccount(store, userId, row.id)
      ok += 1
    } catch (error) {
      failed += 1
      log.debug('dsh.balance_refresh_failed', { user: userId, account: row.id, message: error?.message ?? String(error) })
    }
  }
  return { total: list.length, ok, failed }
}

/** 调用后用一次余额刷新（不节流，调用完就刷） */
export const refreshAfterCall = (store, userId, accountId) => {
  if (!accountId) return
  const cfg = readDshRefresh(store)
  if (!cfg.afterCall) return
  setTimeout(() => {
    void refreshUserDsh(store, userId, { onlyId: accountId }).catch(() => {})
  }, 800).unref?.()
}

/** 定时器：每秒检查一次，到点刷新所有用户的 DSH 账号 */
export const createDshBalanceTimer = (store) => {
  let lastRun = 0
  let running = false
  const timer = setInterval(async () => {
    const cfg = readDshRefresh(store)
    if (!cfg.enabled || running) return
    if (Date.now() - lastRun < cfg.intervalSec * 1000) return
    running = true
    lastRun = Date.now()
    try {
      for (const user of store.listUsers()) {
        const result = await refreshUserDsh(store, user.id)
        if (result.total) log.info('dsh.balance_timer', { user: user.id, ...result })
      }
    } catch (error) {
      log.warn('dsh.balance_timer_failed', { message: error?.message ?? String(error) })
    } finally {
      running = false
    }
  }, 1_000)
  timer.unref?.()
  return timer
}
