/**
 * 会话搜索：文本抽取 + 多关键词 + 接口端到端。
 *
 * 运行：node test/search-test.mjs
 * 会临时起一个实例（RELAY_DATA_DIR=./data-search-test），结束后删除。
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

/* ---------------- 单元：文本抽取 ---------------- */
const { collectSessionText, tokenizeQuery, matchSession, cachedSessionText } = await import('../src/search.mjs')

console.log('\n文本抽取')
const payload = {
  title: '差旅',
  messages: [
    {
      role: 'user',
      content: '帮我看看这个发票',
      files: [{ name: '差旅报销单.xlsx' }],
    },
    {
      role: 'assistant',
      content: '好的',
      thinking: '先确认公司的报销标准',
      blocks: [
        { type: 'text', text: '已为你整理' },
        { type: 'thinking', thinking: '需要查 2026 年新规' },
        { type: 'search', query: '差旅费 报销 标准', results: [{ title: '差旅费管理办法', snippet: '住宿上限 500 元' }] },
        {
          type: 'web_search_tool_result',
          content: [{ type: 'web_search_result', title: '财政部差旅规定', snippet: '城市间交通费' }],
        },
      ],
    },
  ],
}
const text = collectSessionText(payload)
await check('正文 content 被收录', () => assert.match(text, /发票/))
await check('思考过程被收录', () => assert.match(text, /报销标准/))
await check('thinking 块被收录', () => assert.match(text, /2026 年新规/))
await check('联网搜索来源标题被收录', () => assert.match(text, /差旅费管理办法/))
await check('搜索结果摘要被收录', () => assert.match(text, /住宿上限/))
await check('嵌套工具结果被收录', () => assert.match(text, /财政部差旅规定/))
await check('附件文件名被收录', () => assert.match(text, /差旅报销单\.xlsx/))
await check('空 payload 不抛错', () => assert.equal(collectSessionText(null), ''))

console.log('\n查询切分')
await check('中文整串保持一个词', () => assert.deepEqual(tokenizeQuery('报销标准'), ['报销标准']))
await check('英文按空格切分', () => assert.deepEqual(tokenizeQuery('DeepSeek API'), ['deepseek', 'api']))
await check('全角空格也切分', () => assert.deepEqual(tokenizeQuery('发票　报销'), ['发票', '报销']))
await check('去重', () => assert.deepEqual(tokenizeQuery('发票 发票'), ['发票']))
await check('空查询返回空数组', () => assert.deepEqual(tokenizeQuery('   '), []))

console.log('\n匹配语义')
await check('单词命中正文', () => assert.equal(matchSession({ title: '标题', text }, ['财政部']).matchIn, 'body'))
await check('多词必须全部出现', () => assert.equal(matchSession({ title: '', text }, ['发票', '报销']).matchIn, 'body'))
await check('缺一个词就不算命中', () => assert.equal(matchSession({ title: '', text: '只有发票' }, ['发票', '报销']), null))
await check('标题命中优先标记 title', () => assert.equal(matchSession({ title: '发票整理', text: '' }, ['发票']).matchIn, 'title'))
await check('摘要围绕命中词', () => {
  const hit = matchSession({ title: '', text: 'x'.repeat(200) + '关键内容' + 'y'.repeat(200) }, ['关键内容'])
  assert.match(hit.snippet, /关键内容/)
  assert.ok(hit.snippet.length < 300)
})

console.log('\n文本缓存')
await check('第二次直接从缓存取', () => {
  let built = 0
  const first = cachedSessionText('unit:1', () => { built += 1; return '缓存内容' })
  const second = cachedSessionText('unit:1', () => { built += 1; return '不该执行' })
  assert.equal(first, '缓存内容')
  assert.equal(second, '缓存内容')
  assert.equal(built, 1)
})

/* ---------------- 端到端：真实接口 ---------------- */
const DIR = './data-search-test'
const PORT = Number(process.env.SEARCH_TEST_PORT || 18470)
const BASE = `http://127.0.0.1:${PORT}`
rmSync(DIR, { recursive: true, force: true })

