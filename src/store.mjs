/**
 * 存储层：Node 内置 SQLite（node:sqlite），WAL + 批量事务。
 *
 * 设计要点：
 *  - 聊天同步是写多读多的 IO 场景：WAL 让读写不互斥，批量推送合并成一个事务；
 *  - 每会话独立 rev，写入必须带 baseRev，冲突返回当前内容交给客户端裁决；
 *  - changes 只追加，自增 seq 作为游标；超过保留期且各设备已确认的流水会被清理；
 *  - payload 以 BLOB 存，超过阈值 gzip，既省磁盘也省 WAL 写入量；
 *  - DSH 令牌与上游 Key 用 AES-256-GCM 加密，AAD 绑定记录 id。
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readdirSync, statSync, unlinkSync, copyFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { config } from './config.mjs'
import { cleanSessionTitle } from './session-title.mjs'
import { SecretBox, hashPassword, sha256, randomToken } from './crypto.mjs'

const now = () => Date.now()
const newId = (prefix) => `${prefix}_${randomBytes(8).toString('hex')}`
const clampTime = (value) => {
  const at = Number(value)
  if (!Number.isFinite(at) || at <= 0) return now()
  // 客户端时钟可能超前；夹到 5 分钟内，避免「未来时间戳永远赢」
  return Math.min(at, now() + 5 * 60_000)
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id         TEXT PRIMARY KEY,
  username   TEXT NOT NULL UNIQUE,
  pass_hash  TEXT NOT NULL,
  is_admin   INTEGER NOT NULL DEFAULT 0,
  disabled   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix     TEXT NOT NULL DEFAULT '',
  device     TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL DEFAULT 'device',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS upstreams (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL DEFAULT 'deepseek',
  base_url    TEXT NOT NULL,
  api_key_enc TEXT NOT NULL DEFAULT '',
  enabled     INTEGER NOT NULL DEFAULT 1,
  is_default  INTEGER NOT NULL DEFAULT 0,
  priority    INTEGER NOT NULL DEFAULT 100,
  min_balance REAL NOT NULL DEFAULT 0,
  balance     REAL,
  balance_currency TEXT NOT NULL DEFAULT '',
  balance_checked_at INTEGER NOT NULL DEFAULT 0,
  balance_error TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dsh_accounts (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  name       TEXT NOT NULL,
  token_enc  TEXT NOT NULL DEFAULT '',
  device_id  TEXT NOT NULL DEFAULT '',
  profile    TEXT NOT NULL DEFAULT '{}',
  status     TEXT NOT NULL DEFAULT 'ok',
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_dsh_user ON dsh_accounts(user_id);

-- DeepSeek 网页版账号令牌：只读拉取官方历史，不参与对话转发
CREATE TABLE IF NOT EXISTS ds_web_tokens (
  user_id      TEXT PRIMARY KEY,
  token_enc    TEXT NOT NULL,
  account      TEXT NOT NULL DEFAULT '',
  last_sync_at INTEGER NOT NULL DEFAULT 0,
  auto_enabled INTEGER NOT NULL DEFAULT 0,
  auto_interval_sec INTEGER NOT NULL DEFAULT 300,
  auto_mode    TEXT NOT NULL DEFAULT 'incremental',
  auto_last_run INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  user_id   TEXT NOT NULL,
  id        TEXT NOT NULL,
  rev       INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  deleted   INTEGER NOT NULL DEFAULT 0,
  payload   BLOB,
  size      INTEGER NOT NULL DEFAULT 0,
  encoding  TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_time ON sessions(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS changes (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  session_id TEXT NOT NULL,
  rev        INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_changes_user_seq ON changes(user_id, seq);

CREATE TABLE IF NOT EXISTS cursors (
  user_id    TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  cursor     INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id)
);

CREATE TABLE IF NOT EXISTS calls (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  at         INTEGER NOT NULL,
  method     TEXT NOT NULL,
  path       TEXT NOT NULL,
  profile    TEXT NOT NULL DEFAULT '',
  status     INTEGER NOT NULL,
  ms         INTEGER NOT NULL,
  stream     INTEGER NOT NULL DEFAULT 0,
  dsh_id     TEXT NOT NULL DEFAULT '',
  bytes      INTEGER NOT NULL DEFAULT 0,
  service    TEXT NOT NULL DEFAULT '',
  model      TEXT NOT NULL DEFAULT '',
  tokens_in  INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  units      INTEGER NOT NULL DEFAULT 0,
  unit_kind  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_calls_user_at ON calls(user_id, at);

CREATE TABLE IF NOT EXISTS audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     INTEGER NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  ip     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);

CREATE TABLE IF NOT EXISTS app_files (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  sha256      TEXT NOT NULL,
  storage_key TEXT NOT NULL,
  size        INTEGER NOT NULL,
  mime        TEXT NOT NULL DEFAULT '',
  name        TEXT NOT NULL DEFAULT '',
  is_image    INTEGER NOT NULL DEFAULT 0,
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_files_user ON app_files(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_files_sha ON app_files(sha256);

CREATE TABLE IF NOT EXISTS app_file_refs (
  user_id    TEXT NOT NULL,
  session_id TEXT NOT NULL,
  file_id    TEXT NOT NULL,
  PRIMARY KEY (user_id, session_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_file_refs_file ON app_file_refs(file_id);
`

/** 从会话正文里取出本地归档附件 id（file_xxx），用于维护 app_file_refs 索引 */
const collectFileIds = (payload) => {
  const ids = new Set()
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  for (const message of messages) {
    for (const file of message?.files ?? []) {
      const id = String(file?.id ?? '')
      if (/^file_[A-Za-z0-9_-]{6,64}$/.test(id)) ids.add(id)
    }
  }
  return [...ids]
}

export class Store {
  #db
  #stmts = new Map()
  /** 会话变更订阅者：写入提交后回调，供 SSE 实时推送给其他设备 */
  #changeListeners = new Set()

  /** 订阅会话变更；返回取消订阅函数 */
  onChange(listener) {
    this.#changeListeners.add(listener)
    return () => this.#changeListeners.delete(listener)
  }

  /** 事务提交后广播；单个订阅者异常不影响其他订阅者与写入结果 */
  #emitChange(event) {
    if (this.#changeListeners.size === 0) return
    for (const listener of this.#changeListeners) {
      try {
        listener(event)
      } catch {
        /* 订阅者异常不能影响写库 */
      }
    }
  }

