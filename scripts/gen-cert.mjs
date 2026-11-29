/**
 * 生成本机/局域网自签 TLS 证书（依赖系统 openssl）。
 *
 *   npm run cert
 *   npm run cert -- --force
 *
 * 生成的证书只适合内网测试；公网请用 Caddy / Nginx 申请受信任证书。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, chmodSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const force = process.argv.includes('--force')
const dir = path.resolve('data/tls')
const certFile = path.join(dir, 'cert.pem')
const keyFile = path.join(dir, 'key.pem')

mkdirSync(dir, { recursive: true })

if (!force && (existsSync(certFile) || existsSync(keyFile))) {
  console.log(`证书已存在：${certFile}`)
  console.log('如需重新生成，执行：npm run cert -- --force')
  process.exit(1)
}

const ips = new Set(['127.0.0.1'])
for (const entries of Object.values(os.networkInterfaces())) {
  for (const item of entries ?? []) {
    if (item.family === 'IPv4' && !item.internal) ips.add(item.address)
  }
}
const san = ['DNS:localhost', ...[...ips].map((ip) => `IP:${ip}`)].join(',')

try {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyFile,
      '-out',
      certFile,
      '-days',
      '825',
      '-subj',
      '/CN=localhost',
      '-addext',
      `subjectAltName=${san}`,
    ],
    { stdio: 'inherit' }
  )
} catch (error) {
  console.error('生成失败：未找到 openssl，或命令执行出错。')
  console.error('Windows 可安装 Git for Windows（自带 openssl），或改用 Caddy/Nginx 的受信任证书。')
  process.exit(1)
}

try {
  chmodSync(keyFile, 0o600)
} catch {
  // Windows 上 chmod 无效，靠目录 ACL
}

console.log('')
console.log('已生成：')
console.log(`  证书 ${certFile}`)
console.log(`  私钥 ${keyFile}`)
console.log('')
console.log('启动时设置（Windows CMD）：')
console.log(`  set RELAY_TLS_CERT=${certFile}`)
console.log(`  set RELAY_TLS_KEY=${keyFile}`)
console.log('  node src\\server.mjs')
console.log('')
console.log('Linux / macOS：')
console.log(`  RELAY_TLS_CERT=${certFile} RELAY_TLS_KEY=${keyFile} node src/server.mjs`)
console.log('')
console.log(`证书包含这些地址：localhost, ${[...ips].join(', ')}`)
console.log('自签证书首次访问会有浏览器警告；公网请使用 Caddy/Nginx 申请受信任证书。')
