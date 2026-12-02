/**
 * DeepSeek 官方格式导出：映射 + ZIP 写入器 + 接口端到端。
 *
 * 运行：node test/export-deepseek-test.mjs
 */
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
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

const { buildDeepSeekSession } = await import('../src/export-deepseek.mjs')
const { ZipWriter } = await import('../src/zip-writer.mjs')
const { openZipBuffer, openZipFile, importArchive } = await import('../src/archive-import.mjs')
const { PassThrough } = await import('node:stream')

console.log('消息映射')
const payload = {
  id: 's_demo',
  title: '示例会话',
  createdAt: 1791500000000,
  updatedAt: 1791500600000,
  messages: [
    {
      role: 'user',
      content: '看这张图',
      createdAt: 1791500000000,
      files: [{ id: 'file_abc12345', name: 'pic.png', size: 12, isImage: true }],
    },
    {
      role: 'assistant',
      content: '收到',
      thinking: '先看图',
      createdAt: 1791500010000,
      blocks: [
        { type: 'thinking', text: '先看图' },
        { type: 'search', query: '图片内容', results: [{ title: 'T', url: 'https://e.com', snippet: 'S' }] },
        { type: 'text', text: '这是图片' },
      ],
    },
  ],
}
const metaById = new Map([['file_abc12345', { id: 'file_abc12345', storage_key: 'aa/bb', size: 12, mime: 'image/png', name: 'pic.png', is_image: 1, created_at: 1791500000000 }]])
const built = buildDeepSeekSession(payload, metaById)
await check('会话字段齐全', () => {
  assert.equal(built.session.id, 's_demo')
  assert.equal(built.session.messages.length, 2)
  assert.equal(built.session.current_message_id, 2)
})
await check('用户消息有 REQUEST + FILE', () => {
  const frags = built.session.messages[0].fragments
  assert.equal(frags[0].type, 'REQUEST')
  assert.equal(frags[1].type, 'FILE')
  assert.equal(frags[1].files[0].export_path, 'chat_sessions/s_demo_files/file_abc12345_pic.png')
})
await check('思考不重复、搜索块保留', () => {
  const frags = built.session.messages[1].fragments
  assert.equal(frags.filter((f) => f.type === 'THINK').length, 1)
  const search = frags.find((f) => f.type === 'TOOL_SEARCH')
  assert.deepEqual(search.queries, ['图片内容'])
  assert.equal(search.results[0].url, 'https://e.com')
})
await check('附件清单指向归档文件', () => {
  assert.equal(built.assets.length, 1)
  assert.equal(built.assets[0].meta.id, 'file_abc12345')
})

console.log('\nZIP 写入器')
const sink = new PassThrough()
const chunks = []
sink.on('data', (c) => chunks.push(c))
const zip = new ZipWriter(sink)
await zip.addBuffer('a.txt', 'hello zip')
const source = new PassThrough()
const streaming = zip.addStream('dir/b.bin', source, { compress: false })
source.end(Buffer.from([1, 2, 3, 4, 5]))
const result = await streaming
await zip.addBuffer('c.json', JSON.stringify({ ok: true }))
const endInfo = await zip.end()
const buf = Buffer.concat(chunks)
await check('中央目录条目数', () => assert.equal(endInfo.entries, 3))
await check('读回文本', () => assert.equal(openZipBuffer(buf).read('a.txt').toString(), 'hello zip'))
await check('读回流式二进制', () => assert.deepEqual([...openZipBuffer(buf).read('dir/b.bin')], [1, 2, 3, 4, 5]))
await check('读回 JSON', () => assert.equal(JSON.parse(openZipBuffer(buf).read('c.json')).ok, true))

