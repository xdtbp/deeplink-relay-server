/** 熔断与重试的单元验证：状态机、重试边界、不可重试错误不重试 */
import assert from 'node:assert/strict'
import { CircuitBreaker, withRetry, isRetryableUpstreamError } from '../src/resilience.mjs'

let passed = 0
const check = (name, fn) => {
  try {
    fn()
    console.log('PASS  ', name)
    passed += 1
  } catch (error) {
    console.error('FAIL  ', name, '-', error.message)
    process.exitCode = 1
  }
}

check('初始状态为 closed', () => {
  const b = new CircuitBreaker({ failureThreshold: 3, windowMs: 1000, cooldownMs: 100 })
  assert.equal(b.state, 'closed')
  assert.equal(b.allow(), true)
})

check('失败达阈值后开路', () => {
  const b = new CircuitBreaker({ failureThreshold: 3, windowMs: 1000, cooldownMs: 100 })
  b.recordFailure(new Error('timeout'))
  b.recordFailure(new Error('timeout'))
  assert.equal(b.state, 'closed')
  b.recordFailure(new Error('timeout'))
  assert.equal(b.state, 'open')
  assert.equal(b.allow(), false)
  assert.equal(b.snapshot().rejected, 1)
})

check('冷却后半开，只放一个探针', () => {
  const b = new CircuitBreaker({ failureThreshold: 1, windowMs: 1000, cooldownMs: 10 })
  b.recordFailure(new Error('timeout'))
  assert.equal(b.allow(), false)
  const start = Date.now()
  while (Date.now() - start < 25) {
    /* 等冷却 */
  }
  assert.equal(b.allow(), true)
  assert.equal(b.allow(), false)
  b.recordSuccess()
  assert.equal(b.state, 'closed')
})

check('探针失败重新开路', () => {
  const b = new CircuitBreaker({ failureThreshold: 1, windowMs: 1000, cooldownMs: 10 })
  b.recordFailure(new Error('timeout'))
  const start = Date.now()
  while (Date.now() - start < 25) {
    /* 等冷却 */
  }
  b.allow()
  b.recordFailure(new Error('timeout'))
  assert.equal(b.state, 'open')
})

check('滑出窗口的失败不计入', () => {
  const b = new CircuitBreaker({ failureThreshold: 2, windowMs: 20, cooldownMs: 100 })
  b.recordFailure(new Error('a'))
  const start = Date.now()
  while (Date.now() - start < 30) {
    /* 等窗口过期 */
  }
  b.recordFailure(new Error('b'))
  assert.equal(b.state, 'closed')
})

check('可重试错误分类', () => {
  assert.equal(isRetryableUpstreamError({ status: 500 }), true)
  assert.equal(isRetryableUpstreamError({ status: 429 }), true)
  assert.equal(isRetryableUpstreamError({ status: 401 }), false)
  assert.equal(isRetryableUpstreamError({ status: 404 }), false)
  assert.equal(isRetryableUpstreamError({ code: 'ABORTED' }), false)
})

await (async () => {
  let calls = 0
  const value = await withRetry(
    async () => {
      calls += 1
      if (calls < 3) throw Object.assign(new Error('boom'), { status: 503 })
      return 'ok'
    },
    { maxAttempts: 3, baseBackoffMs: 1, maxBackoffMs: 2 }
  )
  assert.equal(value, 'ok')
  assert.equal(calls, 3)
  console.log('PASS   重试在第三次成功')
  passed += 1
})()

await (async () => {
  let calls = 0
  try {
    await withRetry(
      async () => {
        calls += 1
        throw Object.assign(new Error('bad request'), { status: 400 })
      },
      { maxAttempts: 3, baseBackoffMs: 1 }
    )
    assert.fail('应当抛出')
  } catch (error) {
    assert.equal(error.status, 400)
  }
  assert.equal(calls, 1)
  console.log('PASS   不可重试错误只调用一次')
  passed += 1
})()

await (async () => {
  let calls = 0
  try {
    await withRetry(
      async () => {
        calls += 1
        throw Object.assign(new Error('down'), { status: 502 })
      },
      { maxAttempts: 2, baseBackoffMs: 1, shouldAbort: () => calls === 2 }
    )
    assert.fail('应当抛出')
  } catch (error) {
    assert.equal(error.code, 'ABORTED')
  }
  assert.equal(calls, 2)
  console.log('PASS   取消后立即放弃重试')
  passed += 1
})()

console.log(`\n${passed} 项通过`)
