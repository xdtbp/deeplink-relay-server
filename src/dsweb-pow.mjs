/**
 * DeepSeek 网页版 PoW（DeepSeekHashV1）。
 *
 * 官方前端在 `sha3_wasm_bg.<hash>.wasm` 里实现哈希，每次 completion / upload_file
 * 都要带 `x-ds-pow-response`。这里直接复用同一个 WASM：
 *   1. 从 chat.deepseek.com 首页找到 main.js，再找到 wasm 地址（hash 会变）；
 *   2. 缓存到 data/dsweb-pow.wasm，后续离线可用；
 *   3. 用 Node 自带 WebAssembly 运行，不需要 wasmtime。
 *
 * 调用约定（从前端 glue 反推，已验证）：
 *   wasm_solve(retptr, challengePtr, challengeLen, saltPtr, saltLen, difficulty)
 *   其中第二个字符串是 `${salt}_${expire_at}_`，结果结构为 [status:i32, pad, answer:f64]。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { config } from './config.mjs'

let modulePromise = null
let wasmBytes = null
let wasmSource = ''

const WASM_CACHE = () => path.join(config.dataDir, 'dsweb-pow.wasm')

const download = async (url) => {
  const res = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
    },
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`下载 PoW WASM 失败：HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

/** 从官网当前前端里发现 wasm 地址（hash 变化时自动跟上） */
const discoverWasmUrl = async () => {
  if (config.dsweb.wasmUrl) return config.dsweb.wasmUrl
  const html = await (await fetch(`${config.dsweb.base}/`, {
    headers: { 'user-agent': 'Mozilla/5.0 Chrome/131' },
    signal: AbortSignal.timeout(15000),
  })).text()
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => m[1])
  for (const src of scripts) {
    const url = src.startsWith('http') ? src : `${config.dsweb.base}${src}`
    try {
      const js = await (await fetch(url, { signal: AbortSignal.timeout(15000) })).text()
      const hit = js.match(/static\/sha3_wasm_bg\.[a-f0-9]+\.wasm/)
      if (hit) return `https://fe-static.deepseek.com/chat/${hit[0]}`
    } catch {
      /* 换下一个 bundle */
    }
  }
  throw new Error('没有在官网前端里找到 PoW WASM 地址')
}

const loadWasm = async () => {
  if (wasmBytes) return wasmBytes
  const cache = WASM_CACHE()
  if (existsSync(cache)) {
    const cached = readFileSync(cache)
    if (cached.length > 1000 && cached[0] === 0x00 && cached.toString('ascii', 1, 4) === 'asm') {
      wasmBytes = cached
      wasmSource = 'cache'
      return wasmBytes
    }
  }
  const url = await discoverWasmUrl()
  const data = await download(url)
  if (data.length < 1000) throw new Error('PoW WASM 内容异常')
  wasmBytes = data
  wasmSource = url
  try {
    mkdirSync(config.dataDir, { recursive: true })
    writeFileSync(cache, data)
  } catch {
    /* 缓存失败不影响本次使用 */
  }
  return wasmBytes
}

const getModule = async () => {
  if (!modulePromise) modulePromise = loadWasm().then((bytes) => WebAssembly.compile(bytes))
  return modulePromise
}

/** 求解一次挑战，返回可直接放进 x-ds-pow-response 的 base64 */
export const solveChallenge = async (challenge) => {
  if (challenge?.algorithm !== 'DeepSeekHashV1') {
    throw new Error(`不支持的 PoW 算法：${challenge?.algorithm}`)
  }
  const module = await getModule()
  const instance = await WebAssembly.instantiate(module, {})
  const ex = instance.exports
  const encoder = new TextEncoder()
  const challengeBytes = encoder.encode(String(challenge.challenge))
  // 前端把 salt、expire_at 用下划线连起来，末尾还有一个下划线
  const saltBytes = encoder.encode(`${challenge.salt}_${challenge.expire_at}_`)
  const ptrC = ex.__wbindgen_export_0(challengeBytes.length, 1) >>> 0
  const ptrS = ex.__wbindgen_export_0(saltBytes.length, 1) >>> 0
  const memory = new Uint8Array(ex.memory.buffer)
  memory.set(challengeBytes, ptrC)
  memory.set(saltBytes, ptrS)
  const retptr = ex.__wbindgen_add_to_stack_pointer(-16)
  let status = 0
  let answer = 0
  try {
    ex.wasm_solve(retptr, ptrC, challengeBytes.length, ptrS, saltBytes.length, Number(challenge.difficulty))
    const view = new DataView(ex.memory.buffer)
    status = view.getInt32(retptr, true)
    answer = view.getFloat64(retptr + 8, true)
  } finally {
    ex.__wbindgen_add_to_stack_pointer(16)
  }
  if (!status || !Number.isFinite(answer) || answer <= 0) {
    throw new Error('PoW 求解失败')
  }
  const payload = {
    algorithm: challenge.algorithm,
    challenge: challenge.challenge,
    salt: challenge.salt,
    answer,
    signature: challenge.signature,
    target_path: challenge.target_path,
  }
  return Buffer.from(JSON.stringify(payload)).toString('base64')
}