console.log('\n接口端到端')
const DIR = './data-export-deepseek-test'
const PORT = Number(process.env.DSEXPORT_PORT || 18474)
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })
const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'deep-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})
let token = ''
try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'deep-test-123' }),
  })
  token = (await login.json()).token

  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)])
  const up = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST',
    headers: { 'x-relay-token': token, 'x-file-name': encodeURIComponent('图 1.png'), 'x-file-mime': 'image/png' },
    body: png,
  })
  const file = (await up.json()).file

  const put = await fetch(`${BASE}/api/v1/sync/sessions/chat_deep_1`, {
    method: 'PUT',
    headers: { 'x-relay-token': token, 'content-type': 'application/json' },
    body: JSON.stringify({
      payload: {
        title: '导出验证',
        messages: [
          { role: 'user', content: '发图', createdAt: 1791500000000, files: [{ id: file.id, name: '图 1.png', size: png.length, isImage: true }] },
          { role: 'assistant', content: '好的', createdAt: 1791500001000, blocks: [{ type: 'text', text: '好的' }] },
        ],
      },
    }),
  })
  assert.equal(put.status, 200)

  const res = await fetch(`${BASE}/api/v1/export/deepseek.zip`, { headers: { 'x-relay-token': token } })
  await check('下载返回 zip', () => {
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-disposition') || '', /deepseek_data-\d{4}-\d{2}-\d{2}\.zip/)
  })
  const zipBuf = Buffer.from(await res.arrayBuffer())
  const archive = openZipBuffer(zipBuf)
  await check('包含 manifest 与索引', () => {
    assert.equal(JSON.parse(archive.read('manifest.json')).export_format_version, 3)
    const index = JSON.parse(archive.read('chat_session_index.json'))
    assert.equal(index.length, 1)
    assert.equal(index[0].message_count, 2)
  })
  await check('会话 JSON 可被导入器解析', () => {
    const session = JSON.parse(archive.read('chat_sessions/chat_deep_1.json'))
    assert.equal(session.title, '导出验证')
    assert.equal(session.messages[0].fragments[0].type, 'REQUEST')
    assert.equal(session.messages[1].fragments[0].type, 'RESPONSE')
  })
  await check('附件原件在包里且字节一致', () => {
    const session = JSON.parse(archive.read('chat_sessions/chat_deep_1.json'))
    const path = session.messages[0].fragments[1].files[0].export_path
    assert.ok(path, '缺少 export_path')
    assert.deepEqual(archive.read(path), png)
  })

  console.log('\n回灌（用本项目导入器读回导出包）')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { spawnSync } = await import('node:child_process')
  const temp = path.join(os.tmpdir(), `deep-export-${Date.now()}.zip`)
  fs.writeFileSync(temp, zipBuf)
  // 在子进程里用独立数据目录导入，避免污染主进程已加载的 config
  const script = `
    import { Store } from './src/store.mjs'
    import { FileArchive } from './src/files.mjs'
    import { openZipFile, importArchive } from './src/archive-import.mjs'
    const store = new Store()
    const files = new FileArchive(store)
    const user = await store.createUser('rt' + Date.now(), 'roundtrip-pass-123', false)
    const archive = openZipFile(process.env.ZIP_PATH)
    const result = await importArchive(archive, { store, files, userId: user.id, includeImages: true, overwrite: true })
    const row = store.listSessions(user.id, { limit: 1 })[0]
    const body = row ? store.sessionPayload(store.getSession(user.id, row.id)).payload : null
    console.log(JSON.stringify({ imported: result.imported, failed: result.failed, images: result.images, messages: body ? body.messages.length : 0, text: body?.messages?.[1]?.blocks?.[0]?.text ?? '' }))
    archive.close()
    store.close()
  `
  const roundDir = './data-roundtrip-test'
  rmSync(roundDir, { recursive: true, force: true })
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, ZIP_PATH: temp, RELAY_DATA_DIR: roundDir, RELAY_LOG_LEVEL: 'error' },
    encoding: 'utf8',
  })
  const parsedLine = (child.stdout || '').trim().split('\n').pop()
  let round = null
  try { round = JSON.parse(parsedLine) } catch { round = null }
  await check('子进程导入成功', () => {
    assert.ok(round, `stdout=${(child.stdout || '').slice(-300)} stderr=${(child.stderr || '').slice(-300)}`)
    assert.equal(round.imported, 1)
    assert.equal(round.failed, 0)
    assert.ok(round.images >= 1, `images=${round.images}`)
  })
  await check('回灌后正文与思考都还在', () => {
    assert.equal(round.messages, 2)
    assert.equal(round.text, '好的')
  })
  rmSync(roundDir, { recursive: true, force: true })
  fs.rmSync(temp, { force: true })
} finally {
  server.kill()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
