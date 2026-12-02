/**
 * 密码学原语：口令慢哈希、令牌生成、静态密钥加密。
 *
 * - 口令用 scrypt（N=2^15 / r=8 / p=1），异步执行并限制并发，避免登录请求把事件循环堵死；
 * - 令牌只落库 SHA-256，数据库泄露也拿不到可用令牌；
 * - DSH 令牌 / 上游 API Key 用 AES-256-GCM 加密后落库，密钥来自 RELAY_SECRET 或 data/secret.key。
 */
import {
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { config } from './config.mjs'

const scrypt = promisify(scryptCb)

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }

/**
 * Argon2id 为可选的原生依赖：安装后新口令用 argon2id，未安装则回退 scrypt。
 * 老的 scrypt / scrypt2 口令在任何情况下都能继续验证，登录时按需 rehash。
 */
const require = createRequire(import.meta.url)
let argon2 = null
try {
  argon2 = require('argon2')
} catch {
  argon2 = null
}
export const passwordAlgorithm = argon2 ? 'argon2id' : 'scrypt'
const ARGON2 = { type: argon2?.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 }

export const b64url = (buffer) => Buffer.from(buffer).toString('base64url')
export const randomToken = (prefix = '', bytes = 32) => `${prefix}${b64url(randomBytes(bytes))}`
export const sha256 = (value) => createHash('sha256').update(value).digest('hex')

/** 同一个字符串，长度不同也走常量时间比较 */
export const safeEqual = (a, b) => {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}

/* --------------------------------------------------------------- 口令哈希 */

/** 限制同时进行的 scrypt 数量：libuv 线程池只有 4 个，占满会拖慢所有 IO */
let running = 0
const waiters = []
const acquire = () =>
  new Promise((resolve) => {
    if (running < 2) {
      running += 1
      resolve()
      return
    }
    waiters.push(resolve)
  })
const release = () => {
  running = Math.max(0, running - 1)
  const next = waiters.shift()
  if (next) {
    running += 1
    next()
  }
}

export const hashPassword = async (password) => {
  if (argon2) {
    // argon2 自带内存硬度和内部并行控制，仍走闸门避免并发登录打满内存
    await acquire()
    try {
      const hash = await argon2.hash(String(password), ARGON2)
      return `argon2id$${hash}`
    } finally {
      release()
    }
  }
  await acquire()
  try {
    const salt = randomBytes(16)
    const hash = await scrypt(String(password), salt, 64, SCRYPT)
    return `scrypt2$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('hex')}$${hash.toString('hex')}`
  } finally {
    release()
  }
}

const compareScrypt = async (password, saltHex, hashHex, params) => {
  const expected = Buffer.from(hashHex, 'hex')
  await acquire()
  try {
    const actual = await scrypt(String(password), Buffer.from(saltHex, 'hex'), expected.length, {
      ...params,
      maxmem: 128 * 1024 * 1024,
    })
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  } finally {
    release()
  }
}

export const verifyPassword = async (password, stored) => {
  const parts = String(stored ?? '').split('$')
  // argon2id 格式：$argon2id$v=19$m=...,t=...,p=...$<salt>$<hash>
  if (parts[0] === 'argon2id') {
    if (!argon2) return false
    await acquire()
    try {
      return await argon2.verify(parts.slice(1).join('$'), String(password))
    } catch {
      return false
    } finally {
      release()
    }
  }
  // v1 格式：scrypt$salt$hash（固定 N=2^14 / r=8 / p=1），升级后仍需能登录
  if (parts.length === 3 && parts[0] === 'scrypt') {
    return compareScrypt(password, parts[1], parts[2], { N: 1 << 14, r: 8, p: 1 })
  }
  if (parts.length !== 6 || parts[0] !== 'scrypt2') return false
  const [, n, r, p, saltHex, hashHex] = parts
  return compareScrypt(password, saltHex, hashHex, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  })
}

/** 登录成功后判断是否需要把旧算法口令升级为 argon2id */
export const needsRehash = (stored) => {
  if (!argon2) return false
  const prefix = String(stored ?? '').split('$')[0]
  if (prefix === 'argon2id') {
    try {
      return argon2.needsRehash(String(stored).slice('argon2id$'.length), ARGON2)
    } catch {
      return false
    }
  }
  return true
}

/* ------------------------------------------------------------ 静态密钥加密 */

const loadSecret = () => {
  if (config.secret) {
    return createHash('sha256').update(`relay-secretbox-v1:${config.secret}`).digest()
  }
  const file = path.join(config.dataDir, 'secret.key')
  mkdirSync(path.dirname(file), { recursive: true })
  if (existsSync(file)) {
    const raw = readFileSync(file)
    if (raw.length === 32) return raw
  }
  const key = randomBytes(32)
  writeFileSync(file, key, { mode: 0o600 })
  try {
    chmodSync(file, 0o600)
  } catch {
    // Windows 上 chmod 无效，靠目录 ACL
  }
  return key
}

const KEY = loadSecret()

/**
 * 进程级运行时密钥：没有显式 RELAY_SECRET 时就是 data/secret.key。
 * 只暴露给同进程内需要派生签名/加密密钥的模块，避免各子系统各自 fallback 到硬编码值。
 */
export const runtimeSecret = () => KEY

export class SecretBox {
  /** AAD 把密文绑定到具体记录，防止把 A 账号的令牌挪到 B 账号下 */
  static seal(plaintext, aad = '') {
    if (plaintext === undefined || plaintext === null || plaintext === '') return ''
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', KEY, iv)
    cipher.setAAD(Buffer.from(String(aad)))
    const body = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${body.toString('base64url')}`
  }

  static open(payload, aad = '') {
    if (!payload) return ''
    const parts = String(payload).split('.')
    if (parts.length !== 4 || parts[0] !== 'v1') return ''
    try {
      const iv = Buffer.from(parts[1], 'base64url')
      const tag = Buffer.from(parts[2], 'base64url')
      const body = Buffer.from(parts[3], 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', KEY, iv)
      decipher.setAAD(Buffer.from(String(aad)))
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
    } catch {
      return ''
    }
  }
}

/** 审计日志里只留 IP 的不可逆指纹，既能关联攻击又不落明文 IP */
export const fingerprint = (value) =>
  createHmac('sha256', KEY).update(String(value ?? '')).digest('hex').slice(0, 16)
