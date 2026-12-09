/**
 * 聊天记录导入测试：解包 → 线性化 → 转换 → 入库。
 * 用法：
 *   RELAY_DATA_DIR=./data-import node test/import-test.mjs                # 内置小包断言（需 fixture）
 *   RELAY_DATA_DIR=./data-real node test/import-test.mjs "D:/DL/deepseek_data-2026-11-24.zip"  # 真实包冒烟
 *
 * 注意：内置小包 fixture（import-test.zip）未随仓库提供。无参数且缺文件时本测试会
 * 显式输出 [SKIP-ENV] 并以退出码 0 结束，避免「读 %TEMP% 但文件不存在」的隐性失败；
 * 需要执行内置断言时请把 fixture 放到系统临时目录下，或直接传真实导出包路径。
 */
import { readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const zipPath = process.argv[2] || path.join(tmpdir(), 'import-test.zip')
const realArchive = Boolean(process.argv[2])

if (!realArchive && !existsSync(zipPath)) {
  console.log(`[SKIP-ENV] 内置导入 fixture 不存在：${zipPath}`)
  console.log('  该文件未随仓库提供；如需内置断言请提供 fixture，或传真实导出包路径：node test/import-test.mjs <deepseek_data-*.zip>')
  process.exit(0)
}

const { Store } = await import('../src/store.mjs')
const { FileArchive } = await import('../src/files.mjs')
const { openZipBuffer, openZipFile, listSessionEntries, importArchive, linearize } = await import(
  '../src/archive-import.mjs'
)

let pass = 0
let fail = 0
const check = (ok, label, extra = '') => {
  if (ok) {
    pass += 1
    console.log(`  ✓ ${label}`)
  } else {
    fail += 1
    console.log(`  ✗ ${label} ${extra}`)
  }
}

const store = new Store()
const files = new FileArchive(store)
const userId = store.listUsers().find((u) => u.id)?.id ?? 'u_import_test'

if (realArchive) {
  // 真实包冒烟：只索引进度 + 导入前 8 条，验证大包不会炸内存
  console.log(`\n=== 真实包：${zipPath} ===`)
  const t0 = Date.now()
  const archive = openZipFile(zipPath)
  const names = listSessionEntries(archive)
  console.log(`  条目 ${archive.entries.size}，会话 ${names.length}，索引耗时 ${Date.now() - t0}ms`)
  check(archive.entries.size > 1000, '条目数 > 1000', String(archive.entries.size))
  check(names.length > 500, '会话数 > 500', String(names.length))

  const manifest = JSON.parse(archive.read('manifest.json').toString('utf8'))
  check(manifest.export_format_version === 3, 'format version 3', String(manifest.export_format_version))

  // 抽一条最大的会话读一下，确认按需解压可行
  const sampleName = names.slice().sort(
    (a, b) => (archive.entries.get(b)?.rawSize ?? 0) - (archive.entries.get(a)?.rawSize ?? 0)
  )[0]
  const t1 = Date.now()
  const raw = archive.read(sampleName)
  console.log(`  最大会话 ${(raw.length / 1024).toFixed(0)}KB，读取 ${Date.now() - t1}ms`)
  const sample = JSON.parse(raw.toString('utf8'))
  const chain = linearize(sample)
  console.log(`  消息树 ${sample.messages.length} → 当前分支 ${chain.length}`)
  check(chain.length > 0, '线性化得到消息')

  const subsetNames = names.slice(0, 8)
  const subset = {
    size: archive.size,
    entries: new Map(subsetNames.map((n) => [n, archive.entries.get(n)])),
    read: (n) =>
      subsetNames.includes(n) || n === 'manifest.json' || n === 'chat_session_index.json'
        ? archive.read(n)
        : null,
    close: () => archive.close(),
  }
  const t2 = Date.now()
  const result = await importArchive(subset, {
    store,
    files,
    userId,
    includeImages: true,
    onProgress: (p) => process.stdout.write(`\r  进度 ${p.done}/${p.total}  `),
  })
  console.log('')
  console.log(
    `  导入 ${result.imported} 跳过 ${result.skipped} 失败 ${result.failed} 图片 ${result.images}，耗时 ${Date.now() - t2}ms`
  )
  check(result.failed === 0, '前 8 条无失败', JSON.stringify(result.errors.slice(0, 2)))
  check(result.imported > 0, '至少导入 1 条')
  const one = result.sessions[0]
  if (one) {
    const row = store.getSession(userId, one.id)
    const payload = store.sessionPayload(row).payload
    const hasThink = payload.messages.some((m) => (m.blocks ?? []).some((b) => b.type === 'thinking'))
    const fileCount = payload.messages.reduce((n, m) => n + (m.files?.length ?? 0), 0)
    console.log(
      `  样例「${payload.title}」消息 ${payload.messages.length} 条，附件 ${fileCount} 个，含思考=${hasThink}`
    )
    check(payload.messages.length > 0, '会话消息非空')
  }
  archive.close()
} else {
  const buffer = readFileSync(zipPath)
  console.log(`\n=== ZIP 解析（${buffer.length} 字节）===`)
  const archive = openZipBuffer(buffer)
  check(archive.entries.has('manifest.json'), '读到 manifest.json')
  check([...archive.entries.keys()].some((n) => n.startsWith('chat_sessions/')), '读到会话文件')
  check(archive.read('images/a1.png')?.length > 0, '读回图片条目')

  console.log('\n=== 分支线性化 ===')
  const session = JSON.parse(archive.read('chat_sessions/sess_import_001.json').toString('utf8'))
  const chain = linearize(session)
  check(chain.length === 3, '按 current_message_id 取当前分支 3 条', `实际 ${chain.length}`)
  check(!chain.some((m) => JSON.stringify(m).includes('废弃分支')), '废弃分支未被带入')

  console.log('\n=== 导入入库 ===')
  const result = await importArchive(archive, { store, files, userId, includeImages: true })
  check(result.imported === 1, '导入 1 条会话', String(result.imported))
  check(result.failed === 0, '没有失败项', JSON.stringify(result.errors))

  const row = store.getSession(userId, 'sess_import_001')
  check(Boolean(row), '会话已落库')
  if (row) {
    const payload = store.sessionPayload(row).payload
    check(payload.title === '报销流程咨询', '标题取自导出元数据', payload.title)
    check(payload.messages.length === 3, '消息 3 条', String(payload.messages.length))
    const [u1, a1, u2] = payload.messages
    check(u1.role === 'user' && u1.content === '出差住宿发票怎么报销？', '用户消息正文正确')
    check(u1.files.length === 1 && u1.files[0].kind === 'image', '用户附件被解析为图片')
    check(Boolean(u1.files[0]?.id), '图片已归档并拿到 file id', u1.files[0]?.id)
    const think = (a1.blocks ?? []).find((b) => b.type === 'thinking')
    const text = (a1.blocks ?? []).find((b) => b.type === 'text')
    const search = (a1.blocks ?? []).find((b) => b.type === 'search')
    check(Boolean(think?.text), '思考过程被保留')
    check(Boolean(text?.text), 'AI 输出被保留')
    check(Boolean(search), '联网搜索块被保留', search?.query)
    check(u2.role === 'user' && u2.content === '审批单在哪里下载？', '最后一条用户消息顺序正确')
  }

  console.log('\n=== 覆盖策略 ===')
  const again = await importArchive(archive, { store, files, userId })
  check(again.imported === 0 && again.skipped === 1, '关闭覆盖时跳过同名副本', JSON.stringify(again))
  const forced = await importArchive(archive, { store, files, userId, overwrite: true })
  check(forced.imported === 1, '开启覆盖时全部导入', JSON.stringify(forced))
  archive.close()
}

store.close()
console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
