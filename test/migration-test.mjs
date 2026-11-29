/**
 * 验证 v1（serve.zip）数据库可被 v2 直接打开并保留账号、会话与游标。
 * 这里用原生 SQL 构造 v1 库，不依赖外部解压目录，便于单独分发。
 */
import { rmSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scryptSync } from 'node:crypto'
import { Store as NewStore } from '../src/store.mjs'
import { verifyPassword } from '../src/crypto.mjs'

const dir = path.resolve('./data-legacy')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
const file = path.join(dir, 'relay.db')

const V1_SCHEMA = `
CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  username   TEXT NOT NULL UNIQUE,
  pass_hash  TEXT NOT NULL,
  is_admin   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE tokens (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device     TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE sessions (
  user_id    TEXT NOT NULL,
  id         TEXT NOT NULL,
  rev        INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  payload    TEXT,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE changes (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    TEXT NOT NULL,
  session_id TEXT NOT NULL,
  rev        INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE calls (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  at     INTEGER NOT NULL,
  method TEXT NOT NULL,
  path   TEXT NOT NULL,
  status INTEGER NOT NULL,
  ms     INTEGER NOT NULL,
  stream INTEGER NOT NULL DEFAULT 0
);
`

const results = []
const check = (name, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`)
}

const main = async () => {
  // 构造 v1 库：旧口令格式 scrypt$salt$hash，sessions.payload 为 TEXT
  const old = new DatabaseSync(file)
  old.exec(V1_SCHEMA)
  const salt = randomBytes(16)
  const hash = scryptSync('password-123', salt, 64, { N: 1 << 14, r: 8, p: 1 })
  old
    .prepare('INSERT INTO users (id, username, pass_hash, is_admin, created_at) VALUES (?, ?, ?, 1, ?)')
    .run('u_legacy', 'legacy', `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`, 1700000000000)
  old
    .prepare(
      'INSERT INTO sessions (user_id, id, rev, updated_at, deleted, payload) VALUES (?, ?, 1, ?, 0, ?)'
    )
    .run('u_legacy', 'legacy-s1', 1700000000000, JSON.stringify({ id: 'legacy-s1', title: '旧会话', updatedAt: 1700000000000 }))
  old
    .prepare('INSERT INTO changes (user_id, session_id, rev, updated_at, deleted) VALUES (?, ?, 1, ?, 0)')
    .run('u_legacy', 'legacy-s1', 1700000000000)
  old.close()

  const store = new NewStore(file)
  const found = store.findUserByName('legacy')
  check('旧账号保留', Boolean(found) && found.username === 'legacy', found?.id)
  check('旧密码可验证', await verifyPassword('password-123', found.pass_hash))

  const row = store.getSession('u_legacy', 'legacy-s1')
  const payload = store.sessionPayload(row)
  check('旧会话 payload 保留', payload.payload?.title === '旧会话', JSON.stringify(payload.payload))
  check('游标连续', store.cursorOf('u_legacy') >= 1, `cursor=${store.cursorOf('u_legacy')}`)
  check('新表可用', Array.isArray(store.listUpstreams()) && Array.isArray(store.listDsh('u_legacy')))

  const write = store.upsertSession('u_legacy', 'legacy-s1', {
    baseRev: 1,
    updatedAt: Date.now(),
    deleted: false,
    payload: { id: 'legacy-s1', title: '升级后写入' },
  })
  check('升级后可继续写入', write.conflict === false && write.rev === 2, `rev=${write.rev}`)

  const changes = store.changesSince('u_legacy', 1, 10)
  check('新变更可增量拉取', changes.length === 1, `changes=${changes.length}`)

  store.close()
  const failed = results.filter((x) => !x).length
  console.log(`\n合计 ${results.length} 项，失败 ${failed}`)
  if (failed) process.exit(1)
}

main().catch((error) => {
  console.error('CRASH', error)
  process.exit(1)
})
