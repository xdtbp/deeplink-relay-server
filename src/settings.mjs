/**
 * 可在 WebUI 里调整的运行参数。
 *
 * 存 settings 表（键值对），改动立即生效，不需要重启：
 * 维护任务每秒都是现读的，不做进程内缓存，避免「改了没生效」。
 *
 * 不在这里的项（监听端口、TLS、数据目录等）属于启动参数，只能改环境变量后重启，
 * WebUI 里以只读方式展示。
 */
import { config } from './config.mjs'

/** 每项：key / 标签 / 类型 / 默认值 / 校验 / 分组 */
export const SETTING_DEFS = [
  {
    key: 'relayName',
    label: '中继名称',
    type: 'text',
    group: 'basic',
    fallback: () => config.name,
    maxLength: 40,
    // 命名入口已统一到「中继配置」卡片，这里不再重复展示；
    // 但定义必须保留，否则 writeSetting 找不到 def，改名会失效。
    hidden: true,
    hint: '客户端连接测试时显示的名称，也出现在 WebUI 左上角副标题',
  },
  {
    key: 'importOverwrite',
    label: '导入时覆盖同名会话',
    type: 'bool',
    group: 'import',
    fallback: () => true,
    hint: '仅在「合并导入」时生效；关闭后，服务端已有更新副本的同名会话会被跳过',
  },
  {
    key: 'trashRetentionDays',
    label: '回收站保留期',
    type: 'select',
    group: 'retention',
    fallback: () => config.sync.trashRetentionDays,
    options: [1, 7, 14, 30],
    unit: '天',
    hint: '删除的会话保留这么久，期间可在 WebUI 恢复；超期自动清理',
  },
  {
    key: 'callsRetentionDays',
    label: '调用记录保留期',
    type: 'number',
    group: 'retention',
    fallback: () => config.callRetentionDays,
    min: 3,
    max: 365,
    unit: '天',
    hint: '用量图表的原始数据来源，调小会丢历史曲线',
  },
  {
    key: 'syncRetentionDays',
    label: '同步流水保留期',
    type: 'number',
    group: 'retention',
    fallback: () => config.sync.retentionDays,
    min: 7,
    max: 730,
    unit: '天',
    hint: '客户端增量同步用的变更记录；设备离线超过这个时间需要全量重同步',
  },
  {
    key: 'searchMaxScan',
    label: '搜索最多扫描会话数',
    type: 'number',
    group: 'advanced',
    fallback: () => config.search.maxScan,
    min: 1000,
    max: 200000,
    unit: '条',
    hint: '按更新时间倒序取最近的若干条；调大更完整，首次搜索也更慢（之后有缓存）',
  },
  {
    key: 'dswebConcurrency',
    label: '官方拉取并发',
    type: 'number',
    group: 'advanced',
    fallback: () => config.dsweb.concurrency,
    min: 1,
    max: 8,
    unit: '条',
    hint: '同时向官方请求几条会话；出现 429 时调小',
  },
  {
    key: 'dswebIntervalMs',
    label: '官方拉取间隔',
    type: 'number',
    group: 'advanced',
    fallback: () => config.dsweb.intervalMs,
    min: 0,
    max: 10000,
    unit: 'ms',
    hint: '每条会话之间的等待时间；官方限流时调大',
  },
  {
    key: 'dswebCooldownMin',
    label: 'DS 限额冷却',
    type: 'number',
    group: 'advanced',
    fallback: () => config.dsweb.cooldownMin,
    min: 5,
    max: 1440,
    unit: '分钟',
    hint: '命中限额后暂停该账号这么久；期间的请求自动切到下一个 DS 账号',
  },
  {
    key: 'dswebDefaultChat',
    label: '聊天默认走 DS 网页账号',
    type: 'bool',
    group: 'advanced',
    fallback: () => true,
    hint: '关闭后聊天走 API 上游；需要时可用请求头 x-relay-upstream: dsweb 指定',
  },
]

const DEF_BY_KEY = new Map(SETTING_DEFS.map((d) => [d.key, d]))

/** 单值读取：类型不对或越界都回落到默认值 */
export const readSetting = (store, key) => {
  const def = DEF_BY_KEY.get(key)
  if (!def) return undefined
  let raw
  try {
    raw = store.getSetting?.(key, '')
  } catch {
    raw = ''
  }
  if (raw === '' || raw == null) return def.fallback()
  if (def.type === 'bool') return raw === '1' || raw === 'true'
  if (def.type === 'number' || def.type === 'select') {
    const value = Number(raw)
    if (!Number.isFinite(value)) return def.fallback()
    if (def.type === 'select' && !def.options.includes(value)) return def.fallback()
    if (def.type === 'number') {
      if (value < def.min || value > def.max) return def.fallback()
    }
    return value
  }
  return String(raw)
}

/** 写入单值；返回规范化后的值。非法输入直接返回旧值，不写脏数据 */
export const writeSetting = (store, key, value) => {
  const def = DEF_BY_KEY.get(key)
  if (!def) return undefined
  let next
  if (def.type === 'bool') {
    next = value === true || value === '1' || value === 1 || value === 'true'
    store.setSetting(key, next ? '1' : '0')
    return next
  }
  if (def.type === 'number' || def.type === 'select') {
    const num = Number(value)
    if (!Number.isFinite(num)) return readSetting(store, key)
    if (def.type === 'select' && !def.options.includes(num)) return readSetting(store, key)
    if (def.type === 'number' && (num < def.min || num > def.max)) return readSetting(store, key)
    next = Math.round(num)
    store.setSetting(key, String(next))
    return next
  }
  next = String(value ?? '').trim().slice(0, def.maxLength ?? 200)
  store.setSetting(key, next)
  return next
}

/** 供 WebUI 渲染：定义 + 当前值 */
export const describeSettings = (store) =>
  SETTING_DEFS.filter((def) => !def.hidden).map((def) => ({
    key: def.key,
    label: def.label,
    type: def.type,
    group: def.group,
    hint: def.hint ?? '',
    unit: def.unit ?? '',
    options: def.options ?? null,
    min: def.min ?? null,
    max: def.max ?? null,
    value: readSetting(store, def.key),
  }))

/** 维护任务用：现读现用 */
export const retentionPolicy = (store) => ({
  trashDays: readSetting(store, 'trashRetentionDays'),
  callsDays: readSetting(store, 'callsRetentionDays'),
  syncDays: readSetting(store, 'syncRetentionDays'),
})

/** 恢复全部运行参数为默认值（只删 SETTING_DEFS 里的键，其它设置不受影响） */
export const resetSettings = (store) => {
  store.deleteSettings(SETTING_DEFS.map((def) => def.key))
  return describeSettings(store)
}
