/**
 * 版本比较 + 检查更新（用本地清单服务器模拟远端，不依赖网络）。
 *
 * 运行：node test/update-test.mjs
 */
import http from 'node:http'
import assert from 'node:assert/strict'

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

/* ---------------- 版本号比较 ---------------- */

const manifest = { version: '2.7.1', url: 'https://example.com/release', notes: '修复若干问题' }
let manifestStatus = 200
let manifestBody = manifest

const server = http.createServer((req, res) => {
  if (req.url === '/manifest.json') {
    if (manifestStatus !== 200) {
      res.writeHead(manifestStatus)
      res.end('nope')
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(manifestBody))
    return
  }
  res.writeHead(404)
  res.end('not found')
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
process.env.RELAY_UPDATE_URL = `http://127.0.0.1:${port}/manifest.json`
process.env.RELAY_UPDATE_CHECK = '1'

const { compareVersions, parseVersion, checkForUpdate, announceUpdate } = await import('../src/update.mjs')
const { config } = await import('../src/config.mjs')

console.log(`\n当前版本：v${config.version}\n`)

console.log('版本号解析与比较')
await check('解析 v2.7.0', () => {
  const v = parseVersion('v2.7.0')
  assert.deepEqual([v.major, v.minor, v.patch, v.pre.length], [2, 7, 0, 0])
})
await check('2.7.0 > 2.6.9', () => assert.equal(compareVersions('2.7.0', '2.6.9'), 1))
await check('2.10.0 > 2.9.9（按数字段而非字符串）', () => assert.equal(compareVersions('2.10.0', '2.9.9'), 1))
await check('v 前缀等价：v2.7.0 == 2.7.0', () => assert.equal(compareVersions('v2.7.0', '2.7.0'), 0))
await check('同版本返回 0', () => assert.equal(compareVersions('2.7.0', '2.7.0'), 0))
await check('旧版本返回 -1', () => assert.equal(compareVersions('2.6.9', '2.7.0'), -1))
await check('预发布低于正式版', () => assert.equal(compareVersions('2.7.0-beta.1', '2.7.0'), -1))
await check('预发布数字段按数值比较：beta.2 < beta.10', () =>
  assert.equal(compareVersions('2.7.0-beta.2', '2.7.0-beta.10'), -1))
await check('rc > beta', () => assert.equal(compareVersions('2.7.0-rc.1', '2.7.0-beta.2'), 1))
await check('非法版本不误报', () => assert.equal(compareVersions('latest', '2.7.0'), 0))
await check('两段版本号不误报', () => assert.equal(compareVersions('2.7', '2.7.0'), 0))
await check('构建元数据被忽略', () => assert.equal(compareVersions('2.7.0+build.5', '2.7.0'), 0))

console.log('\n检查更新（本地清单）')
const [curMajor, curMinor, curPatch] = config.version.split('.').map(Number)
const nextVersion = `${curMajor}.${curMinor}.${curPatch + 1}`
const nextMajorVersion = `${curMajor + 1}.0.0-rc.1`
manifestBody = { version: nextVersion, url: 'https://example.com/release', notes: '修复若干问题' }
const newer = await checkForUpdate({ force: true })
await check('发现新版本 ' + nextVersion, () => {
  assert.equal(newer.ok, true)
  assert.equal(newer.latest, nextVersion)
  assert.equal(newer.hasUpdate, true)
})
await check('发布页与说明被透出', () => {
  assert.equal(newer.releaseUrl, 'https://example.com/release')
  assert.match(newer.notes, /修复/)
})
await check('缓存命中不重复请求', async () => {
  const again = await checkForUpdate()
  assert.equal(again.cached, true)
})

manifestBody = { version: config.version }
await check('同版本不算更新', async () => {
  const same = await checkForUpdate({ force: true })
  assert.equal(same.ok, true)
  assert.equal(same.hasUpdate, false)
})

manifestBody = { version: '0.0.1' }
await check('远端更旧不提醒（避免降级提示）', async () => {
  const older = await checkForUpdate({ force: true })
  assert.equal(older.hasUpdate, false)
})

manifestBody = { version: config.version + '-rc.1' }
await check('远端预发布低于本地正式版时不提醒', async () => {
  const rc = await checkForUpdate({ force: true })
  assert.equal(rc.hasUpdate, false)
})

manifestBody = { version: nextMajorVersion }
await check('远端更高的大版本预发布会提醒', async () => {
  const rc = await checkForUpdate({ force: true })
  assert.equal(rc.hasUpdate, true)
})

manifestBody = { version: 'not-a-version' }
await check('清单版本号非法时报错而不是误报', async () => {
  const bad = await checkForUpdate({ force: true })
  assert.equal(bad.ok, false)
  assert.ok(bad.error)
})

manifestStatus = 500
await check('远端 5xx 时给出可用提示', async () => {
  const err = await checkForUpdate({ force: true })
  assert.equal(err.ok, false)
  assert.match(err.error, /500/)
  assert.ok(err.hint)
})

manifestStatus = 404
await check('404 提示区分私有仓库 / 清单地址', async () => {
  const err = await checkForUpdate({ force: true })
  assert.equal(err.ok, false)
  assert.match(err.error, /404/)
})

console.log('\n控制台提示（不抛错即可）')
const announced = await announceUpdate()
await check('announceUpdate 返回结果而非抛错', () => assert.equal(typeof announced.ok, 'boolean'))

server.close()
Promise.resolve(announceUpdate).catch(() => {})

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
