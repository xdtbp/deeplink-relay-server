/** 口令算法兼容性：新算法 argon2id，旧 scrypt / scrypt2 仍可验证并触发升级 */
import assert from 'node:assert/strict'
import { hashPassword, verifyPassword, needsRehash, passwordAlgorithm } from '../src/crypto.mjs'

let passed = 0
const check = async (name, fn) => {
  try {
    await fn()
    console.log('PASS  ', name)
    passed += 1
  } catch (error) {
    console.error('FAIL  ', name, '-', error.message)
    process.exitCode = 1
  }
}

await check(`新口令使用 ${passwordAlgorithm}`, async () => {
  const hash = await hashPassword('Test@Passw0rd')
  assert.ok(hash.startsWith('argon2id$') || hash.startsWith('scrypt2$'), hash.slice(0, 20))
  assert.equal(await verifyPassword('Test@Passw0rd', hash), true)
  assert.equal(await verifyPassword('wrong', hash), false)
})

await check('v1 scrypt 旧口令仍可验证', async () => {
  const hash = await hashPassword('Legacy@123')
  // 构造 v1 格式：用同一个 scrypt 参数模拟老库（N=2^14）
  const { scrypt, randomBytes } = await import('node:crypto')
  const { promisify } = await import('node:util')
  const derive = promisify(scrypt)
  const salt = randomBytes(16)
  const digest = await derive('Legacy@123', salt, 64, { N: 1 << 14, r: 8, p: 1, maxmem: 128 * 1024 * 1024 })
  const legacy = `scrypt$${salt.toString('hex')}$${digest.toString('hex')}`
  assert.equal(await verifyPassword('Legacy@123', legacy), true)
  assert.equal(await verifyPassword('wrong', legacy), false)
  void hash
})

await check('scrypt2 旧口令仍可验证', async () => {
  const { scrypt, randomBytes } = await import('node:crypto')
  const { promisify } = await import('node:util')
  const derive = promisify(scrypt)
  const salt = randomBytes(16)
  const digest = await derive('Old@123', salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 })
  const legacy = `scrypt2$32768$8$1$${salt.toString('hex')}$${digest.toString('hex')}`
  assert.equal(await verifyPassword('Old@123', legacy), true)
})

await check('旧格式触发 rehash，新 argon2id 不触发', async () => {
  const { scrypt, randomBytes } = await import('node:crypto')
  const { promisify } = await import('node:util')
  const derive = promisify(scrypt)
  const salt = randomBytes(16)
  const digest = await derive('Old@123', salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 })
  const legacy = `scrypt2$32768$8$1$${salt.toString('hex')}$${digest.toString('hex')}`
  assert.equal(needsRehash(legacy), true)
  const fresh = await hashPassword('Fresh@123')
  if (passwordAlgorithm === 'argon2id') assert.equal(needsRehash(fresh), false)
})

console.log(`\n${passed} 项通过`)
