/**
 * 验证樱花 FRP 场景下的 CORS / HTTPS 判定。
 * 不启动服务，直接测 http.mjs 的纯函数。
 */
import { originAllowed, isSecureRequest } from '../src/http.mjs'
import { config } from '../src/config.mjs'

let pass = 0, fail = 0
const check = (ok, label, extra = '') => {
  if (ok) { pass++; console.log(`  ✓ ${label}`) } else { fail++; console.log(`  ✗ ${label} ${extra}`) }
}

const fakeReq = (headers) => ({ headers, method: 'GET', url: '/' })

console.log('=== 配置 ===')
console.log('  publicOrigin =', config.publicOrigin)
console.log('  allowedOrigins =', JSON.stringify(config.allowedOrigins))
console.log('  trustProxy =', config.trustProxy)

console.log('\n=== CORS 来源 ===')
const webOrigin = 'https://appassets.androidplatform.net'
check(originAllowed(fakeReq({ host: 'relay.example.com:443' }), webOrigin),
  'Android WebView origin 放行')
check(originAllowed(fakeReq({ host: 'relay.example.com:443' }), 'null'),
  'Origin: null 放行（旧版 WebView）')
check(originAllowed(fakeReq({ host: 'relay.example.com:443' }), 'https://relay.example.com'),
  '公网域名同源放行')
check(originAllowed(fakeReq({ host: 'relay.example.com:443' }), 'https://evil.example.com') === false,
  '陌生来源被拒绝')
check(originAllowed(fakeReq({ host: 'relay.example.com:443' }), ''),
  '无 Origin（普通客户端）放行')

console.log('\n=== HTTPS 判定（樱花转发明文 + X-Forwarded-Proto）===')
check(isSecureRequest(fakeReq({ 'x-forwarded-proto': 'https' })),
  '带 X-Forwarded-Proto: https 认作安全')
check(isSecureRequest(fakeReq({ 'x-forwarded-proto': 'https, http' })),
  '多层代理取第一个值')
check(!isSecureRequest(fakeReq({ 'x-forwarded-proto': 'http' })),
  'http 不被误判为安全')

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
