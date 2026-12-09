/**
 * DSH 账号停用：列表回显、默认账号跳过停用项、可再启用。
 *
 * 运行：node test/dsh-disable-test.mjs
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const dir = mkdtempSync(path.join(tmpdir(), 'relay-dsh-off-'))
process.env.RELAY_DATA_DIR = dir
process.env.RELAY_LOG_LEVEL = 'error'

const { Store } = await import('../src/store.mjs')

let pass = 0
let fail = 0
const check = async (name, fn) => {
  try {
    await fn()
    pass += 1
    console.log(`  ✓ ${name}`)
  } catch (error) {
    fail += 1
    console.log(`  ✗ ${name}\n    ${error.message}`)
  }
}

const store = new Store(path.join(dir, 'relay.db'))
const user = await store.createUser('dsh-user', 'dsh-test-123', true)
const a = { id: store.createDsh(user.id, { name: '账号A', token: 'token-a', isDefault: true }) }
const b = { id: store.createDsh(user.id, { name: '账号B', token: 'token-b' }) }

await check('默认值：未停用', () => {
  const rows = store.listDsh(user.id)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((row) => Number(row.disabled) === 0))
  assert.equal(store.defaultDsh(user.id).id, a.id)
})

await check('停用默认账号后自动跳过', () => {
  store.updateDsh(user.id, a.id, { disabled: true })
  const rows = store.listDsh(user.id)
  assert.equal(Number(rows.find((row) => row.id === a.id).disabled), 1)
  assert.equal(store.defaultDsh(user.id).id, b.id)
})

await check('全部停用时没有可用默认账号', () => {
  store.updateDsh(user.id, b.id, { disabled: true })
  assert.equal(store.defaultDsh(user.id), null)
})

await check('统一上游列表带 disabled 字段', () => {
  const all = store.listAllUpstreams(user.id).filter((row) => row.source === 'dsh')
  assert.equal(all.length, 2)
  assert.ok(all.every((row) => Number(row.disabled) === 1))
})

await check('可以重新启用', () => {
  store.updateDsh(user.id, a.id, { disabled: false })
  assert.equal(store.defaultDsh(user.id).id, a.id)
  assert.equal(Number(store.listDsh(user.id).find((row) => row.id === a.id).disabled), 0)
})

store.close()
rmSync(dir, { recursive: true, force: true })
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