const server = spawn(process.execPath, ['src/server.mjs'], {
  env: {
    ...process.env,
    RELAY_PORT: String(PORT),
    RELAY_HOST: '127.0.0.1',
    RELAY_DATA_DIR: DIR,
    RELAY_ADMIN_PASSWORD: 'search-test-123',
    RELAY_UPDATE_CHECK: '0',
    RELAY_LOG_LEVEL: 'error',
  },
  stdio: ['ignore', 'ignore', 'ignore'],
})

let token = ''
const call = async (path, options = {}) => {
  const res = await fetch(BASE + path, {
    ...options,
    headers: { 'x-relay-token': token, 'content-type': 'application/json', ...(options.headers || {}) },
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

try {
  await sleep(2000)
  const login = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'search-test-123' }),
  })
  token = (await login.json()).token
  assert.ok(token, '登录失败')

  const put = (id, payload) =>
    call(`/api/v1/sync/sessions/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ payload, updatedAt: Date.now() }),
    })

  await put('s_thinking', {
    title: '普通对话',
    messages: [
      { role: 'user', content: '今天天气不错' },
      { role: 'assistant', content: '是的', thinking: '用户可能想聊报销流程', blocks: [] },
    ],
  })
  await put('s_search', {
    title: '方案对比',
    messages: [
      {
        role: 'assistant',
        content: '整理如下',
        blocks: [{ type: 'search', query: '预算', results: [{ title: '差旅费报销标准 2026', snippet: '住宿 500' }] }],
      },
    ],
  })
  await put('s_invoice', {
    title: '发票整理',
    messages: [{ role: 'user', content: '发票怎么贴到报销单上' }],
  })
  await put('s_other', {
    title: '无关内容',
    messages: [{ role: 'user', content: '完全不同的主题' }],
  })

  console.log('\n接口：正文匹配')
  const thinking = await call('/api/v1/search?q=' + encodeURIComponent('报销'))
  await check('思考过程里的词也能搜到', () => {
    assert.ok(thinking.data.hits.some((h) => h.id === 's_thinking'), JSON.stringify(thinking.data).slice(0, 300))
  })
  await check('联网搜索来源标题也能搜到', () => {
    assert.ok(thinking.data.hits.some((h) => h.id === 's_search'))
  })
  await check('摘要包含查询词', () => {
    const hit = thinking.data.hits.find((h) => h.id === 's_thinking')
    assert.match(hit.snippet, /报销/)
  })
  await check('返回总量与命中数组一致', () => assert.equal(thinking.data.total, thinking.data.hits.length))
  await check('扫描数等于库内会话数', () => assert.equal(thinking.data.scanned, 4))
  await check('没有截断', () => assert.equal(thinking.data.truncated, false))

  console.log('\n接口：多关键词 / 范围')
  const multi = await call('/api/v1/search?q=' + encodeURIComponent('发票 报销'))
  await check('多词 AND 能命中同一会话', () => {
    assert.ok(multi.data.hits.some((h) => h.id === 's_invoice'))
    assert.ok(!multi.data.hits.some((h) => h.id === 's_other'))
  })
  const missing = await call('/api/v1/search?q=' + encodeURIComponent('发票 天气'))
  await check('缺少任一关键词则不命中', () => assert.equal(missing.data.total, 0))
  const titleOnly = await call('/api/v1/search?q=' + encodeURIComponent('报销') + '&scope=title')
  await check('scope=title 只搜标题', () => assert.equal(titleOnly.data.total, 0))
  const bad = await call('/api/v1/search?q=')
  await check('空查询返回 400', () => assert.equal(bad.status, 400))

  console.log('\n接口：缓存')
  const first = await call('/api/v1/search?q=' + encodeURIComponent('报销'))
  const second = await call('/api/v1/search?q=' + encodeURIComponent('报销'))
  await check('重复搜索结果一致', () => assert.equal(first.data.total, second.data.total))
  await check('第二次更快（命中缓存）', () => assert.ok(second.data.ms <= first.data.ms + 20, `${first.data.ms}ms -> ${second.data.ms}ms`))
} finally {
  server.kill()
  await sleep(300)
  rmSync(DIR, { recursive: true, force: true })
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