  constructor(file = config.dbFile) {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
    this.#db = new DatabaseSync(file)
    this.file = file
    this.#tune()
    this.#db.exec(SCHEMA)
    this.#migrate()
    this.#migrateV13()
    this.#migrateV14()
    this.#migrateV15()
    this.#migrateDsLane()
    this.#migrateV16()
    this.#migrateV17()
    this.#migrateV18()
    this.#migrateV19()
    this.#migrateV20()
    this.#migrateV21()
    this.#migrateV22()
    this.#migrateV23()
    this.#migrateV24()
    // 索引依赖迁移后的列，必须放在 #migrate 之后；老库不会因缺列而失败
    this.#db.exec('CREATE INDEX IF NOT EXISTS idx_calls_user_service ON calls(user_id, service, at)')
    // 品牌统一：旧库的默认显示名改成中性名称。放在迁移之外无条件执行（幂等），
    // 否则升到 v7 的库不会再进迁移分支；用户自定义成别的名字不会被覆盖。
    // 旧名用转义写法，避免源码与产物里残留历史品牌字样。
    const legacyName = '\u5927\u98de\u9c7c\u4e2d\u7ee7'
    this.#db.exec(
      `UPDATE settings SET value = 'Deeplink Relay'
       WHERE key = 'relayName' AND value IN ('${legacyName}', 'dafeiyu', 'dafeiyu 中继', 'dafeiyu中继', '中继服务器')`
    )
    this.pruneCalls(now() - config.callRetentionDays * 86400_000)
  }

  #tune() {
    const pragmas = [
      'PRAGMA journal_mode = WAL;',
      'PRAGMA synchronous = NORMAL;',
      'PRAGMA busy_timeout = 5000;',
      'PRAGMA foreign_keys = ON;',
      'PRAGMA cache_size = -65536;',
      'PRAGMA mmap_size = 268435456;',
      'PRAGMA temp_store = MEMORY;',
      'PRAGMA wal_autocheckpoint = 1000;',
      'PRAGMA journal_size_limit = 67108864;',
    ]
    for (const sql of pragmas) this.#db.exec(sql)
  }

  /** 从 v1（serve.zip）/ v2 平滑升级：缺列就补列，缺表由 SCHEMA 建 */
  #migrate() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    // 迁移脚本整体幂等（add 会先查列是否存在），所以只在已是最新版本时跳过
    if (version >= 12) return
    const columns = (table) =>
      new Set(this.#db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name))
    const add = (table, column, ddl) => {
      if (!columns(table).has(column)) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
    }
    add('users', 'disabled', 'disabled INTEGER NOT NULL DEFAULT 0')
    add('tokens', 'prefix', "prefix TEXT NOT NULL DEFAULT ''")
    add('tokens', 'revoked_at', 'revoked_at INTEGER NOT NULL DEFAULT 0')
    add('sessions', 'size', 'size INTEGER NOT NULL DEFAULT 0')
    add('sessions', 'encoding', "encoding TEXT NOT NULL DEFAULT ''")
    add('changes', 'at', 'at INTEGER NOT NULL DEFAULT 0')
    add('calls', 'profile', "profile TEXT NOT NULL DEFAULT ''")
    add('calls', 'dsh_id', "dsh_id TEXT NOT NULL DEFAULT ''")
    add('calls', 'bytes', 'bytes INTEGER NOT NULL DEFAULT 0')
    // v3：用量图表所需的模型与计费维度
    add('calls', 'service', "service TEXT NOT NULL DEFAULT ''")
    add('calls', 'model', "model TEXT NOT NULL DEFAULT ''")
    add('calls', 'tokens_in', 'tokens_in INTEGER NOT NULL DEFAULT 0')
    add('calls', 'tokens_out', 'tokens_out INTEGER NOT NULL DEFAULT 0')
    add('calls', 'units', 'units INTEGER NOT NULL DEFAULT 0')
    add('calls', 'unit_kind', "unit_kind TEXT NOT NULL DEFAULT ''")
    // v4：会话软删除（回收站）、设备表、令牌种类
    add('tokens', 'kind', "kind TEXT NOT NULL DEFAULT 'device'")
    add('sessions', 'deleted_at', 'deleted_at INTEGER NOT NULL DEFAULT 0')
    add('sessions', 'title', "title TEXT NOT NULL DEFAULT ''")
    this.#db.exec(`UPDATE tokens SET kind = 'session' WHERE device = 'webui' AND kind = 'device'`)
    // v1 的会话没有 size，补一次，避免统计一直显示 0
    this.#db.exec('UPDATE sessions SET size = LENGTH(payload) WHERE size = 0 AND payload IS NOT NULL')
    // v5：令牌名称、能力白名单、临时禁用
    add('tokens', 'name', "name TEXT NOT NULL DEFAULT ''")
    add('tokens', 'capabilities', "capabilities TEXT NOT NULL DEFAULT ''")
    add('tokens', 'disabled_at', 'disabled_at INTEGER NOT NULL DEFAULT 0')
    // v6：会话置顶
    add('sessions', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0')
    // v7：上游优先级与余额阈值
    //   priority：小的先用（0 最高），同值时按创建时间
    //   min_balance：低于该值跳过；0 表示不检查（单位与上游返回的余额一致）
    add('upstreams', 'priority', 'priority INTEGER NOT NULL DEFAULT 100')
    add('upstreams', 'min_balance', 'min_balance REAL NOT NULL DEFAULT 0')
    add('dsh_accounts', 'priority', 'priority INTEGER NOT NULL DEFAULT 100')
    add('dsh_accounts', 'min_balance', 'min_balance REAL NOT NULL DEFAULT 0')
    // v8：API 上游余额缓存。查询是主动的，结果落库后 defaultUpstream 才能按阈值跳过。
    add('upstreams', 'balance', 'balance REAL')
    add('upstreams', 'balance_currency', "balance_currency TEXT NOT NULL DEFAULT ''")
    add('upstreams', 'balance_checked_at', 'balance_checked_at INTEGER NOT NULL DEFAULT 0')
    add('upstreams', 'balance_error', "balance_error TEXT NOT NULL DEFAULT ''")
    // v9：DeepSeek 网页版账号（官方历史拉取）
    this.#db.exec(`CREATE TABLE IF NOT EXISTS ds_web_tokens (
      user_id      TEXT PRIMARY KEY,
      token_enc    TEXT NOT NULL,
      account      TEXT NOT NULL DEFAULT '',
      last_sync_at INTEGER NOT NULL DEFAULT 0,
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    )`)
    this.#db.exec('PRAGMA user_version = 9;')
    // v10：官方记录定时拉取
    add('ds_web_tokens', 'auto_enabled', 'auto_enabled INTEGER NOT NULL DEFAULT 0')
    add('ds_web_tokens', 'auto_interval_sec', 'auto_interval_sec INTEGER NOT NULL DEFAULT 300')
    add('ds_web_tokens', 'auto_mode', "auto_mode TEXT NOT NULL DEFAULT 'incremental'")
    add('ds_web_tokens', 'auto_last_run', 'auto_last_run INTEGER NOT NULL DEFAULT 0')
    this.#db.exec('PRAGMA user_version = 10;')
    // v11：DS 网页账号支持多账号（账号在上游接口统一管理，每账号独立定时同步）
    //      app_files.remote_id 记录官方附件 id，重复拉取时不再重复下载
    add('app_files', 'remote_id', "remote_id TEXT NOT NULL DEFAULT ''")
    this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_app_files_remote ON app_files(user_id, remote_id) WHERE remote_id <> \'\'')
    this.#db.exec(`CREATE TABLE IF NOT EXISTS ds_web_accounts (
      id                TEXT PRIMARY KEY,
      user_id           TEXT NOT NULL,
      label             TEXT NOT NULL DEFAULT '',
      account           TEXT NOT NULL DEFAULT '',
      token_enc         TEXT NOT NULL,
      is_default        INTEGER NOT NULL DEFAULT 0,
      last_sync_at      INTEGER NOT NULL DEFAULT 0,
      auto_enabled      INTEGER NOT NULL DEFAULT 0,
      auto_interval_sec INTEGER NOT NULL DEFAULT 300,
      auto_mode         TEXT NOT NULL DEFAULT 'incremental',
      auto_last_run     INTEGER NOT NULL DEFAULT 0,
      created_at        INTEGER NOT NULL,
      updated_at        INTEGER NOT NULL
    )`)
    this.#db.exec('CREATE INDEX IF NOT EXISTS idx_ds_web_accounts_user ON ds_web_accounts(user_id)')
    // v11：每用户的「异步拉取（全局）」偏好
    this.#db.exec(`CREATE TABLE IF NOT EXISTS ds_web_prefs (
      user_id             TEXT PRIMARY KEY,
      async_enabled       INTEGER NOT NULL DEFAULT 0,
      async_interval_sec  INTEGER NOT NULL DEFAULT 1,
      updated_at          INTEGER NOT NULL
    )`)
    // 旧单账号数据搬过来；一次性，之后 ds_web_tokens 只读不再写
    if (this.#db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ds_web_tokens'").get()) {
      const migrate = this.#db.prepare(`INSERT OR IGNORE INTO ds_web_accounts
        (id, user_id, label, account, token_enc, is_default, last_sync_at,
         auto_enabled, auto_interval_sec, auto_mode, auto_last_run, created_at, updated_at)
        VALUES (?, ?, '', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`)
      for (const row of this.#db.prepare('SELECT * FROM ds_web_tokens').all()) {
        migrate.run(
          newId('dsa'), row.user_id, row.account ?? '', row.token_enc,
          Number(row.last_sync_at) || 0,
          Number(row.auto_enabled) || 0,
          Number(row.auto_interval_sec) || 300,
          row.auto_mode === 'full' ? 'full' : 'incremental',
          Number(row.auto_last_run) || 0,
          Number(row.created_at) || now(),
          Number(row.updated_at) || now()
        )
      }
    }
    this.#db.exec('PRAGMA user_version = 11;')
    // v12：DS 网页账号作为特殊上游参与排序与故障转移
    add('ds_web_accounts', 'limited_until', 'limited_until INTEGER NOT NULL DEFAULT 0')
    add('ds_web_accounts', 'limited_reason', "limited_reason TEXT NOT NULL DEFAULT ''")
    for (const acc of this.#db.prepare('SELECT id, label, account, created_at FROM ds_web_accounts').all()) {
      const upId = 'dsweb_' + acc.id
      if (this.#db.prepare('SELECT id FROM upstreams WHERE id = ?').get(upId)) continue
      this.#db.prepare(
        `INSERT INTO upstreams (id, name, kind, base_url, api_key_enc, enabled, is_default, priority, created_at, updated_at)
         VALUES (?, ?, 'dsweb', 'dsweb', '', 1, 0, 50, ?, ?)`
      ).run(upId, this.#uniqueUpstreamName(acc.label || acc.account || 'DS 网页账号'), acc.created_at || now(), acc.created_at || now())
    }
    this.#db.exec('PRAGMA user_version = 12;')
  }

  /** v16：备份元数据（显示名 / 手动标记） */
  #migrateV16() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 16) return
    this.#db.exec(`CREATE TABLE IF NOT EXISTS backup_meta (
      name       TEXT PRIMARY KEY,
      label      TEXT NOT NULL DEFAULT '',
      manual     INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT 0
    )`)
    this.#db.exec('PRAGMA user_version = 16;')
  }

  /**
   * 只改标题（补网页生成的标题时用）。
   * 走 upsertSessionFromServer 所以会 bump rev 并通知其他设备，但不改消息内容。
   */
  renameSession(userId, sessionId, title, origin = '') {
    const row = this.getSession(userId, sessionId)
    if (!row || row.deleted) return null
    const payload = this.sessionPayload(row)?.payload
    if (!payload) return null
    const next = String(title ?? '').trim().slice(0, 255)
    if (!next || next === String(payload.title ?? '').trim()) return null
    this.upsertSessionFromServer(userId, sessionId, { ...payload, title: next, updatedAt: Date.now() }, origin)
    return next
  }

  /** v17：异步拉取的旧默认间隔 120 秒太慢（首条之后两分钟才动一格），统一降到 10 秒 */
  #migrateV17() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 17) return
    try {
      this.#db.exec('UPDATE ds_web_prefs SET async_interval_sec = 10 WHERE async_interval_sec = 120')
    } catch {
      /* 老库没有这张表时忽略 */
    }
    this.#db.exec('PRAGMA user_version = 17;')
  }

  /**
   * v18：节奏默认值下调 —— 异步拉取 1 秒一条，余额刷新 5 秒一次（最小都为 1 秒）。
   * 只迁移「等于旧默认值」的项，用户自己填过的其它值保持不动。
   */
  #migrateV18() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 18) return
    try {
      this.#db.exec('UPDATE ds_web_prefs SET async_interval_sec = 1 WHERE async_interval_sec IN (10, 120)')
    } catch {
      /* 老库没有这张表时忽略 */
    }
    for (const key of ['dsh:refresh', 'upstreams:balanceRefresh']) {
      try {
        const row = this.#stmt('SELECT value FROM settings WHERE key = ?').get(key)
        if (!row?.value) continue
        const data = JSON.parse(row.value)
        const sec = Number(data?.intervalSec)
        if (sec === 30 || sec === 60) {
          data.intervalSec = 5
          this.#stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
            .run(key, JSON.stringify(data))
        }
      } catch {
        /* 忽略单个键的异常 */
      }
    }
    this.#db.exec('PRAGMA user_version = 18;')
  }

  /**
   * v19：清理网页自动生成的「日期,星期,,Web,中文」标题前缀。
   * 只改标题文本，不动 rev，避免客户端因为一次改标题而全量刷新。
   */
  #migrateV19() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 19) return
    try {
      const rows = this.#stmt("SELECT id, title FROM sessions WHERE title LIKE '%星期%' OR title LIKE '%Web,中文%'").all()
      const update = this.#stmt('UPDATE sessions SET title = ? WHERE id = ?')
      for (const row of rows) {
        const next = cleanSessionTitle(row.title)
        if (next && next !== row.title) update.run(next, row.id)
      }
    } catch {
      /* 老库结构差异时忽略，标题仍可在读取时清洗 */
    }
    this.#db.exec('PRAGMA user_version = 19;')
  }

  /**
   * v20：客户端接口 v3 —— 会话分源、DS 账号启用开关、任务表与缓存表。
   * 已有官方拉取会话（payload.source=deepseek-web）归到默认 DS 账号源，其余保留 local。
   */
  #migrateV20() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 20) return
    const cols = (table) => new Set(this.#db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name))
    const sessionCols = cols('sessions')
    if (!sessionCols.has('source')) this.#db.exec("ALTER TABLE sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'local'")
    if (!sessionCols.has('origin')) this.#db.exec("ALTER TABLE sessions ADD COLUMN origin TEXT NOT NULL DEFAULT 'sync'")
    if (!sessionCols.has('link_source')) this.#db.exec("ALTER TABLE sessions ADD COLUMN link_source TEXT NOT NULL DEFAULT ''")
    if (!sessionCols.has('link_remote_id')) this.#db.exec("ALTER TABLE sessions ADD COLUMN link_remote_id TEXT NOT NULL DEFAULT ''")
    this.#db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_source ON sessions(user_id, source, updated_at)')
    if (!cols('ds_web_accounts').has('enabled')) this.#db.exec('ALTER TABLE ds_web_accounts ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1')
    this.#db.exec(`CREATE TABLE IF NOT EXISTS client_jobs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}', plan TEXT NOT NULL DEFAULT '',
      progress TEXT NOT NULL DEFAULT '{}', prompts TEXT NOT NULL DEFAULT '[]',
      result TEXT NOT NULL DEFAULT '', events TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER NOT NULL DEFAULT 0
    )`)
    this.#db.exec('CREATE INDEX IF NOT EXISTS idx_client_jobs_user ON client_jobs(user_id, created_at)')
    this.#db.exec(`CREATE TABLE IF NOT EXISTS client_cache (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
    )`)
    try {
      const accounts = this.#db.prepare('SELECT id FROM ds_web_accounts ORDER BY is_default DESC, created_at ASC').all()
      const dsSource = accounts.length ? 'ds:' + accounts[0].id : ''
      if (dsSource) {
        const rows = this.#db.prepare("SELECT id, user_id, payload, encoding FROM sessions WHERE source = 'local'").all()
        const update = this.#db.prepare('UPDATE sessions SET source = ?, origin = ? WHERE id = ? AND user_id = ?')
        for (const row of rows) {
          let payload = null
          try {
            payload = this.#decode(row)
          } catch {
            payload = null
          }
          if (String(payload?.source ?? '') === 'deepseek-web') update.run(dsSource, 'pull', row.id, row.user_id)
        }
      }
    } catch {
      /* 老库结构差异时忽略 */
    }
    this.#db.exec('PRAGMA user_version = 20;')
  }

  /** v21：修复历史遗留的乱码文件名（UTF-8 被按 latin1 读出） */
  #migrateV21() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 21) return
    const fix = (name) => {
      const text = String(name || '')
      if (!text) return text
      try {
        const decoded = Buffer.from(text, 'latin1').toString('utf8')
        if (decoded && !decoded.includes('\uFFFD') && /[\u4e00-\u9fa5]/.test(decoded) && !/[\u4e00-\u9fa5]/.test(text)) return decoded
      } catch { /* 保持原样 */ }
      try {
        if (/%[0-9A-Fa-f]{2}/.test(text)) {
          const decoded = decodeURIComponent(text)
          if (decoded && decoded !== text) return decoded
        }
      } catch { /* 保持原样 */ }
      return text
    }
    try {
      const files = this.#stmt('SELECT id, name FROM app_files WHERE deleted = 0').all()
      const updateFile = this.#stmt('UPDATE app_files SET name = ? WHERE id = ?')
      for (const row of files) {
        const next = fix(row.name)
        if (next !== row.name) updateFile.run(next, row.id)
      }
    } catch { /* 忽略 */ }
    try {
      const rows = this.#stmt('SELECT id, user_id, payload, encoding FROM sessions WHERE deleted = 0').all()
      const update = this.#stmt('UPDATE sessions SET payload = ?, size = ?, encoding = ? WHERE id = ? AND user_id = ?')
      for (const row of rows) {
        let payload = null
        try { payload = this.#decode(row) } catch { payload = null }
        if (!payload || !Array.isArray(payload.messages)) continue
        let changed = false
        for (const message of payload.messages) {
          for (const file of message.files ?? []) {
            const next = fix(file.name)
            if (next !== file.name) { file.name = next; changed = true }
          }
        }
        if (!changed) continue
        const encoded = this.#encode(payload)
        update.run(encoded.blob, encoded.size, encoded.encoding, row.id, row.user_id)
      }
    } catch { /* 忽略 */ }
    this.#db.exec('PRAGMA user_version = 21;')
  }

  /**
   * v22：清掉「空 id / 空标题占位」脏会话。
   *
   * 历史上有一次官方接口返回了不含 chat_session.id 的详情，落库成 id='' 的行；
   * 这类行在列表里显示为「官方会话」，点开 404、删除也 404（路由匹配不到空 id），
   * 表现为「无法读取 / 无法加载详情 / 删不掉」。这里一次性清理。
   */
  #migrateV22() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 22) return
    try {
      this.#db.exec("DELETE FROM sessions WHERE TRIM(id) = ''")
      this.#db.exec("DELETE FROM changes WHERE TRIM(session_id) = ''")
    } catch { /* 老库结构差异时忽略 */ }
    this.#db.exec('PRAGMA user_version = 22;')
  }

  /**
   * v23：DS 账号改为官方实时映射，本地不再保存 `ds:*` 会话。
   * 历史遗留的 ds:* 行（拉取归档、导入误打标）统一并入「本地 / API」，
   * 保证 199皓 只显示官方实时列表，不会和本地归档串台。
   */
  #migrateV23() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 23) return
    try {
      this.#db.exec("UPDATE sessions SET source = 'local' WHERE source LIKE 'ds:%'")
    } catch { /* 老库结构差异时忽略 */ }
    this.#db.exec('PRAGMA user_version = 23;')
  }

  /**
   * v24：附件跟随会话进回收站。
   * 之前删除会话只标记会话本身，附件记录仍是 deleted=0，于是「100 条会话却有 800 多个附件」
   * 全是回收站会话遗留的。这里补上 deleted_at 列，并一次性把「没有任何存活会话引用」的
   * 旧附件标记为删除（保留 24 小时内新上传的，避免误伤刚上传还没发出去的附件）。
   */
  #migrateV24() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 24) return
    const cols = new Set(this.#db.prepare('PRAGMA table_info(app_files)').all().map((row) => row.name))
    if (!cols.has('deleted_at')) {
      this.#db.exec('ALTER TABLE app_files ADD COLUMN deleted_at INTEGER NOT NULL DEFAULT 0')
    }
    // 历史遗留附件不在这里直接对账：老库的 app_file_refs 可能是空的，
    // 先删会把存活会话的附件一起误删。改为打开附件页时「先重建索引、再对账」。
    this.#db.exec('PRAGMA user_version = 24;')
  }

  /** v15：第三方/API 上游的模型目录与协议；能力链条目可绑定模型 */
  #migrateV15() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 15) return
    const cols = (table) => new Set(this.#db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name))
    if (!cols('upstreams').has('models')) this.#db.exec("ALTER TABLE upstreams ADD COLUMN models TEXT NOT NULL DEFAULT ''")
    if (!cols('upstreams').has('protocol')) this.#db.exec("ALTER TABLE upstreams ADD COLUMN protocol TEXT NOT NULL DEFAULT 'openai'")
    if (!cols('upstream_routes').has('model')) this.#db.exec("ALTER TABLE upstream_routes ADD COLUMN model TEXT NOT NULL DEFAULT ''")
    this.#db.exec('PRAGMA user_version = 15;')
  }

  /** v14：按能力（chat/files/search/speech）配置上游顺序 */
  #migrateV14() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 14) return
    this.#db.exec(`CREATE TABLE IF NOT EXISTS upstream_routes (
      user_id     TEXT NOT NULL,
      capability  TEXT NOT NULL,
      upstream_id TEXT NOT NULL,
      position    INTEGER NOT NULL,
      PRIMARY KEY (user_id, capability, position)
    )`)
    this.#db.exec('PRAGMA user_version = 14;')
  }

  /**
   * 过期路线清理：旧的四列共用行号（dsRows）→ DS 独立路线（dsLane）。
   * 幂等，每次启动都跑：没有 dsRows 时什么也不做。
   */
  #migrateDsLane() {
    // 四列里残留的 DS 网页条目（占位或账号）一律作废：DS 现在走独立路线
    this.#db.prepare("DELETE FROM upstream_routes WHERE upstream_id = 'dsweb' OR upstream_id LIKE 'dsweb%'").run()
    const keys = this.#db.prepare("SELECT key, value FROM settings WHERE key LIKE 'upstreams:dsRows:%'").all()
    for (const row of keys) {
      const userId = String(row.key).slice('upstreams:dsRows:'.length)
      const laneKey = 'upstreams:dsLane:' + userId
      if (this.getSetting(laneKey) === null) {
        let rows = {}
        try {
          rows = JSON.parse(row.value || '{}')
        } catch {
          rows = {}
        }
        const ids = Object.keys(rows && typeof rows === 'object' ? rows : {})
          .sort((a, b) => Number(rows[a]) - Number(rows[b]))
          .filter((id) => id && this.#stmt('SELECT id FROM upstreams WHERE id = ?').get(id))
        // 旧配置非空时才写成严格列表；空对象保持「未配置」= 全部账号参与
        if (ids.length) {
          this.setSetting(laneKey, JSON.stringify(ids.map((id) => ({ id }))))
        }
      }
      this.deleteSettings(row.key)
    }
  }

  /** v13：DSH 账号支持停用 */  #migrateV13() {
    const version = this.#db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (version >= 13) return
    const columns = new Set(this.#db.prepare('PRAGMA table_info(dsh_accounts)').all().map((row) => row.name))
    if (!columns.has('disabled')) {
      this.#db.exec('ALTER TABLE dsh_accounts ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0')
    }
    this.#db.exec('PRAGMA user_version = 13;')
  }

  /** 上游名称唯一：重名时追加序号 */
  #uniqueUpstreamName(base) {
    const raw = String(base || 'DS 网页账号').trim().slice(0, 40) || 'DS 网页账号'
    let name = raw
    let n = 2
    while (this.#stmt('SELECT id FROM upstreams WHERE name = ?').get(name)) {
      const suffix = ' ' + n
      name = raw.slice(0, Math.max(1, 40 - suffix.length)) + suffix
      n += 1
    }
    return name
  }

  #stmt(sql) {
    let stmt = this.#stmts.get(sql)
    if (!stmt) {
      stmt = this.#db.prepare(sql)
      this.#stmts.set(sql, stmt)
    }
    return stmt
  }

  #write(fn) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK')
      } catch {
        /* 回滚失败时保留原始错误 */
      }
      throw error
    }
  }

  close() {
    try {
      this.#db.exec('PRAGMA optimize;')
      this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
    } catch {
      /* 关闭时的优化失败不影响退出 */
    }
    this.#db.close()
  }

  /* ------------------------------------------------------------ 用户 */

  async createUser(username, password, isAdmin = false) {
    const id = newId('u')
    const hash = await hashPassword(password)
    this.#stmt(
      'INSERT INTO users (id, username, pass_hash, is_admin, disabled, created_at) VALUES (?, ?, ?, ?, 0, ?)'
    ).run(id, username, hash, isAdmin ? 1 : 0, now())
    return { id, username, isAdmin }
  }

  findUserByName(username) {
    return this.#stmt('SELECT * FROM users WHERE username = ?').get(String(username)) ?? null
  }

  findUserById(id) {
    return this.#stmt('SELECT * FROM users WHERE id = ?').get(String(id)) ?? null
  }

  listUsers() {
    return this.#stmt(
      'SELECT id, username, is_admin, disabled, created_at FROM users ORDER BY created_at'
    ).all()
  }

  async setPassword(userId, password) {
    const hash = await hashPassword(password)
    this.#stmt('UPDATE users SET pass_hash = ? WHERE id = ?').run(hash, userId)
  }

  /** 登录时把旧算法口令升级为新算法；只改哈希，不吊销会话 */
  upgradePasswordHash(userId, hash) {
    return this.#stmt('UPDATE users SET pass_hash = ? WHERE id = ?').run(hash, userId).changes
  }

  /* ------------------------------------------------------------ 文件归档 */

  insertAppFile({ id, userId, sha, storageKey, size, mime, name, isImage, remoteId = '' }) {
    return this.#stmt(
      `INSERT OR REPLACE INTO app_files
       (id, user_id, sha256, storage_key, size, mime, name, is_image, remote_id, deleted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(id, userId, sha, storageKey, size, mime, name, isImage, String(remoteId || ''), now()).changes
  }

  getAppFileByRemote(userId, remoteId) {
    if (!remoteId) return null
    return this.#stmt(
      `SELECT id, user_id, sha256, storage_key, size, mime, name, is_image, remote_id, deleted, created_at
       FROM app_files WHERE user_id = ? AND remote_id = ? AND deleted = 0`
    ).get(userId, remoteId) ?? null
  }

  getAppFile(userId, id) {
    return this.#stmt(
      'SELECT id, user_id, sha256, storage_key, size, mime, name, is_image, deleted, created_at FROM app_files WHERE id = ? AND user_id = ?'
    ).get(id, userId)
  }

  findAppFileOwners(id) {
    return this.#stmt('SELECT DISTINCT user_id FROM app_files WHERE id = ?').all(id).map((r) => r.user_id)
  }

  /** 附件压缩：按 sha 聚合出物理 blob 的引用情况 */
  listBlobStats() {
    return this.#stmt(
      `SELECT sha256, MIN(mime) AS mime, MAX(is_image) AS is_image, MAX(size) AS size,
              COUNT(*) AS refs, COUNT(DISTINCT user_id) AS users
       FROM app_files WHERE deleted = 0 GROUP BY sha256`
    ).all()
  }

  /** 压缩后替换某个 sha 的全部引用（内容变了，哈希与体积一起更新） */
  updateAppFileBlob(oldSha, newSha, size, mime) {
    return this.#write(() =>
      this.#stmt(
        `UPDATE app_files SET sha256 = ?, storage_key = ?, size = ?, mime = ?
         WHERE sha256 = ? AND deleted = 0`
      ).run(newSha, newSha, size, mime, oldSha).changes
    )
  }

  countAppFilesBySha(sha) {
    return this.#stmt('SELECT COUNT(*) AS c FROM app_files WHERE sha256 = ?').get(sha)?.c ?? 0
  }

  listAppFiles(userId, limit = 100) {
    const n = Math.min(5000, Math.max(1, Number(limit) || 100))
    return this.#stmt(
      'SELECT id, sha256, size, mime, name, is_image, created_at FROM app_files WHERE user_id = ? AND deleted = 0 ORDER BY created_at DESC LIMIT ?'
    ).all(userId, n)
  }

  /** 批量取附件元数据：导出时一页只查一次，避免每条附件一次往返 */
  appFilesByIds(userId, ids) {
    const unique = [...new Set((ids ?? []).filter((id) => typeof id === 'string' && id))]
    const rows = []
    // SQLite 变量上限通常 999，按 400 分块留出余量
    for (let i = 0; i < unique.length; i += 400) {
      const chunk = unique.slice(i, i + 400)
      const marks = chunk.map(() => '?').join(',')
      rows.push(
        ...this.#stmt(
          `SELECT id, size, mime, name, is_image, storage_key, created_at FROM app_files
           WHERE user_id = ? AND deleted = 0 AND id IN (${marks})`
        ).all(userId, ...chunk)
      )
    }
    return rows
  }

  /**
   * 导出用分页：按主键 id 升序做 keyset 扫描。
   * 不用 updated_at，是因为导出期间会话被修改会移动位置，导致漏读或重复；
   * id 不可变，断点续传天然稳定，也直接走 (user_id, id) 主键。
   */
  exportSessionsAfter(userId, afterId, limit = 50) {
    const n = Math.min(1000, Math.max(1, Number(limit) || 50))
    return this.#stmt(
      `SELECT id, rev, updated_at, title, pinned, size, payload, encoding
       FROM sessions
       WHERE user_id = ? AND deleted = 0 AND id > ?
       ORDER BY id ASC LIMIT ?`
    ).all(userId, String(afterId ?? ''), n)
  }

  /** 附件页：按文件名 / 所属会话标题搜索，支持只看图片或只看文件 */
  searchAppFiles(userId, { q = '', kind = '', limit = 60, offset = 0 } = {}) {
    const where = ['user_id = ?', 'deleted = 0']
    const args = [userId]
    if (kind === 'image') where.push('is_image = 1')
    else if (kind === 'file') where.push('is_image = 0')
    const text = String(q ?? '').trim()
    if (text) {
      const like = `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
      where.push(
        `(name LIKE ? ESCAPE '\\' OR id IN (
            SELECT file_id FROM app_file_refs
            WHERE user_id = ? AND session_id IN (
              SELECT id FROM sessions WHERE user_id = ? AND title LIKE ? ESCAPE '\\'
            )))`
      )
      args.push(like, userId, userId, like)
    }
    const clause = where.join(' AND ')
    const total =
      this.#stmt(`SELECT COUNT(*) AS c FROM app_files WHERE ${clause}`).get(...args)?.c ?? 0
    const rows = this.#stmt(
      `SELECT id, size, mime, name, is_image, remote_id, created_at
       FROM app_files WHERE ${clause}
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
    ).all(...args, Math.min(500, Math.max(1, limit)), Math.max(0, offset))
    return { total, rows }
  }

  /**
   * 本地附件搜索（只查本地归档，不涉及 DS 账号的远端附件）。
   * 只按文件名匹配；可限定 kind=image/file 与某个会话。
   */
  searchLocalFiles(userId, { q = '', kind = '', sessionId = '', limit = 60, offset = 0 } = {}) {
    const where = ['f.user_id = ?', 'f.deleted = 0']
    const args = [userId]
    if (kind === 'image') where.push('f.is_image = 1')
    else if (kind === 'file') where.push('f.is_image = 0')
    if (sessionId) {
      where.push('f.id IN (SELECT file_id FROM app_file_refs WHERE user_id = ? AND session_id = ?)')
      args.push(userId, String(sessionId))
    }
    const text = String(q ?? '').trim()
    if (text) {
      where.push("f.name LIKE ? ESCAPE '\\'")
      args.push(`%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`)
    }
    const clause = where.join(' AND ')
    const total = this.#stmt(`SELECT COUNT(*) AS c FROM app_files f WHERE ${clause}`).get(...args)?.c ?? 0
    const rows = this.#stmt(
      `SELECT f.id, f.size, f.mime, f.name, f.is_image, f.remote_id, f.created_at
       FROM app_files f WHERE ${clause}
       ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?`
    ).all(...args, Math.min(500, Math.max(1, limit)), Math.max(0, offset))
    return { total, rows }
  }

  /** 附件 → 所属会话（id + 标题），用于附件页显示与「回到会话」 */
  fileSessionRefs(userId, fileIds) {
    const map = new Map()
    const unique = [...new Set((fileIds ?? []).filter((id) => typeof id === 'string' && id))]
    for (let i = 0; i < unique.length; i += 400) {
      const chunk = unique.slice(i, i + 400)
      const marks = chunk.map(() => '?').join(',')
      const rows = this.#stmt(
        `SELECT r.file_id AS file_id, s.id AS session_id, s.title AS title, s.source AS source
         FROM app_file_refs r
         LEFT JOIN sessions s ON s.user_id = r.user_id AND s.id = r.session_id
         WHERE r.user_id = ? AND r.file_id IN (${marks})`
      ).all(userId, ...chunk)
      for (const row of rows) {
        const list = map.get(row.file_id) ?? []
        if (list.length < 8) list.push({ id: row.session_id, title: row.title || '', source: row.source || 'local' })
        map.set(row.file_id, list)
      }
    }
    return map
  }

  countFileRefs(userId) {
    return this.#stmt('SELECT COUNT(*) AS c FROM app_file_refs WHERE user_id = ?').get(userId)?.c ?? 0
  }

  /** 旧数据没有引用索引：按会话正文重建一次（附件页第一次打开时调用） */
  rebuildFileRefs(userId) {
    const rows = this.#stmt(
      'SELECT id, payload, encoding FROM sessions WHERE user_id = ? AND deleted = 0'
    ).all(userId)
    return this.#write(() => {
      let files = 0
      for (const row of rows) {
        let payload = null
        try {
          payload = this.#decode(row)
        } catch {
          continue
        }
        const ids = collectFileIds(payload)
        this.#replaceFileRefs(userId, row.id, ids)
        files += ids.length
      }
      return { sessions: rows.length, refs: files }
    })
  }

  /** 只重建索引、自己不开事务：调用方通常在 #write 事务里（不能嵌套 BEGIN） */
  #replaceFileRefs(userId, sessionId, ids) {
    try {
      this.#stmt('DELETE FROM app_file_refs WHERE user_id = ? AND session_id = ?').run(userId, sessionId)
      if (!ids.length) return
      const add = this.#stmt('INSERT OR IGNORE INTO app_file_refs (user_id, session_id, file_id) VALUES (?, ?, ?)')
      for (const fileId of ids.slice(0, config.files.maxRefs)) add.run(userId, sessionId, fileId)
    } catch {
      /* 附件索引失败不影响会话写入 */
    }
  }

  /**
   * 会话删除/恢复时联动附件。
   * 附件可能被多个会话共享（内容寻址），所以只在「没有其它存活会话引用」时才进回收站；
   * 恢复会话时把它引用的附件一并恢复。
   */
  #trashSessionFiles(userId, sessionId) {
    try {
      this.#stmt(
        `UPDATE app_files SET deleted = 1, deleted_at = ?
         WHERE user_id = ? AND deleted = 0
           AND id IN (SELECT file_id FROM app_file_refs WHERE user_id = ? AND session_id = ?)
           AND id NOT IN (
             SELECT r.file_id FROM app_file_refs r
             JOIN sessions s ON s.user_id = r.user_id AND s.id = r.session_id
             WHERE r.user_id = ? AND s.deleted = 0
           )`
      ).run(now(), userId, userId, sessionId, userId)
    } catch {
      /* 联动失败不影响会话状态 */
    }
  }

  #restoreSessionFiles(userId, sessionId) {
    try {
      this.#stmt(
        `UPDATE app_files SET deleted = 0, deleted_at = 0
         WHERE user_id = ? AND id IN (
           SELECT file_id FROM app_file_refs WHERE user_id = ? AND session_id = ?
         )`
      ).run(userId, userId, sessionId)
    } catch {
      /* 同上 */
    }
  }

  /** 永久删除会话的附件索引，并清掉已经没人引用的回收站附件记录 */
  #purgeSessionFiles(userId, sessionId) {
    try {
      this.#stmt('DELETE FROM app_file_refs WHERE user_id = ? AND session_id = ?').run(userId, sessionId)
      this.#stmt(
        `DELETE FROM app_files
         WHERE user_id = ? AND deleted = 1
           AND id NOT IN (SELECT file_id FROM app_file_refs WHERE user_id = ?)`
      ).run(userId, userId)
    } catch {
      /* 清理失败留到下次 */
    }
  }

  /**
   * 兜底对账：把「没有任何存活会话引用」的附件标记为删除。
   * 每个用户每个进程只跑一次，放在打开附件页时调用，避免每次列表都全表扫描。
   */
  reconcileAttachments(userId, { graceMs = 86_400_000 } = {}) {
    return this.#write(() => {
      const at = now()
      // 只对「有引用但引用都来自回收站会话」或「超过缓冲期的无引用文件」下手；
      // 24h 内刚上传、还没发出去的附件不动。
      return this.#stmt(
        `UPDATE app_files SET deleted = 1, deleted_at = ?
         WHERE user_id = ? AND deleted = 0
           AND (created_at < ? OR id IN (SELECT file_id FROM app_file_refs WHERE user_id = ?))
           AND id NOT IN (
             SELECT r.file_id FROM app_file_refs r
             JOIN sessions s ON s.user_id = r.user_id AND s.id = r.session_id
             WHERE r.user_id = ? AND s.deleted = 0
           )`
      ).run(at, userId, at - Math.max(0, Number(graceMs) || 0), userId, userId).changes
    })
  }

  syncAppFileRefs(userId, sessionId, fileIds) {
    const remove = this.#stmt('DELETE FROM app_file_refs WHERE user_id = ? AND session_id = ?')
    const add = this.#stmt('INSERT OR IGNORE INTO app_file_refs (user_id, session_id, file_id) VALUES (?, ?, ?)')
    const tx = () => {
      remove.run(userId, sessionId)
      for (const fileId of fileIds) {
        if (typeof fileId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(fileId)) add.run(userId, sessionId, fileId)
      }
    }
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      tx()
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  deleteAppFile(userId, id) {
    return this.#stmt('UPDATE app_files SET deleted = 1, deleted_at = ? WHERE id = ? AND user_id = ?').run(now(), id, userId).changes
  }

  /* ------------------------------------------------------------ 令牌 */

  /**
   * 签发令牌。
   * kind=session 用于 WebUI 登录会话（不出现在令牌管理列表里，避免「网页登录也要令牌」的困惑）；
   * kind=device 是给客户端设备用的接入令牌。
   */
  /**
   * 签发令牌。
   * options.name         备注名
   * options.capabilities 允许的能力数组；空数组表示「全部允许」
   * options.expiresAt    绝对过期时间（毫秒），优先于 days；传 0 表示永不过期
   */
  issueToken(userId, device = '', days = 90, kind = 'device', options = {}) {
    const token = randomToken('shr_', 32)
    const id = newId('t')
    const created = now()
    const name = String(options.name ?? '').slice(0, 60)
    const capabilities = Array.isArray(options.capabilities)
      ? options.capabilities.filter((c) => typeof c === 'string').slice(0, 12)
      : []
    const capsJson = capabilities.length ? JSON.stringify(capabilities) : ''
    let expires
    if (options.expiresAt !== undefined) {
      const wanted = Number(options.expiresAt)
      // 0 或负数 → 永不过期（用 0 表示，findToken 会跳过过期判断）
      expires = Number.isFinite(wanted) && wanted > 0 ? wanted : 0
    } else {
      expires = created + Math.max(1, Number(days) || 90) * 86400_000
    }
    const prefix = token.slice(0, 12)
    this.#stmt(
      `INSERT INTO tokens (id, user_id, token_hash, prefix, device, kind, name, capabilities, created_at, expires_at, last_seen, revoked_at, disabled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)`
    ).run(id, userId, sha256(token), prefix, String(device).slice(0, 80), kind, name, capsJson, created, expires)
    return { token, id, prefix, name, capabilities, expiresAt: expires, createdAt: created }
  }

  findToken(token) {
    if (!token || token.length > 200) return null
    const row = this.#stmt('SELECT * FROM tokens WHERE token_hash = ?').get(sha256(token))
    if (!row) return null
    // 吊销与过期在这里拦；禁用交给上层给出更明确的原因
    if (row.revoked_at) return null
    if (row.expires_at > 0 && row.expires_at < now()) return null
    return row
  }

  /** 不过滤状态：用于把「已禁用」和「已失效」区分开，给出可读错误 */
  findTokenRaw(token) {
    if (!token || token.length > 200) return null
    return this.#stmt('SELECT * FROM tokens WHERE token_hash = ?').get(sha256(token)) ?? null
  }

  /** 临时禁用 / 恢复；不删记录，客户端凭据保持不变 */
  /** 改令牌备注名；返回是否命中（未吊销且属于该用户） */
  setTokenName(id, userId, name) {
    return this.#stmt(
      'UPDATE tokens SET name = ? WHERE id = ? AND user_id = ? AND revoked_at = 0'
    ).run(String(name).slice(0, 60), id, userId).changes > 0
  }

  setTokenDisabled(id, userId, disabled) {
    return this.#stmt(
      'UPDATE tokens SET disabled_at = ? WHERE id = ? AND user_id = ? AND revoked_at = 0'
    ).run(disabled ? now() : 0, id, userId).changes
  }

  touchToken(id, lastSeen) {
    this.#stmt('UPDATE tokens SET last_seen = ? WHERE id = ?').run(lastSeen, id)
  }

  /** 令牌管理列表只列设备令牌；WebUI 会话令牌对用户不可见 */
  listTokens(userId) {
    return this.#stmt(
      `SELECT id, prefix, device, kind, name, capabilities, created_at, expires_at, last_seen, revoked_at, disabled_at
       FROM tokens WHERE user_id = ? AND kind = 'device' ORDER BY created_at DESC`
    ).all(userId)
  }

  /** 设备列表：按 device 聚合设备令牌的最近活跃时间 */
  listDevices(userId) {
    return this.#stmt(
      `SELECT device,
              MAX(last_seen) AS last_seen,
              MIN(created_at) AS created_at,
              COUNT(*) AS token_count,
              SUM(CASE WHEN revoked_at > 0 THEN 1 ELSE 0 END) AS revoked_count
       FROM tokens
       WHERE user_id = ? AND kind = 'device' AND device <> ''
       GROUP BY device
       ORDER BY last_seen DESC`
    ).all(userId)
  }

  revokeByDevice(userId, device) {
    return this.#stmt(
      'UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND device = ? AND kind = ? AND revoked_at = 0'
    ).run(now(), userId, String(device), 'device').changes
  }

  getTokenById(userId, id) {
    return this.#stmt('SELECT id, device, revoked_at FROM tokens WHERE id = ? AND user_id = ?').get(id, userId)
  }

  revokeToken(id, userId) {
    return this.#stmt('UPDATE tokens SET revoked_at = ? WHERE id = ? AND user_id = ?').run(now(), id, userId)
      .changes
  }

  /** 从列表彻底删除：只允许已吊销或已过期的令牌，避免误删在用令牌 */
  purgeToken(id, userId) {
    return this.#stmt(
      `DELETE FROM tokens WHERE id = ? AND user_id = ?
         AND (revoked_at > 0 OR (expires_at > 0 AND expires_at < ?))`
    ).run(id, userId, now()).changes
  }

  /** 一键清理自己所有已吊销 / 已过期的令牌 */
  purgeRevoked(userId) {
    return this.#stmt('DELETE FROM tokens WHERE user_id = ? AND (revoked_at > 0 OR expires_at < ?)').run(
      userId,
      now()
    ).changes
  }

  revokeAll(userId) {
    return this.#stmt('UPDATE tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at = 0').run(now(), userId)
      .changes
  }

  /* ------------------------------------------------------------ 配置 */

  getSetting(key, fallback = null) {
    const row = this.#stmt('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? row.value : fallback
  }

  setSetting(key, value) {
    this.#stmt(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run(key, String(value))
  }

  deleteSettings(keys) {
    const list = Array.isArray(keys) ? keys : [keys]
    if (!list.length) return 0
    const marks = list.map(() => '?').join(',')
    return this.#stmt(`DELETE FROM settings WHERE key IN (${marks})`).run(...list).changes
  }

  /* ------------------------------------------------------------ 上游 */

  listUpstreams() {
    return this.#stmt(
      `SELECT id, name, kind, base_url, enabled, is_default, created_at, updated_at,
              priority, min_balance, balance, balance_currency, balance_checked_at, balance_error,
              models, protocol,
              CASE WHEN api_key_enc = '' THEN 0 ELSE 1 END AS has_key
       FROM upstreams ORDER BY priority ASC, is_default DESC, created_at`
    ).all()
  }

  /**
   * 统一上游视图：DSH 账号 + API 上游，按优先级合并。
   * WebUI「已配置的上游 API」用它展示与排序，用户不必关心底层是哪种。
   */
  listAllUpstreams(userId) {
    const api = this.#stmt(
      `SELECT id, name, kind, base_url, enabled, is_default, priority, min_balance,
              balance, balance_currency, balance_checked_at, balance_error, models, protocol,
              CASE WHEN api_key_enc = '' THEN 0 ELSE 1 END AS has_key,
              created_at, updated_at
       FROM upstreams ORDER BY priority ASC, created_at`
    ).all().map((row) => ({ ...row, source: 'api' }))
    const dsh = this.#stmt(
      `SELECT id, name, status, is_default, disabled, priority, min_balance, profile, created_at, updated_at, last_used
       FROM dsh_accounts WHERE user_id = ? ORDER BY priority ASC, created_at`
    ).all(userId).map((row) => ({ ...row, source: 'dsh' }))
    return [...dsh, ...api].sort((a, b) => {
      const pa = Number(a.priority ?? 100)
      const pb = Number(b.priority ?? 100)
      return pa !== pb ? pa - pb : Number(a.created_at) - Number(b.created_at)
    })
  }

  /**
   * DS 独立路线：DS 账号积木 + 语音服务积木的有序列表。
   * null = 从未配置（兼容旧库：全部 DS 账号按优先级参与）；
   * 数组 = 严格按列表执行，空数组表示不启用 DS 网页账号。
   */
  getUpstreamDsLane(userId) {
    const raw = this.getSetting('upstreams:dsLane:' + userId)
    if (raw === null) return null
    try {
      const data = JSON.parse(raw || '[]')
      if (!Array.isArray(data)) return []
      const out = []
      for (const entry of data) {
        const id = String((entry && typeof entry === 'object' ? entry.id : entry) ?? '').slice(0, 120)
        if (!id || out.some((item) => item.id === id)) continue
        out.push({ id })
        if (out.length >= 50) break
      }
      return out
    } catch {
      return []
    }
  }

  saveUpstreamDsLane(userId, lane) {
    const clean = []
    for (const entry of Array.isArray(lane) ? lane : []) {
      const id = String((entry && typeof entry === 'object' ? entry.id : entry) ?? '').slice(0, 120)
      if (!id || clean.some((item) => item.id === id)) continue
      clean.push({ id })
      if (clean.length >= 50) break
    }
    this.setSetting('upstreams:dsLane:' + userId, JSON.stringify(clean))
    // 旧行号配置已经被独立路线取代，直接清掉
    this.deleteSettings('upstreams:dsRows:' + userId)
    return clean
  }

  /** 某能力的上游顺序（upstream_id 或 dsh:<账号id>） */
  listUpstreamRoutes(userId, capability) {
    const rows = this.#stmt(
      'SELECT capability, upstream_id, model FROM upstream_routes WHERE user_id = ? ORDER BY capability, position'
    ).all(userId)
    const out = { chat: [], files: [], search: [], speech: [] }
    for (const row of rows) {
      if (!out[row.capability]) out[row.capability] = []
      out[row.capability].push({ id: row.upstream_id, model: row.model || '' })
    }
    if (capability) return out[capability] ?? []
    return out
  }

  /** 整体替换能力链；传 null 表示清空该能力 */
  saveUpstreamRoutes(userId, routes) {
    return this.#write(() => {
      this.#stmt('DELETE FROM upstream_routes WHERE user_id = ?').run(userId)
      const insert = this.#stmt(
        'INSERT INTO upstream_routes (user_id, capability, upstream_id, model, position) VALUES (?, ?, ?, ?, ?)'
      )
      for (const capability of ['chat', 'files', 'search', 'speech']) {
        const list = Array.isArray(routes?.[capability]) ? routes[capability] : []
        list.slice(0, 50).forEach((entry, index) => {
          const id = typeof entry === 'string' ? entry : String(entry?.id ?? '')
          const model = typeof entry === 'string' ? '' : String(entry?.model ?? '').slice(0, 100)
          if (id) insert.run(userId, capability, String(id).slice(0, 80), model, index)
        })
      }
    })
  }

  /** 调整优先级与余额阈值；source 决定改哪张表 */
  setUpstreamPriority(source, id, userId, { priority, minBalance }) {
    const sets = []
    const args = []
    if (priority !== undefined && priority !== null) {
      sets.push('priority = ?')
      args.push(Math.max(0, Math.trunc(Number(priority)) || 0))
    }
    if (minBalance !== undefined && minBalance !== null) {
      sets.push('min_balance = ?')
      args.push(Math.max(0, Number(minBalance) || 0))
    }
    if (!sets.length) return false
    sets.push('updated_at = ?')
    args.push(now())
    if (source === 'dsh') {
      args.push(id, userId)
      return this.#stmt(
        `UPDATE dsh_accounts SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`
      ).run(...args).changes > 0
    }
    args.push(id)
    return this.#stmt(`UPDATE upstreams SET ${sets.join(', ')} WHERE id = ?`).run(...args).changes > 0
  }

  /** 记录 API 上游最近一次余额查询结果；失败时只更新 error/checked_at，保留旧余额 */
  setUpstreamBalance(id, { balance, currency = '', error = '' } = {}) {
    const at = now()
    const hasBalance = balance !== undefined && balance !== null && Number.isFinite(Number(balance))
    return this.#stmt(
      `UPDATE upstreams
       SET balance = CASE WHEN ? THEN ? ELSE balance END,
           balance_currency = CASE WHEN ? THEN ? ELSE balance_currency END,
           balance_checked_at = ?,
           balance_error = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(
      hasBalance ? 1 : 0,
      hasBalance ? Number(balance) : null,
      hasBalance ? 1 : 0,
      String(currency || '').slice(0, 12),
      at,
      String(error || '').slice(0, 200),
      at,
      id
    ).changes > 0
  }

  /** 可用的 API 上游，按优先级排序（余额/停用过滤在前端与代理各自处理） */
  enabledUpstreamsByPriority() {
    return this.#stmt(
      'SELECT * FROM upstreams WHERE enabled = 1 ORDER BY priority ASC, is_default DESC, created_at'
    ).all()
  }

  getUpstream(idOrName) {
    return (
      this.#stmt('SELECT * FROM upstreams WHERE id = ?').get(String(idOrName)) ??
      this.#stmt('SELECT * FROM upstreams WHERE name = ?').get(String(idOrName)) ??
      null
    )
  }

  /** 默认上游：先尊重 is_default，再按优先级；余额不足的跳过（阈值 0 表示不检查） */
  defaultUpstream() {
    const rows = this.#stmt(
      `SELECT * FROM upstreams WHERE enabled = 1
       ORDER BY priority ASC, created_at ASC`
    ).all()
    if (!rows.length) return null
    // API 上游余额来自「刷新余额」后的缓存；未知余额不拦，避免误伤
    for (const row of rows) {
      const min = Number(row.min_balance ?? 0)
      if (min <= 0) return row
      // 只对已知余额的上游做过滤；未知余额不拦，避免误伤
      const known = Number(row.balance)
      if (!Number.isFinite(known)) return row
      if (known >= min) return row
    }
    // 全部低于阈值时退回第一个可用，避免彻底不可用
    return rows[0]
  }

  createUpstream({ name, baseUrl, kind = 'deepseek', apiKey = '', isDefault = false, models = [], protocol = 'openai' }) {
    const id = newId('up')
    const at = now()
    this.#write(() => {
      if (isDefault) this.#stmt('UPDATE upstreams SET is_default = 0').run()
      this.#stmt(
        `INSERT INTO upstreams (id, name, kind, base_url, api_key_enc, enabled, is_default, models, protocol, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
      ).run(
        id,
        name,
        kind,
        baseUrl,
        apiKey ? SecretBox.seal(apiKey, `upstream:${id}`) : '',
        isDefault ? 1 : 0,
        JSON.stringify(Array.isArray(models) ? models.slice(0, 30) : []),
        protocol === 'anthropic' ? 'anthropic' : 'openai',
        at,
        at
      )
    })
    return id
  }

  updateUpstream(id, patch) {
    const row = this.#stmt('SELECT * FROM upstreams WHERE id = ?').get(id)
    if (!row) return false
    const at = now()
    this.#write(() => {
      if (patch.name !== undefined) this.#stmt('UPDATE upstreams SET name = ? WHERE id = ?').run(patch.name, id)
      if (patch.baseUrl !== undefined) {
        this.#stmt('UPDATE upstreams SET base_url = ? WHERE id = ?').run(patch.baseUrl, id)
      }
      if (patch.kind !== undefined) this.#stmt('UPDATE upstreams SET kind = ? WHERE id = ?').run(patch.kind, id)
      if (patch.enabled !== undefined) {
        this.#stmt('UPDATE upstreams SET enabled = ? WHERE id = ?').run(patch.enabled ? 1 : 0, id)
      }
      if (patch.models !== undefined) {
        this.#stmt('UPDATE upstreams SET models = ? WHERE id = ?').run(
          JSON.stringify(Array.isArray(patch.models) ? patch.models.slice(0, 30) : []),
          id
        )
      }
      if (patch.protocol !== undefined) {
        this.#stmt('UPDATE upstreams SET protocol = ? WHERE id = ?').run(
          patch.protocol === 'anthropic' ? 'anthropic' : 'openai',
          id
        )
      }
      if (patch.apiKey !== undefined) {
        const enc = patch.apiKey ? SecretBox.seal(patch.apiKey, `upstream:${id}`) : ''
        this.#stmt('UPDATE upstreams SET api_key_enc = ? WHERE id = ?').run(enc, id)
      }
      if (patch.isDefault) {
        this.#stmt('UPDATE upstreams SET is_default = 0').run()
        this.#stmt('UPDATE upstreams SET is_default = 1 WHERE id = ?').run(id)
      }
      this.#stmt('UPDATE upstreams SET updated_at = ? WHERE id = ?').run(at, id)
    })
    return true
  }

  deleteUpstream(id) {
    // 必须先确认存在：#write 本身不返回值，调用方靠布尔判断是否 404
    if (!this.#stmt('SELECT 1 FROM upstreams WHERE id = ?').get(id)) return false
    this.#write(() => {
      this.#stmt('DELETE FROM upstreams WHERE id = ?').run(id)
      const left = this.#stmt('SELECT id FROM upstreams ORDER BY created_at LIMIT 1').get()
      if (left) this.#stmt('UPDATE upstreams SET is_default = 1 WHERE id = ?').run(left.id)
    })
    return true
  }

  decryptUpstreamKey(row) {
    return row?.api_key_enc ? SecretBox.open(row.api_key_enc, `upstream:${row.id}`) : ''
  }

  /* ------------------------------------------------------------ DSH 账号 */

  /* ---------------------------------------------------- DeepSeek 网页版账号 */

  /** 账号列表（不带令牌），默认账号排最前 */
  listDsWebAccounts(userId) {
    return this.#stmt(
      `SELECT id, user_id, label, account, is_default, enabled, last_sync_at,
              auto_enabled, auto_interval_sec, auto_mode, auto_last_run,
              limited_until, limited_reason, created_at, updated_at
       FROM ds_web_accounts WHERE user_id = ?
       ORDER BY is_default DESC, created_at`
    ).all(userId)
  }

  getDsWebAccount(userId, id) {
    return this.#stmt('SELECT * FROM ds_web_accounts WHERE user_id = ? AND id = ?').get(userId, id) ?? null
  }

  getDefaultDsWebAccount(userId) {
    return this.#stmt(
      'SELECT * FROM ds_web_accounts WHERE user_id = ? ORDER BY is_default DESC, created_at LIMIT 1'
    ).get(userId) ?? null
  }

  /** 新建账号；第一个账号自动成为默认 */
  createDsWebAccount(userId, { tokenEnc, account = '', label = '', isDefault = false }) {
    const id = newId('dsa')
    const at = now()
    this.#write(() => {
      const empty = !this.#stmt('SELECT id FROM ds_web_accounts WHERE user_id = ? LIMIT 1').get(userId)
      if (isDefault || empty) this.#stmt('UPDATE ds_web_accounts SET is_default = 0 WHERE user_id = ?').run(userId)
      this.#stmt(
        `INSERT INTO ds_web_accounts
         (id, user_id, label, account, token_enc, is_default, last_sync_at,
          auto_enabled, auto_interval_sec, auto_mode, auto_last_run, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, 0, 300, 'incremental', 0, ?, ?)`
      ).run(id, userId, String(label).slice(0, 60), String(account).slice(0, 120), tokenEnc, isDefault || empty ? 1 : 0, at, at)
      // 作为特殊上游出现在「已配置的上游」，参与优先级与故障转移
      this.#stmt(
        `INSERT INTO upstreams (id, name, kind, base_url, api_key_enc, enabled, is_default, priority, created_at, updated_at)
         VALUES (?, ?, 'dsweb', 'dsweb', '', 1, 0, 50, ?, ?)`
      ).run('dsweb_' + id, this.#uniqueUpstreamName(label || account || 'DS 网页账号'), at, at)
    })
    return id
  }

  updateDsWebAccount(userId, id, { label, isDefault, account, enabled } = {}) {
    const row = this.getDsWebAccount(userId, id)
    if (!row) return false
    this.#write(() => {
      if (isDefault) this.#stmt('UPDATE ds_web_accounts SET is_default = 0 WHERE user_id = ?').run(userId)
      const nextLabel = label === undefined ? row.label : String(label).slice(0, 60)
      const nextEnabled = enabled === undefined ? Number(row.enabled ?? 1) : (enabled ? 1 : 0)
      this.#stmt(
        `UPDATE ds_web_accounts
         SET label = ?, account = ?, is_default = ?, enabled = ?, updated_at = ?
         WHERE user_id = ? AND id = ?`
      ).run(
        nextLabel,
        account === undefined ? row.account : String(account).slice(0, 120),
        isDefault ? 1 : row.is_default,
        nextEnabled,
        now(), userId, id
      )
      if (label !== undefined) {
        const name = this.#uniqueUpstreamName(nextLabel || row.account || 'DS 网页账号')
        this.#stmt('UPDATE upstreams SET name = ?, updated_at = ? WHERE id = ?').run(name, now(), 'dsweb_' + id)
      }
    })
    return true
  }

  /** 删除账号；若删的是默认账号，把最早创建的另一个提为默认 */
  deleteDsWebAccount(userId, id) {
    return this.#write(() => {
      const row = this.getDsWebAccount(userId, id)
      if (!row) return false
      this.#stmt('DELETE FROM ds_web_accounts WHERE user_id = ? AND id = ?').run(userId, id)
      this.#stmt('DELETE FROM upstreams WHERE id = ?').run('dsweb_' + id)
      // DS 独立路线里也一并移除，避免留下过期条目
      const lane = this.getUpstreamDsLane(userId)
      if (Array.isArray(lane) && lane.some((entry) => entry.id === 'dsweb_' + id)) {
        this.saveUpstreamDsLane(userId, lane.filter((entry) => entry.id !== 'dsweb_' + id))
      }
      if (row.is_default) {
        const next = this.#stmt(
          'SELECT id FROM ds_web_accounts WHERE user_id = ? ORDER BY created_at LIMIT 1'
        ).get(userId)
        if (next) this.#stmt('UPDATE ds_web_accounts SET is_default = 1 WHERE id = ?').run(next.id)
      }
      return true
    })
  }

  /** 兼容旧接口：默认账号 */
  getDsWebToken(userId) {
    return this.getDefaultDsWebAccount(userId)
  }

  /** 兼容旧接口：覆盖默认账号，没有就新建 */
  saveDsWebToken(userId, tokenEnc, account = '') {
    const def = this.getDefaultDsWebAccount(userId)
    if (!def) return this.createDsWebAccount(userId, { tokenEnc, account, isDefault: true })
    this.#stmt('UPDATE ds_web_accounts SET token_enc = ?, account = ?, updated_at = ? WHERE id = ?')
      .run(tokenEnc, String(account).slice(0, 120), now(), def.id)
    return def.id
  }

  touchDsWebSync(userId, accountId, at = Date.now()) {
    this.#stmt('UPDATE ds_web_accounts SET last_sync_at = ? WHERE user_id = ? AND id = ?')
      .run(at, userId, accountId)
  }

  setDsWebAccountToken(userId, accountId, tokenEnc, account = '') {
    // 重新登录视为解除限额
    this.#stmt(
      `UPDATE ds_web_accounts
       SET token_enc = ?, account = ?, limited_until = 0, limited_reason = '', updated_at = ?
       WHERE user_id = ? AND id = ?`
    ).run(tokenEnc, String(account).slice(0, 120), now(), userId, accountId)
  }

  getDsWebSchedule(accountId) {
    return this.#stmt(
      `SELECT id, auto_enabled, auto_interval_sec, auto_mode, auto_last_run, last_sync_at
       FROM ds_web_accounts WHERE id = ?`
    ).get(accountId) ?? null
  }

  saveDsWebSchedule(accountId, { enabled, intervalSec, mode }) {
    return this.#stmt(
      `UPDATE ds_web_accounts
       SET auto_enabled = ?, auto_interval_sec = ?, auto_mode = ?, updated_at = ?
       WHERE id = ?`
    ).run(enabled ? 1 : 0, intervalSec, mode, now(), accountId).changes
  }

  /** 定时任务扫描：所有启用了自动拉取的账号（含加密令牌，调用方自行解密） */
  listAutoDsWeb() {
    return this.#stmt(
      `SELECT id, user_id, token_enc, auto_enabled, auto_interval_sec, auto_mode, auto_last_run
       FROM ds_web_accounts WHERE auto_enabled = 1 AND enabled = 1 AND auto_interval_sec > 0`
    ).all()
  }

  touchDsWebAutoRun(accountId, at = Date.now()) {
    this.#stmt('UPDATE ds_web_accounts SET auto_last_run = ? WHERE id = ?').run(at, accountId)
  }

  /** 令牌失效时停掉自动拉取，避免每几分钟失败一次刷日志 */
  disableDsWebAuto(accountId) {
    return this.#stmt('UPDATE ds_web_accounts SET auto_enabled = 0, updated_at = ? WHERE id = ?')
      .run(now(), accountId).changes
  }

  /** DS 网页账号候选：按上游优先级排序，供聊天故障转移使用 */
  listDsWebCandidates(userId) {
    return this.#stmt(
      `SELECT u.id AS upstream_id, u.name, u.priority, u.enabled, u.created_at,
              a.id AS account_id, a.token_enc, a.is_default,
              a.limited_until, a.limited_reason
       FROM upstreams u
       JOIN ds_web_accounts a ON u.id = 'dsweb_' || a.id
       WHERE a.user_id = ? AND u.enabled = 1
       ORDER BY u.priority ASC, u.created_at ASC`
    ).all(userId)
  }

  markDsWebLimited(accountId, until, reason = '') {
    return this.#stmt(
      'UPDATE ds_web_accounts SET limited_until = ?, limited_reason = ?, updated_at = ? WHERE id = ?'
    ).run(Math.max(0, Number(until) || 0), String(reason).slice(0, 200), now(), accountId).changes
  }

  clearDsWebLimited(accountId) {
    return this.#stmt(
      "UPDATE ds_web_accounts SET limited_until = 0, limited_reason = '', updated_at = ? WHERE id = ?"
    ).run(now(), accountId).changes
  }

  getDsWebPrefs(userId) {
    return this.#stmt('SELECT * FROM ds_web_prefs WHERE user_id = ?').get(userId) ?? null
  }

  saveDsWebPrefs(userId, { enabled, intervalSec }) {
    this.#stmt(
      `INSERT INTO ds_web_prefs (user_id, async_enabled, async_interval_sec, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         async_enabled = excluded.async_enabled,
         async_interval_sec = excluded.async_interval_sec,
         updated_at = excluded.updated_at`
    ).run(userId, enabled ? 1 : 0, intervalSec, now())
  }

  listDsh(userId) {    return this.#stmt(
      `SELECT id, name, device_id, profile, status, is_default, disabled, created_at, updated_at, last_used
       FROM dsh_accounts WHERE user_id = ? ORDER BY is_default DESC, created_at`
    ).all(userId)
  }

  getDsh(userId, id) {
    return (
      this.#stmt('SELECT * FROM dsh_accounts WHERE user_id = ? AND id = ?').get(userId, id) ?? null
    )
  }

  defaultDsh(userId) {
    const rows = this.#stmt(
      `SELECT * FROM dsh_accounts
       WHERE user_id = ? AND status = ? AND disabled = 0
       ORDER BY is_default DESC, priority ASC, created_at`
    ).all(userId, 'ok')
    if (!rows.length) return null
    for (const row of rows) {
      const min = Number(row.min_balance ?? 0)
      if (min <= 0) return row
      let profile = {}
      try {
        profile = JSON.parse(row.profile || '{}')
      } catch {
        profile = {}
      }
      const wallets = Array.isArray(profile.balance) ? profile.balance : []
      const picked = wallets.find((item) => String(item?.currency || '').toUpperCase() === 'CNY') || wallets[0] || null
      const known = Number(picked?.balance)
      if (!Number.isFinite(known)) return row
      if (known >= min) return row
    }
    // 全部低于阈值时退回第一个可用账号，避免彻底不可用
    return rows[0]
  }

  countDsh(userId) {
    return this.#stmt('SELECT COUNT(*) AS n FROM dsh_accounts WHERE user_id = ?').get(userId).n
  }

  createDsh(userId, { name, token = '', profile = {}, deviceId = '', isDefault = false }) {
    const id = newId('dsh')
    const at = now()
    this.#write(() => {
      if (isDefault) this.#stmt('UPDATE dsh_accounts SET is_default = 0 WHERE user_id = ?').run(userId)
      this.#stmt(
        `INSERT INTO dsh_accounts (id, user_id, name, token_enc, device_id, profile, status, is_default, created_at, updated_at, last_used)
         VALUES (?, ?, ?, ?, ?, ?, 'ok', ?, ?, ?, 0)`
      ).run(
        id,
        userId,
        name,
        token ? SecretBox.seal(token, `dsh:${id}`) : '',
        deviceId,
        JSON.stringify(profile ?? {}),
        isDefault ? 1 : 0,
        at,
        at
      )
    })
    return id
  }

  updateDsh(userId, id, patch) {
    const row = this.getDsh(userId, id)
    if (!row) return false
    this.#write(() => {
      if (patch.name !== undefined) this.#stmt('UPDATE dsh_accounts SET name = ? WHERE id = ?').run(patch.name, id)
      if (patch.profile !== undefined) {
        this.#stmt('UPDATE dsh_accounts SET profile = ? WHERE id = ?').run(JSON.stringify(patch.profile), id)
      }
      if (patch.status !== undefined) {
        this.#stmt('UPDATE dsh_accounts SET status = ? WHERE id = ?').run(patch.status, id)
      }
      if (patch.disabled !== undefined) {
        this.#stmt('UPDATE dsh_accounts SET disabled = ? WHERE id = ?').run(patch.disabled ? 1 : 0, id)
      }
      if (patch.token !== undefined) {
        this.#stmt('UPDATE dsh_accounts SET token_enc = ? WHERE id = ?').run(
          patch.token ? SecretBox.seal(patch.token, `dsh:${id}`) : '',
          id
        )
      }
      if (patch.isDefault) {
        this.#stmt('UPDATE dsh_accounts SET is_default = 0 WHERE user_id = ?').run(userId)
        this.#stmt('UPDATE dsh_accounts SET is_default = 1 WHERE id = ?').run(id)
      }
      this.#stmt('UPDATE dsh_accounts SET updated_at = ? WHERE id = ?').run(now(), id)
    })
    return true
  }

  deleteDsh(userId, id) {
    return this.#stmt('DELETE FROM dsh_accounts WHERE user_id = ? AND id = ?').run(userId, id).changes > 0
  }

  touchDsh(userId, id) {
    this.#stmt('UPDATE dsh_accounts SET last_used = ? WHERE user_id = ? AND id = ?').run(now(), userId, id)
  }

  decryptDshToken(row) {
    return row?.token_enc ? SecretBox.open(row.token_enc, `dsh:${row.id}`) : ''
  }

  /* ------------------------------------------------------------ 会话同步 */

  #encode(payload) {
    if (payload === null || payload === undefined) {
      return { blob: null, size: 0, encoding: '' }
    }
    const json = Buffer.from(JSON.stringify(payload))
    if (config.sync.compressAbove > 0 && json.length >= config.sync.compressAbove) {
      const packed = gzipSync(json, { level: 6 })
      return { blob: packed, size: json.length, encoding: 'gzip' }
    }
    return { blob: json, size: json.length, encoding: '' }
  }

  #decode(row) {
    if (!row || row.payload === null || row.payload === undefined) return null
    try {
      const raw = Buffer.isBuffer(row.payload) ? row.payload : Buffer.from(row.payload)
      const json = row.encoding === 'gzip' ? gunzipSync(raw) : raw
      return JSON.parse(json.toString('utf8'))
    } catch {
      return null
    }
  }

  getSession(userId, id) {
    return this.#stmt('SELECT * FROM sessions WHERE user_id = ? AND id = ?').get(userId, id) ?? null
  }

  sessionPayload(row) {
    return {
      id: row.id,
      rev: row.rev,
      updatedAt: row.updated_at,
      deleted: Boolean(row.deleted),
      deletedAt: row.deleted_at ? Number(row.deleted_at) : 0,
      title: row.title || '',
      payload: row.deleted ? null : this.#decode(row),
    }
  }

  /**
   * 会话列表：默认只列未删除的；回收站传 trash=true。
   * sources 传数组时按来源过滤（WebUI 的「本地 / API」= ['local','relay']，DS 账号不混入）。
   */
  listSessions(userId, { limit = 200, offset = 0, trash = false, sources = null } = {}) {
    const picked = Array.isArray(sources) ? sources.filter(Boolean) : []
    const srcSql = picked.length ? ` AND source IN (${picked.map(() => '?').join(',')})` : ''
    return this.#stmt(
      `SELECT id, rev, updated_at, deleted, deleted_at, title, size, pinned, source, origin
       FROM sessions
       WHERE user_id = ? AND deleted = ? AND deleted_at ${trash ? '>' : '='} 0${srcSql}
       ORDER BY updated_at DESC LIMIT ? OFFSET ?`
    ).all(userId, trash ? 1 : 0, ...picked, Math.min(50000, Math.max(1, limit)), Math.max(0, offset))
  }

  countSessions(userId, { trash = false, sources = null } = {}) {
    const picked = Array.isArray(sources) ? sources.filter(Boolean) : []
    const srcSql = picked.length ? ` AND source IN (${picked.map(() => '?').join(',')})` : ''
    return this.#stmt(
      `SELECT COUNT(*) AS n FROM sessions
       WHERE user_id = ? AND deleted = ? AND deleted_at ${trash ? '>' : '='} 0${srcSql}`
    ).get(userId, trash ? 1 : 0, ...picked).n
  }

  /* ---------------- 客户端 v3：分源会话 / 任务 / 缓存 ---------------- */

  /**
   * 按数据源列会话（local / relay / ds:<accountId>）。
   * 「本地」这一类包含 local 与 relay 两种落库来源 —— API 对话也存本地库，
   * 对使用者而言它们属于同一类记录；DS 账号各自独立，绝不混入。
   */
  listSessionsBySource(userId, { source = 'local', q = '', limit = 60, offset = 0 } = {}) {
    const picked = source === 'local' ? ['local', 'relay'] : [source]
    const where = ['user_id = ?', 'deleted = 0', 'deleted_at = 0', `source IN (${picked.map(() => '?').join(',')})`]
    const args = [userId, ...picked]
    const text = String(q || '').trim()
    if (text) {
      where.push("title LIKE ? ESCAPE '\\'")
      args.push('%' + text.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%')
    }
    const clause = where.join(' AND ')
    const total = this.#stmt(`SELECT COUNT(*) AS n FROM sessions WHERE ${clause}`).get(...args).n
    const rows = this.#stmt(
      `SELECT id, rev, updated_at, title, size, pinned, source, origin, link_source, link_remote_id
       FROM sessions WHERE ${clause}
       ORDER BY pinned DESC, updated_at DESC LIMIT ? OFFSET ?`
    ).all(...args, Math.min(50000, Math.max(1, limit)), Math.max(0, offset))
    return { total, rows }
  }

  countSessionsBySource(userId, source) {
    const picked = source === 'local' ? ['local', 'relay'] : [source]
    return this.#stmt(
      `SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND deleted = 0 AND deleted_at = 0 AND source IN (${picked.map(() => '?').join(',')})`
    ).get(userId, ...picked).n
  }

  /** 改会话归属源（迁移/导入/拉取用） */
  setSessionSource(userId, id, source, { origin = '', linkSource = '', linkRemoteId = '' } = {}) {
    return this.#stmt(
      `UPDATE sessions SET
         source = ?,
         origin = CASE WHEN ? = '' THEN origin ELSE ? END,
         link_source = CASE WHEN ? = '' THEN link_source ELSE ? END,
         link_remote_id = CASE WHEN ? = '' THEN link_remote_id ELSE ? END
       WHERE user_id = ? AND id = ?`
    ).run(source, origin, origin, linkSource, linkSource, linkRemoteId, linkRemoteId, userId, id).changes
  }

  /** 按客户端来源 id 找已经推送过的会话，保证重试不会重复创建 */
  findSessionByLink(userId, linkSource, linkRemoteId) {
    if (!linkSource || !linkRemoteId) return null
    return this.#stmt(
      `SELECT id, rev, updated_at, title, size, pinned, source, origin, link_source, link_remote_id
       FROM sessions
       WHERE user_id = ? AND link_source = ? AND link_remote_id = ? AND deleted = 0
       ORDER BY updated_at DESC LIMIT 1`
    ).get(userId, String(linkSource), String(linkRemoteId)) ?? null
  }

  /** DS 网页账号行（含 enabled） */
  listDsWebAccountRows(userId) {
    return this.#stmt('SELECT * FROM ds_web_accounts WHERE user_id = ? ORDER BY is_default DESC, created_at ASC').all(userId)
  }

  setDsWebAccountEnabled(userId, id, enabled) {
    return this.#stmt('UPDATE ds_web_accounts SET enabled = ?, updated_at = ? WHERE user_id = ? AND id = ?')
      .run(enabled ? 1 : 0, now(), userId, id).changes
  }

  /* ---------------- 客户端 v3：通用任务 ---------------- */

  saveClientJob(job) {
    this.#stmt(
      `INSERT INTO client_jobs (id, user_id, kind, status, payload, plan, progress, prompts, result, events, created_at, updated_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status, plan = excluded.plan, progress = excluded.progress,
         prompts = excluded.prompts, result = excluded.result, events = excluded.events,
         updated_at = excluded.updated_at, finished_at = excluded.finished_at`
    ).run(
      String(job.id), String(job.user_id), String(job.kind), String(job.status),
      String(job.payload ?? '{}'), String(job.plan ?? ''), String(job.progress ?? '{}'),
      String(job.prompts ?? '[]'), String(job.result ?? ''), String(job.events ?? '[]'),
      Number(job.created_at) || now(), now(), Number(job.finished_at) || 0
    )
  }

  getClientJob(id) {
    return this.#stmt('SELECT * FROM client_jobs WHERE id = ?').get(String(id)) ?? null
  }

  listClientJobs(userId, limit = 20) {
    return this.#stmt('SELECT * FROM client_jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, Math.min(200, Math.max(1, limit)))
  }

  getClientCache(key) {
    return this.#stmt('SELECT * FROM client_cache WHERE key = ?').get(String(key)) ?? null
  }

  setClientCache(key, value, at = now()) {
    this.#stmt(
      'INSERT INTO client_cache (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    ).run(String(key), String(value), Number(at) || now())
  }

  /**
   * 带正文的会话列表（附件补齐/统计用）。
   * listSessions 只查索引列，拿不到 payload；这里按需取全列，调用方自己解码。
   */
  listSessionRowsWithPayload(userId, { limit = 50000 } = {}) {
    return this.#stmt(
      `SELECT * FROM sessions WHERE user_id = ? AND deleted = 0
       ORDER BY updated_at DESC LIMIT ?`
    ).all(userId, Math.min(50000, Math.max(1, limit)))
  }

  /**
   * 服务器侧软删除：保留 payload，只打标记，进入回收站。
   * 同时写一条 changes，让其他设备下次同步时也删掉这条（LWW 以服务端为准）。
   */
  softDeleteSession(userId, id, retentionDays) {
    return this.#write(() => {
      const current = this.getSession(userId, id)
      if (!current) return { ok: false, reason: 'not_found' }
      if (current.deleted) return { ok: false, reason: 'already_deleted' }
      const rev = current.rev + 1
      const at = now()
      this.#stmt('UPDATE sessions SET rev = ?, deleted = 1, deleted_at = ? WHERE user_id = ? AND id = ?').run(
        rev,
        at,
        userId,
        id
      )
      this.#stmt(
        'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 1, ?)'
      ).run(userId, id, rev, at, at)
      void retentionDays
      return { ok: true, rev, deletedAt: at }
    })
  }

  /** 回收站恢复：清标记、payload 原样保留，rev 递增并广播 */
  /** 只改标题（DS 会话可能还没缓存正文，不能走 renameSession） */
  setSessionTitleRaw(userId, id, title) {
    const row = this.getSession(userId, id)
    if (!row) return false
    const nextTitle = String(title ?? '').trim().slice(0, 255)
    if (!nextTitle) return false
    const nextRev = (row.rev || 0) + 1
    const at = now()
    this.#stmt('UPDATE sessions SET title = ?, rev = ?, updated_at = ? WHERE user_id = ? AND id = ?')
      .run(nextTitle, nextRev, at, userId, id)
    this.#stmt('INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(userId, id, nextRev, at, at)
    this.#emitChange({ userId, sessionId: id, rev: nextRev, updatedAt: at, deleted: false, origin: '' })
    return true
  }

  setSessionPinned(userId, id, pinned) {
    const row = this.getSession(userId, id)
    if (!row) return false
    const nextRev = (row.rev || 0) + 1
    const at = now()
    this.#stmt('UPDATE sessions SET pinned = ?, rev = ?, updated_at = ? WHERE user_id = ? AND id = ?')
      .run(pinned ? 1 : 0, nextRev, at, userId, id)
    this.#stmt('INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(userId, id, nextRev, at, at)
    this.#emitChange({ userId, sessionId: id, rev: nextRev, updatedAt: at, deleted: false, origin: '' })
    return true
  }

  markSessionDeleted(userId, id) {
    const row = this.getSession(userId, id)
    if (!row) return false
    const nextRev = (row.rev || 0) + 1
    const at = now()
    this.#write(() => {
      this.#stmt('UPDATE sessions SET deleted = 1, deleted_at = ?, rev = ?, updated_at = ? WHERE user_id = ? AND id = ?')
        .run(at, nextRev, at, userId, id)
      this.#stmt('INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 1, ?)')
        .run(userId, id, nextRev, at, at)
      // 附件随会话进回收站：只标记没有其它存活会话引用的附件
      this.#trashSessionFiles(userId, id)
    })
    this.#emitChange({ userId, sessionId: id, rev: nextRev, updatedAt: at, deleted: true, origin: '' })
    return true
  }

  restoreSession(userId, id) {
    return this.#write(() => {
      const current = this.getSession(userId, id)
      if (!current) return { ok: false, reason: 'not_found' }
      if (!current.deleted) return { ok: false, reason: 'not_deleted' }
      const rev = current.rev + 1
      const at = now()
      this.#stmt('UPDATE sessions SET rev = ?, deleted = 0, deleted_at = 0, updated_at = ? WHERE user_id = ? AND id = ?').run(
        rev,
        at,
        userId,
        id
      )
      this.#stmt(
        'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 0, ?)'
      ).run(userId, id, rev, at, at)
      // 恢复会话时把一起进回收站的附件也恢复
      this.#restoreSessionFiles(userId, id)
      return { ok: true, rev }
    })
  }

  /**
   * 彻底删除：物理移除会话，但保留删除墓碑。
   * 直接 purge 一条未软删会话时必须先补 tombstone；否则离线设备重连会把旧会话重新推回来。
   */
  purgeSession(userId, id) {
    return this.#write(() => {
      const current = this.getSession(userId, id)
      if (!current) return false
      const at = now()
      if (!current.deleted) {
        const rev = Number(current.rev || 0) + 1
        this.#stmt(
          'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 1, ?)'
        ).run(userId, id, rev, current.updated_at, at)
      }
      // 只清非墓碑流水；deleted=1 的墓碑留给还没同步到删除信号的设备。
      this.#stmt('DELETE FROM changes WHERE user_id = ? AND session_id = ? AND deleted = 0').run(userId, id)
      const removed = this.#stmt('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(userId, id).changes > 0
      // 彻底删除会话时同步清掉附件索引；已进回收站的附件在这里一并清理
      this.#purgeSessionFiles(userId, id)
      return removed
    })
  }

  /**
   * 触发全量同步：把每条存活会话 bump 一个 rev 并写 changes。
   * 只改 rev，不改 payload / updated_at；客户端按 rev 发现比自己新后拉取，拿到的仍是同一份内容。
   * 之前插同 rev 的 changes 会被按 rev 去重的客户端直接忽略，等于没有触发。
   */


  /** 清空回收站 */
  /** 清空该用户全部会话（含回收站）与同步流水；返回删除计数 */
  /**
   * 清空该用户全部会话（含回收站）与同步流水。
   *
   * 墓碑规则（关键，踩过坑）：
   *  - 只为**不在新数据里**的 id 写 `changes.deleted=1`。如果同一个 id 既发墓碑又发新增，
   *    客户端会先把它记进 removed、同一批里又因为「本地还在」而不拉新内容，
   *    最后 apply 时把本地删掉——会话直接消失。
   *  - 墓碑 seq 一定大于客户端游标（AUTOINCREMENT 不回退），下次同步能收到删除信号。
   *  - 返回 previous（id → 旧 updatedAt），供导入时把同 id 的时间抬到比本地新 1ms，
   *    否则客户端 LWW 判定「本地更新」而拒绝采纳导入内容。
   */
  /**
   * 清空该用户全部会话（含回收站）与非墓碑同步流水。
   *
   * 墓碑必须保留：无论是否 purgeAll，都先给需要删除的 id 写 changes.deleted=1，
   * 再删除 sessions。否则离线设备重连后收不到删除信号，可能把旧会话重新推回服务端。
   */
  clearUserSessions(userId, options = {}) {
    const keep = options.keepIds instanceof Set ? options.keepIds : null
    return this.#write(() => {
      const rows = this.#stmt('SELECT id, rev, updated_at FROM sessions WHERE user_id = ?').all(userId)
      const files = this.#stmt('SELECT COUNT(*) n FROM app_files WHERE user_id = ?').get(userId).n
      const changesBefore = this.#stmt('SELECT COUNT(*) n FROM changes WHERE user_id = ?').get(userId).n
      const at = now()
      const previous = new Map()
      let tombstones = 0
      const tomb = this.#stmt(
        'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 1, ?)'
      )
      for (const row of rows) {
        previous.set(row.id, Number(row.updated_at) || 0)
        if (keep && keep.has(row.id)) continue
        tomb.run(userId, row.id, Number(row.rev) + 1, row.updated_at, at)
        tombstones += 1
      }
      // 只删非墓碑旧流水；deleted=1 的墓碑要留给还没同步到删除信号的设备。
      this.#stmt('DELETE FROM changes WHERE user_id = ? AND deleted = 0').run(userId)
      this.#stmt('DELETE FROM app_file_refs WHERE user_id = ?').run(userId)
      this.#stmt('DELETE FROM app_files WHERE user_id = ?').run(userId)
      this.#stmt('DELETE FROM sessions WHERE user_id = ?').run(userId)
      return { sessions: rows.length, files, changes: changesBefore, tombstones, previous }
    })
  }

  /**
   * 只清空文件索引（app_file_refs/app_files），不碰 sessions/changes。
   * 导入替换需要丢掉旧附件索引，但不能物理删会话或清墓碑——否则离线客户端会把旧会话重新推回来。
   */
  clearUserFiles(userId) {
    return this.#write(() => {
      const files = this.#stmt('SELECT COUNT(*) n FROM app_files WHERE user_id = ?').get(userId).n
      this.#stmt('DELETE FROM app_file_refs WHERE user_id = ?').run(userId)
      this.#stmt('DELETE FROM app_files WHERE user_id = ?').run(userId)
      return { files }
    })
  }

  /**
   * 会话重命名 / 置顶。
   * 元数据也是多端状态的一部分：必须 bump rev 并写 changes，否则其他设备永远收不到这次修改。
   * 不改 updated_at，避免“改个标题”把会话顶到列表最前；置顶本身由 pinned 字段决定顺序。
   */
  patchSessionMeta(userId, id, patch, origin = '') {
    const current = this.getSession(userId, id)
    if (!current) return 0
    const sets = []
    const args = []
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'title')) {
      sets.push('title = ?')
      args.push(String(patch.title ?? '').slice(0, 255))
    }
    if (patch && Object.prototype.hasOwnProperty.call(patch, 'pinned')) {
      sets.push('pinned = ?')
      args.push(patch.pinned ? 1 : 0)
    }
    if (!sets.length) return 0
    const nextRev = Number(current.rev || 0) + 1
    const updatedAt = Number(current.updated_at) || now()
    return this.#write(() => {
      const changed = this.#stmt(
        `UPDATE sessions SET ${sets.join(', ')}, rev = ? WHERE user_id = ? AND id = ?`
      ).run(...args, nextRev, userId, id).changes
      if (changed) {
        this.#stmt(
          'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(userId, id, nextRev, updatedAt, current.deleted ? 1 : 0, now())
        this.#emitChange({
          userId,
          sessionId: id,
          rev: nextRev,
          updatedAt,
          deleted: Boolean(current.deleted),
          origin,
        })
      }
      return changed
    })
  }

  /** 仍被 app_files 引用的 sha256 集合；用于安全清理孤儿 blob */
  allReferencedShas() {
    return new Set(this.#stmt('SELECT DISTINCT sha256 FROM app_files').all().map((r) => r.sha256))
  }

  /** 搜索用：按更新时间倒序取会话（含 payload，由调用方解压匹配） */
  /**
   * 搜索候选：只取未删除的会话，按更新时间倒序。
   * 上限由调用方决定（搜索接口按 config.search.maxScan 传），这里只做硬保护。
   */
  sessionsForSearch(userId, max = 800) {
    const limit = Math.min(50000, Math.max(1, Number(max) || 800))
    return this.#stmt(
      `SELECT id, title, rev, updated_at, payload, encoding, size
       FROM sessions WHERE user_id = ? AND deleted = 0
       ORDER BY updated_at DESC LIMIT ?`
    ).all(userId, limit)
  }

  /** 索引同步：只给摘要，不含 payload；一次返回全部，不分页 */
  listSessionIndex(userId) {
    // 置顶优先，其次按内容更新时间倒序；两条都走索引，1471 条也在毫秒级
    return this.#stmt(
      `SELECT id, title, rev, updated_at, deleted, size, pinned
       FROM sessions WHERE user_id = ?
       ORDER BY pinned DESC, updated_at DESC`
    ).all(userId)
  }

  purgeTrash(userId, { sources = null } = {}) {
    return this.#write(() => {
      const picked = Array.isArray(sources) ? sources.filter(Boolean) : []
      const srcSql = picked.length ? ` AND source IN (${picked.map(() => '?').join(',')})` : ''
      const rows = this.#stmt(
        `SELECT id FROM sessions WHERE user_id = ? AND deleted = 1 AND deleted_at > 0${srcSql}`
      ).all(userId, ...picked)
      for (const row of rows) {
        this.#stmt('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(userId, row.id)
        this.#purgeSessionFiles(userId, row.id)
        // 不删 changes：客户端靠已有的 deleted=1 墓碑同步本地删除
      }
      return rows.length
    })
  }

  /** 清理超过保留期的回收站内容；由维护任务调用 */
  pruneTrash(beforeMs) {
    const rows = this.#stmt(
      'SELECT user_id, id FROM sessions WHERE deleted = 1 AND deleted_at > 0 AND deleted_at < ?'
    ).all(Number(beforeMs) || 0)
    if (!rows.length) return 0
    this.#write(() => {
      for (const row of rows) {
        this.#stmt('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(row.user_id, row.id)
        this.#purgeSessionFiles(row.user_id, row.id)
        // 保留 deleted=1 墓碑；否则超过保留期后，很旧的离线设备可能把会话重新推回服务端。
        this.#stmt('DELETE FROM changes WHERE user_id = ? AND session_id = ? AND deleted = 0').run(row.user_id, row.id)
      }
    })
    return rows.length
  }

  changesSince(userId, since = 0, limit = config.limits.changesPage) {
    const rows = this.#stmt(
      `SELECT seq, session_id, rev, updated_at, deleted FROM changes
       WHERE user_id = ? AND seq > ? ORDER BY seq LIMIT ?`
    ).all(userId, Math.max(0, Number(since) || 0), Math.min(2000, Math.max(1, limit)))
    return rows
  }

  cursorOf(userId) {
    return this.#stmt('SELECT COALESCE(MAX(seq), 0) AS seq FROM changes WHERE user_id = ?').get(userId).seq
  }

  /**
   * 单条 upsert；调用方保证事务边界。
   *
   * 语义（本次改动的重点）：
   *  - 同一个 rev 才允许写入；rev 落后说明别的设备已经改过，返回 conflict 让客户端先合并；
   *  - 删除不丢数据：payload 原样保留并打 deleted_at，进入回收站，可在保留期内恢复；
   *  - 以最新为准：拒绝「更旧的 updatedAt 覆盖更新的服务端内容」，返回 current 供客户端采纳。
   */
  #upsert(userId, id, { baseRev, updatedAt, deleted, payload, force = false }) {
    const current = this.getSession(userId, id)
    const currentRev = current ? current.rev : 0
    const at = clampTime(updatedAt)
    // 服务端更新时间更晚，且客户端没有基于最新 rev：交还给客户端，避免旧数据覆盖新数据
    // force 仅用于服务端自维护（修复消息 id / 还原被误改的 updated_at），不经过客户端入口
    if (!force && current && Number(baseRev) !== currentRev) {
      return { conflict: true, current }
    }
    if (!force && current && at < Number(current.updated_at) && !deleted) {
      return { conflict: true, current }
    }
    const rev = currentRev + 1
    if (deleted) {
      // 软删除：保留原有 payload，只标记；供回收站恢复
      this.#stmt(
        `INSERT INTO sessions (user_id, id, rev, updated_at, deleted, deleted_at, payload, size, encoding)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           rev = excluded.rev, updated_at = excluded.updated_at,
           deleted = 1, deleted_at = excluded.deleted_at`
      ).run(userId, id, rev, at, now(), null, current?.size ?? 0, current?.encoding ?? '')
      this.#stmt(
        'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 1, ?)'
      ).run(userId, id, rev, at, now())
      // 客户端推来的删除同样让附件进回收站
      this.#trashSessionFiles(userId, id)
      return { conflict: false, rev, updatedAt: at, deleted: true }
    }
    const encoded = this.#encode(payload)
    const title = typeof payload?.title === 'string' ? payload.title.slice(0, 255) : ''
    this.#stmt(
      `INSERT INTO sessions (user_id, id, rev, updated_at, deleted, deleted_at, title, payload, size, encoding)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)
       ON CONFLICT(user_id, id) DO UPDATE SET
         rev = excluded.rev, updated_at = excluded.updated_at,
         deleted = 0, deleted_at = 0, title = excluded.title,
         payload = excluded.payload, size = excluded.size, encoding = excluded.encoding`
    ).run(userId, id, rev, at, title, encoded.blob, encoded.size, encoded.encoding)
    this.#stmt(
      'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 0, ?)'
    ).run(userId, id, rev, at, now())
    // 维护「附件 → 会话」索引，附件页按会话标题搜索/回跳要用
    this.#replaceFileRefs(userId, id, collectFileIds(payload))
    // 会话重新存活时，把随它进回收站的附件恢复出来
    this.#restoreSessionFiles(userId, id)
    return { conflict: false, rev, updatedAt: at }
  }

  /**
   * 单会话写入。
   * origin = 发起写入的 token id；SSE 端据此跳过发送方自己，只通知其他设备。
   */
  upsertSession(userId, id, item, origin = '') {
    return this.#write(() => {
      const result = this.#upsert(userId, id, item)
      // 冲突时没有真正写入，不推送
      if (!result?.conflict) {
        this.#emitChange({
          userId,
          sessionId: id,
          rev: result.rev,
          updatedAt: result.updatedAt,
          deleted: Boolean(result.deleted),
          origin,
        })
      }
      return result
    })
  }

  /**
   * 服务端抄写写入：不校验 baseRev（服务端是权威来源），
   * 直接以当前 rev+1 覆盖，并广播变更让各设备下次同步时拉取。
   */
  /**
   * 服务端直接落库（对话抄写、归档导入）。
   * origin = 发起这次写入的 token id，用于让 SSE 跳过「发送方自己」。
   */
  upsertSessionFromServer(userId, id, payload, origin = '') {
    // 空 id 会写出一条在列表里看得到、却没法打开/删除的幽灵会话（路由匹配不到空 id）
    if (typeof id !== 'string' || !id.trim()) return { rev: 0, updatedAt: 0, skipped: true }
    return this.#write(() => {
      const current = this.getSession(userId, id)
      const rev = (current?.rev ?? 0) + 1
      const wroteAt = now()
      // 对外暴露的 updatedAt 用**内容时间**（payload.updatedAt），不是落库时间。
      // 否则导入的历史会话全变成「今天」，客户端侧边栏分组也跟着错。
      const contentAt = Number(payload?.updatedAt)
      const updatedAt = Number.isFinite(contentAt) && contentAt > 0 ? contentAt : wroteAt
      const encoded = this.#encode(payload)
      const title = typeof payload?.title === 'string' ? payload.title.slice(0, 255) : ''
      this.#stmt(
        `INSERT INTO sessions (user_id, id, rev, updated_at, deleted, deleted_at, title, payload, size, encoding)
         VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)
         ON CONFLICT(user_id, id) DO UPDATE SET
           rev = excluded.rev, updated_at = excluded.updated_at,
           deleted = 0, deleted_at = 0, title = excluded.title,
           payload = excluded.payload, size = excluded.size, encoding = excluded.encoding`
      ).run(userId, id, rev, updatedAt, title, encoded.blob, encoded.size, encoded.encoding)
      // changes.at 保留写入时间，清理逻辑按它算；updated_at 才是内容时间
      this.#stmt(
        'INSERT INTO changes (user_id, session_id, rev, updated_at, deleted, at) VALUES (?, ?, ?, ?, 0, ?)'
      ).run(userId, id, rev, updatedAt, wroteAt)
      // 维护「附件 → 会话」索引（拉取/导入的附件会在附件页展示）
      this.#replaceFileRefs(userId, id, collectFileIds(payload))
      this.#restoreSessionFiles(userId, id)
      // 事务已提交（#write 包裹），可以安全推送：其他设备据此增量拉取
      this.#emitChange({ userId, sessionId: id, rev, updatedAt, deleted: false, origin })
      return { rev, updatedAt }
    })
  }

  /** 批量推送：整批一个事务，比逐条 BEGIN/COMMIT 快一个数量级；origin 同 upsertSession */
  batchUpsert(userId, items, origin = '') {
    return this.#write(() => {
      const results = []
      for (const item of items.slice(0, config.limits.batch)) {
        if (!item || typeof item.id !== 'string' || !item.id) {
          results.push({ id: null, ok: false, error: 'invalid item' })
          continue
        }
        const result = this.#upsert(userId, item.id, {
          baseRev: Number(item.baseRev ?? 0),
          updatedAt: item.updatedAt,
          deleted: Boolean(item.deleted),
          payload: item.deleted ? null : (item.payload ?? null),
        })
        results.push(
          result.conflict
            ? {
                id: item.id,
                ok: false,
                error: 'conflict',
                current: result.current ? this.sessionPayload(result.current) : null,
              }
            : { id: item.id, ok: true, rev: result.rev, updatedAt: result.updatedAt }
        )
        if (!result.conflict) {
          this.#emitChange({
            userId,
            sessionId: item.id,
            rev: result.rev,
            updatedAt: result.updatedAt,
            deleted: Boolean(item.deleted),
            origin,
          })
        }
      }
      return { cursor: this.cursorOf(userId), results }
    })
  }

  /**
   * 聊天数据占用统计（storage-accounting-v1）。
   * 注意 sessions.size 存的是**原始 JSON 字节**（#encode 里 size = json.length），
   * 即使 payload 被 gzip 压缩，size 仍是压缩前的长度——这是历史设计，此处如实返回。
   * 回收站单列，不并入有效数据。
   */
  chatStorageStats(userId = null) {
    const where = userId ? 'WHERE user_id = ? AND ' : 'WHERE '
    const args = userId ? [userId] : []
    const live = this.#stmt(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM sessions ${where}deleted = 0`
    ).get(...args)
    const trash = this.#stmt(
      `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM sessions ${where}deleted = 1`
    ).get(...args)
    const changes = userId
      ? this.#stmt('SELECT COUNT(*) AS n FROM changes WHERE user_id = ?').get(userId).n
      : this.#stmt('SELECT COUNT(*) AS n FROM changes').get().n
    const files = userId
      ? this.#stmt('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM app_files WHERE user_id = ? AND deleted = 0').get(userId)
      : this.#stmt('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM app_files WHERE deleted = 0').get()
    let databaseBytes = 0
    try { databaseBytes = statSync(config.dbFile).size } catch { /* ignore */ }
    return {
      sessions: live.n,
      payloadBytes: live.bytes,
      trashSessions: trash.n,
      trashBytes: trash.bytes,
      changes,
      databaseBytes,
      fileRecords: files.n,
      logicalBytes: files.bytes,
    }
  }

  /**
   * 附件原件占用统计（物理文件，权威值）。
   * blobs 内容寻址：文件名即 sha256，同一原件只存一份，所以按物理文件累加。
   * logicalBytes 单独保留 app_files.size 累加，仅作说明，不进合计。
   */
  blobStorageStats() {
    let files = 0
    let bytes = 0
    const walk = (dir) => {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        try {
          files += 1
          bytes += statSync(full).size
        } catch {
          /* ignore */
        }
      }
    }
    walk(path.join(config.files.dir, 'blobs'))
    return { physicalFiles: files, physicalBytes: bytes }
  }

  /** 导入临时包占用（正常应为 0，进程被强杀会残留） */
  tmpStorageStats() {
    let files = 0
    let bytes = 0
    try {
      for (const name of readdirSync(path.join(config.files.dir, 'tmp'))) {
        try {
          const st = statSync(path.join(config.files.dir, 'tmp', name))
          if (!st.isFile()) continue
          files += 1
          bytes += st.size
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    return { files, bytes }
  }

  /** 备份副本占用统计（不并入 totalLive） */
  backupStorageStats() {
    let dbFiles = 0
    let dbBytes = 0
    try {
      for (const name of readdirSync(config.backup.dir)) {
        // v2.17 起备份分自动（backup-*.db）与手动（manual-*.db）两类，都要计入
        if (!/^(backup|manual)-.*\.db$/.test(name)) continue
        try {
          dbFiles += 1
          dbBytes += statSync(path.join(config.backup.dir, name)).size
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    const blobs = this.blobBackupInfo()
    return { dbFiles, dbBytes, blobFiles: blobs.files, blobBytes: blobs.bytes }
  }

  stats(userId) {
    const live = this.#stmt(
      'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM sessions WHERE user_id = ? AND deleted = 0'
    ).get(userId)
    const deleted = this.#stmt(
      'SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND deleted = 1'
    ).get(userId).n
    return { sessions: live.n, bytes: live.bytes, deleted, cursor: this.cursorOf(userId) }
  }

  ackCursor(userId, deviceId, cursor) {
    this.#stmt(
      `INSERT INTO cursors (user_id, device_id, cursor, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`
    ).run(userId, String(deviceId).slice(0, 80), Math.max(0, Number(cursor) || 0), now())
  }

  minCursor(userId) {
    const row = this.#stmt('SELECT MIN(cursor) AS v FROM cursors WHERE user_id = ?').get(userId)
    return row?.v ?? null
  }

  /** 清理过期变更；按「每个用户自己的最小游标」判断，避免 A 的进度删掉 B 的数据 */
  pruneChanges(beforeMs) {
    const deleted = this.#stmt(
      `DELETE FROM changes
       WHERE at < ?
         AND EXISTS (SELECT 1 FROM cursors c WHERE c.user_id = changes.user_id)
         AND seq <= (
           SELECT MIN(cursor) FROM cursors c WHERE c.user_id = changes.user_id
         )`
    ).run(Number(beforeMs) || 0).changes
    return deleted
  }

  /* ------------------------------------------------------------ 调用流水 */

  recordCall(userId, { method, path, profile, status, ms, stream, dshId, bytes, service, model, tokensIn, tokensOut, units, unitKind }) {
    this.#stmt(
      `INSERT INTO calls
       (user_id, at, method, path, profile, status, ms, stream, dsh_id, bytes, service, model, tokens_in, tokens_out, units, unit_kind)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      userId,
      now(),
      String(method ?? 'GET').slice(0, 16),
      String(path ?? '').slice(0, 200),
      String(profile ?? '').slice(0, 80),
      Number(status) || 0,
      Math.max(0, Math.round(Number(ms) || 0)),
      stream ? 1 : 0,
      String(dshId ?? '').slice(0, 40),
      Math.max(0, Math.round(Number(bytes) || 0)),
      String(service ?? '').slice(0, 32),
      String(model ?? '').slice(0, 64),
      Math.max(0, Math.round(Number(tokensIn) || 0)),
      Math.max(0, Math.round(Number(tokensOut) || 0)),
      Math.max(0, Math.round(Number(units) || 0)),
      String(unitKind ?? '').slice(0, 16)
    )
  }

  recentCalls(userId, limit = 50) {
    return this.#stmt(
      `SELECT id, at, method, path, profile, status, ms, stream, dsh_id, bytes,
              service, model, tokens_in, tokens_out, units, unit_kind
       FROM calls WHERE user_id = ? ORDER BY id DESC LIMIT ?`
    ).all(userId, Math.min(5000, Math.max(1, Number(limit) || 50)))
  }

  /** 日志导出：不带截断上限，按时间正序 */
  exportCalls(userId, since = 0, until = 0) {
    return this.#stmt(
      `SELECT at, method, path, status, service, model, ms, stream,
              tokens_in, tokens_out, units, unit_kind, profile, dsh_id, bytes
       FROM calls WHERE user_id = ? AND at >= ? AND (? = 0 OR at <= ?)
       ORDER BY at ASC`
    ).all(userId, Number(since) || 0, Number(until) || 0, Number(until) || 0)
  }

  exportAudit(since = 0, until = 0) {
    return this.#stmt(
      `SELECT at, user_id, action, target, detail, ip
       FROM audit WHERE at >= ? AND (? = 0 OR at <= ?) ORDER BY at ASC`
    ).all(Number(since) || 0, Number(until) || 0, Number(until) || 0)
  }

  /**
   * 用量时序：按服务分桶聚合，供概览图表使用。
   * 只统计成功调用（2xx/3xx），避免把 401/502 的失败请求算成用量。
   */
  usageSeries(userId, { since, bucketMs, buckets }) {
    const from = Math.max(0, Math.floor(Number(since) || 0))
    const step = Math.max(60_000, Math.floor(Number(bucketMs) || 3_600_000))
    const count = Math.max(1, Math.min(720, Math.floor(Number(buckets) || 24)))
    const rows = this.#stmt(
      `SELECT service, model,
              CAST((at - ?) / ? AS INTEGER) AS bucket,
              COUNT(*) AS requests,
              SUM(tokens_in) AS tokens_in,
              SUM(tokens_out) AS tokens_out,
              SUM(units) AS units,
              MAX(unit_kind) AS unit_kind
       FROM calls
       WHERE user_id = ? AND at >= ? AND status >= 200 AND status < 400
       GROUP BY service, model, bucket
       ORDER BY bucket`
    ).all(from, step, userId, from)

    const services = new Map()
    for (const row of rows) {
      const service = row.service || 'other'
      if (row.bucket < 0 || row.bucket >= count) continue
      let item = services.get(service)
      if (!item) {
        item = {
          service,
          models: new Set(),
          unitKind: row.unit_kind || '',
          requests: new Array(count).fill(0),
          tokens: new Array(count).fill(0),
          units: new Array(count).fill(0),
        }
        services.set(service, item)
      }
      item.models.add(row.model || '')
      if (row.unit_kind) item.unitKind = row.unit_kind
      item.requests[row.bucket] += row.requests ?? 0
      item.tokens[row.bucket] += (row.tokens_in ?? 0) + (row.tokens_out ?? 0)
      item.units[row.bucket] += row.units ?? 0
    }

    return [...services.values()]
      .map((item) => ({
        service: item.service,
        models: [...item.models].filter(Boolean),
        unitKind: item.unitKind,
        requests: item.requests,
        tokens: item.tokens,
        units: item.units,
        totalRequests: item.requests.reduce((a, b) => a + b, 0),
        totalTokens: item.tokens.reduce((a, b) => a + b, 0),
        totalUnits: item.units.reduce((a, b) => a + b, 0),
      }))
      .sort((a, b) => b.totalRequests - a.totalRequests)
  }

  callStats(userId, days = 7) {
    const span = Math.min(365, Math.max(1, Number(days) || 7))
    const dayMs = 86400_000
    const base = new Date()
    base.setHours(0, 0, 0, 0)
    const since = base.getTime() - (span - 1) * dayMs

    const total = this.#stmt('SELECT COUNT(*) AS n FROM calls WHERE user_id = ?').get(userId).n
    const today = this.#stmt(
      `SELECT COUNT(*) AS n FROM calls
       WHERE user_id = ? AND date(at / 1000, 'unixepoch', 'localtime') = date('now', 'localtime')`
    ).get(userId).n
    const avgMs = Math.round(
      this.#stmt('SELECT COALESCE(AVG(ms), 0) AS v FROM calls WHERE user_id = ? AND at >= ?').get(userId, since).v
    )
    const byPath = this.#stmt(
      `SELECT path, COUNT(*) AS count FROM calls WHERE user_id = ? AND at >= ?
       GROUP BY path ORDER BY count DESC, path LIMIT 10`
    ).all(userId, since)
    const rows = this.#stmt(
      `SELECT date(at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS count
       FROM calls WHERE user_id = ? AND at >= ? GROUP BY day`
    ).all(userId, since)
    const counts = new Map(rows.map((row) => [row.day, row.count]))
    const daily = []
    for (let i = span - 1; i >= 0; i -= 1) {
      const d = new Date(base.getTime() - i * dayMs)
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      daily.push({ day, count: counts.get(day) ?? 0 })
    }
    return { total, today, avgMs, byPath, daily }
  }

  pruneCalls(beforeMs) {
    return this.#stmt('DELETE FROM calls WHERE at < ?').run(Number(beforeMs) || 0).changes
  }

  /* ------------------------------------------------------------ 审计与运维 */

  audit(userId, action, target = '', detail = '', ip = '') {
    try {
      this.#stmt(
        'INSERT INTO audit (at, user_id, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(now(), String(userId ?? ''), String(action), String(target).slice(0, 200), String(detail).slice(0, 500), String(ip))
    } catch {
      // 审计失败不能影响主流程
    }
  }

  listAudit(limit = 100) {
    return this.#stmt(
      'SELECT id, at, user_id, action, target, detail, ip FROM audit ORDER BY id DESC LIMIT ?'
    ).all(Math.min(500, Math.max(1, Number(limit) || 100)))
  }

  integrityCheck() {
    return this.#db.prepare('PRAGMA integrity_check').get()
  }

  optimize() {
    this.#db.exec('PRAGMA optimize;')
  }

  checkpoint() {
    return this.#db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
  }

  /* ------------------------------------------------------------ 备份管理 */

  backupDir() {
    return config.backup.dir
  }

  ensureBackupDir() {
    mkdirSync(config.backup.dir, { recursive: true })
  }

  #backupPath(name) {
    const fileName = String(name ?? '')
    if (!/^[A-Za-z0-9._-]{1,120}\.db$/.test(fileName)) {
      throw Object.assign(new Error('备份文件名不合法'), { status: 400 })
    }
    const resolved = path.resolve(config.backup.dir, fileName)
    if (!resolved.startsWith(path.resolve(config.backup.dir) + path.sep)) {
      throw Object.assign(new Error('备份路径越界'), { status: 400 })
    }
    return resolved
  }

  /** VACUUM INTO 生成一致性快照；不传名字就按时间自动命名 */
  backup(name) {
    this.ensureBackupDir()
    const fileName = name
      ? String(name)
      : `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`
    const resolved = this.#backupPath(fileName)
    this.#db.exec(`VACUUM INTO '${resolved.replace(/'/g, "''")}'`)
    const stat = statSync(resolved)
    const manual = fileName.startsWith('manual-')
    // 元数据顺手补一行，列表里才能显示备注名与来源
    this.#stmt(
      'INSERT OR REPLACE INTO backup_meta (name, label, manual, created_at) VALUES (?, ?, ?, ?)'
    ).run(fileName, '', manual ? 1 : 0, stat.mtimeMs)
    return { name: path.basename(resolved), path: resolved, size: stat.size, createdAt: stat.mtimeMs, manual }
  }

  /** 手动备份：不受自动保留份数限制，只有用户手动删除才会消失 */
  backupManual(label = '') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const item = this.backup(`manual-${stamp}.db`)
    const clean = String(label || '').trim().slice(0, 60)
    if (clean) this.renameBackup(item.name, clean)
    return { ...item, label: clean }
  }

  /** 备份显示名（只改元数据，不动文件名，避免下载/恢复路径失效） */
  renameBackup(name, label) {
    const item = this.backupFile(name)
    const clean = String(label || '').trim().slice(0, 60)
    this.#stmt(
      `INSERT INTO backup_meta (name, label, manual, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(name) DO UPDATE SET label = excluded.label`
    ).run(item.name, clean, item.name.startsWith('manual-') ? 1 : 0, item.createdAt)
    return { ...item, label: clean, manual: item.name.startsWith('manual-') }
  }

  /** 备份策略：自动备份开关 / 间隔小时 / 自动备份保留份数（手动备份不受限） */
  getBackupPolicy() {
    let data = {}
    try {
      data = JSON.parse(this.getSetting('backupPolicy') || '{}') || {}
    } catch {
      data = {}
    }
    const enabled = typeof data.enabled === 'boolean' ? data.enabled : config.backup.intervalHours > 0
    const hours = Number(data.intervalHours)
    const keep = Number(data.keep)
    return {
      enabled,
      intervalHours: Number.isFinite(hours) ? Math.min(720, Math.max(1, Math.trunc(hours))) : Math.max(1, config.backup.intervalHours),
      keep: Number.isFinite(keep) ? Math.min(365, Math.max(1, Math.trunc(keep))) : Math.max(1, config.backup.keep),
    }
  }

  setBackupPolicy(patch = {}) {
    const current = this.getBackupPolicy()
    const next = {
      enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
      intervalHours: patch.intervalHours === undefined
        ? current.intervalHours
        : Math.min(720, Math.max(1, Math.trunc(Number(patch.intervalHours) || current.intervalHours))),
      keep: patch.keep === undefined
        ? current.keep
        : Math.min(365, Math.max(1, Math.trunc(Number(patch.keep) || current.keep))),
    }
    this.setSetting('backupPolicy', JSON.stringify(next))
    return next
  }

  /**
   * 附件原件备份。
   *
   * blobs 是内容寻址存储（文件名就是 sha256，只增不改），所以**不需要每次全量多份**：
   * 只要把它们增量镜像到 backups/blobs 一份，任何一份 db 备份都能配上当前的附件集。
   * 之前备份只有 relay.db（十几 MB），换机恢复会丢掉全部图片，这里补上。
   */
  backupBlobs() {
    if (!config.files.enabled) return { total: 0, bytes: 0, copied: 0, skipped: 0 }
    const srcRoot = path.join(config.files.dir, 'blobs')
    const dstRoot = path.join(config.backup.dir, 'blobs')
    let total = 0
    let bytes = 0
    let copied = 0
    let skipped = 0
    const walk = (dir, rel) => {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const relPath = rel ? path.join(rel, entry.name) : entry.name
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full, relPath)
          continue
        }
        total += 1
        const dst = path.join(dstRoot, relPath)
        try {
          // 内容寻址：目标已存在即可认为一致，不重复复制
          statSync(dst)
          skipped += 1
          bytes += statSync(full).size
          continue
        } catch {
          /* 目标不存在，继续复制 */
        }
        try {
          mkdirSync(path.dirname(dst), { recursive: true })
          copyFileSync(full, dst)
          bytes += statSync(dst).size
          copied += 1
        } catch {
          /* 单个文件失败不阻断整体备份 */
        }
      }
    }
    walk(srcRoot, '')
    return { total, bytes, copied, skipped }
  }

  /** 附件备份统计（WebUI 备份界面显示用） */
  blobBackupInfo() {
    const root = path.join(config.backup.dir, 'blobs')
    let total = 0
    let bytes = 0
    const walk = (dir) => {
      let entries
      try {
        entries = readdirSync(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        try {
          total += 1
          bytes += statSync(full).size
        } catch {
          /* ignore */
        }
      }
    }
    walk(root)
    return { files: total, bytes }
  }

  listBackups() {
    this.ensureBackupDir()
    const meta = new Map(this.#stmt('SELECT name, label, manual FROM backup_meta').all().map((row) => [row.name, row]))
    return readdirSync(config.backup.dir)
      .filter((name) => /^(?:backup|manual)-[A-Za-z0-9._-]{1,110}\.db$/.test(name))
      .map((name) => {
        const file = path.join(config.backup.dir, name)
        try {
          const stat = statSync(file)
          const row = meta.get(name)
          return {
            name,
            size: stat.size,
            createdAt: stat.mtimeMs,
            manual: row ? Boolean(row.manual) : name.startsWith('manual-'),
            label: row?.label || '',
          }
        } catch {
          // 文件可能在列目录与 stat 之间被删掉
          return null
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  backupFile(name) {
    const resolved = this.#backupPath(name)
    let stat
    try {
      stat = statSync(resolved)
    } catch {
      throw Object.assign(new Error('备份不存在'), { status: 404 })
    }
    if (!stat.isFile()) throw Object.assign(new Error('备份不存在'), { status: 404 })
    return { name: path.basename(resolved), path: resolved, size: stat.size, createdAt: stat.mtimeMs }
  }

  deleteBackup(name) {
    const resolved = this.#backupPath(name)
    try {
      unlinkSync(resolved)
    } catch {
      throw Object.assign(new Error('备份不存在'), { status: 404 })
    }
    this.#stmt('DELETE FROM backup_meta WHERE name = ?').run(path.basename(resolved))
    return true
  }

  /** 只读打开备份做 integrity_check，不会改动备份文件 */
  verifyBackup(name) {
    const { path: file } = this.backupFile(name)
    const db = new DatabaseSync(file, { readOnly: true })
    try {
      const row = db.prepare('PRAGMA integrity_check').get()
      return row?.integrity_check ?? 'unknown'
    } finally {
      db.close()
    }
  }

  /**
   * 只清理自动备份：手动备份由用户自己删除，不受份数上限约束。
   * 返回被删掉的文件名。
   */
  pruneAutoBackups(keep = this.getBackupPolicy().keep) {
    const limit = Math.max(1, Number(keep) || 1)
    const doomed = this.listBackups().filter((item) => !item.manual).slice(limit)
    for (const item of doomed) {
      try {
        unlinkSync(path.join(config.backup.dir, item.name))
        this.#stmt('DELETE FROM backup_meta WHERE name = ?').run(item.name)
      } catch {
        /* 单个删除失败不影响其它 */
      }
    }
    return doomed.map((item) => item.name)
  }
}
