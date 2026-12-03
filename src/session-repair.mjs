/**
 * 会话数据自愈：把历史遗留的坏结构一次修干净，供三处调用
 *   - 维护页「修复会话结构」（手动）；
 *   - 每次官方记录拉取完成后（自动）；
 *   - 服务启动后台跑一遍（自动，幂等）。
 *
 * 修三类问题：
 *   1. 回答跑到提问前面、同一回答存两条 → 按提问归位并合并；
 *   2. 消息缺字符串 id → 客户端会判整条会话加载失败（空白页），必须补齐；
 *   3. 之前修复误把 updated_at 写成当前时间 → 用 payload.updatedAt 还原。
 *
 * 只改结构不改文字；已正常的数据不会被重写（签名比较），可反复执行。
 */
import { normalizeMessages } from './session-shape.mjs'

const signature = (list) => JSON.stringify((list ?? []).map((message) => [
  message?.role,
  String(message?.content ?? ''),
  (Array.isArray(message?.blocks) ? message.blocks : [])
    .map((block) => String(block?.text ?? block?.query ?? '')).join('\u0001'),
]))

export const repairSessions = (store, userId, { limit = 5000, ids = null } = {}) => {
  // 拉取后只修本次碰到的会话；启动兜底才全量扫（默认 limit）
  const rows = Array.isArray(ids)
    ? ids.map((id) => store.getSession(userId, id)).filter(Boolean)
    : store.listSessions(userId, { limit })
  let scanned = 0
  let changed = 0
  let fixedIds = 0
  let restoredAt = 0
  for (const row of rows) {
    const payload = store.sessionPayload(store.getSession(userId, row.id)).payload
    if (!payload) continue
    scanned += 1
    const before = signature(payload.messages)
    const missingIds = (payload.messages ?? []).some(
      (message) => !message || typeof message.id !== 'string' || !message.id
    )
    const messages = normalizeMessages(payload.messages)
    const sigChanged = signature(messages) !== before
    const desiredUpdatedAt = Number(payload.updatedAt) || Number(row.updated_at) || Date.now()
    const staleTime = Math.abs(Number(row.updated_at) - desiredUpdatedAt) > 1000
    if (!sigChanged && !missingIds && !staleTime) continue
    store.upsertSession(userId, row.id, {
      baseRev: row.rev,
      updatedAt: desiredUpdatedAt,
      payload: { ...payload, messages },
      force: true,
    })
    if (sigChanged) changed += 1
    if (missingIds) fixedIds += 1
    if (staleTime) restoredAt += 1
  }
  return { scanned, changed, fixedIds, restoredAt }
}
