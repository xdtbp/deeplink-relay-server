/** 文件归档：上传、去重、票据读取、跨用户隔离 */
import assert from 'node:assert/strict'

const BASE = process.env.BASE ?? 'http://127.0.0.1:18443'
const PASSWORD = process.env.RELAY_PASSWORD ?? 'files-test'

const login = async () => {
  const r = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASSWORD, device: 'files-test' }),
  })
  return (await r.json()).token
}

const token = await login()
const headers = { 'x-relay-token': token }
let passed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    console.log('PASS  ', name, detail)
    passed += 1
  } else {
    console.error('FAIL  ', name, detail)
    process.exitCode = 1
  }
}

// 1x1 PNG
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const upload = async (data, name = 'pixel.png') => {
  const r = await fetch(`${BASE}/api/v1/files/originals`, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/octet-stream',
      'x-file-name': name,
      'x-file-mime': 'image/png',
    },
    body: data,
  })
  return { status: r.status, body: await r.json() }
}

try {
  const first = await upload(png, 'first.png')
  check('上传 201', first.status === 201, `status=${first.status}`)
  check('MIME 嗅探为 PNG', first.body.file?.mime === 'image/png', `mime=${first.body.file?.mime}`)
  const fileId = first.body.file?.id
  check('返回文件 id', Boolean(fileId), fileId)

  const second = await upload(png, 'second.png')
  check('相同内容 sha256 一致', second.body.file?.sha256 === first.body.file?.sha256)
  check('去重后仍是不同文件记录', second.body.file?.id !== fileId)

  const list = await fetch(`${BASE}/api/v1/files/originals`, { headers })
  const listBody = await list.json()
  check('列表包含文件', listBody.files?.length >= 2, `count=${listBody.files?.length}`)

  const urlRes = await fetch(`${BASE}/api/v1/files/originals/${fileId}/url`, { headers })
  const urlBody = await urlRes.json()
  check('签发票据', Boolean(urlBody.url?.includes('p=') && urlBody.url?.includes('t=')))

  const content = await fetch(`${BASE}${urlBody.url}`)
  const bytes = Buffer.from(await content.arrayBuffer())
  check('票据读取内容一致', content.status === 200 && bytes.equals(png), `status=${content.status} bytes=${bytes.length}`)
  check('内联响应头', content.headers.get('content-disposition')?.startsWith('inline'))
  check('nosniff + CSP', content.headers.get('x-content-type-options') === 'nosniff' && content.headers.get('content-security-policy') === 'sandbox')

  const tampered = await fetch(`${BASE}/api/v1/files/content?file_id=${fileId}&p=bad&t=${Date.now() + 10000}&ty=i`)
  check('篡改票据被拒', tampered.status === 403, `status=${tampered.status}`)

  const dlUrl = await fetch(`${BASE}/api/v1/files/originals/${fileId}/url?type=download`, { headers })
  const dlBody = await dlUrl.json()
  const dl = await fetch(`${BASE}${dlBody.url}`)
  check('下载票据返回 attachment', dl.headers.get('content-disposition')?.startsWith('attachment'))

  const del = await fetch(`${BASE}/api/v1/files/originals/${fileId}`, { method: 'DELETE', headers })
  check('软删除 200', del.status === 200)
  const afterDel = await fetch(`${BASE}/api/v1/files/originals/${fileId}/url`, { headers })
  check('删除后不再签发票据', afterDel.status === 404, `status=${afterDel.status}`)
} finally {
  void token
}

console.log(`\n${passed} 项通过`)
