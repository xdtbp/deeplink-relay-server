/**
 * 上游韧性与熔断（移植自 auth-demo，改用零依赖 ESM 实现）。
 *
 * 状态机：closed →（滑动窗口内可重试失败达阈值）→ open →（冷却到期）→ half-open
 *        →（单探针成功）→ closed /（探针失败）→ open
 *
 * 关键约束：
 *  - 只有「可重试类」失败计入窗口：超时、连接错误、5xx、429；
 *    上游 4xx 是请求自身的问题，不熔断，否则一个坏请求就能打开整个上游。
 *  - 重试只允许发生在拿到任何响应字节之前；一旦开始下发内容，重发会造成
 *    重复内容和重复计费，那种情况只能靠断点续推（见 stream-buffer.mjs）。
 */
import { config } from './config.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export class CircuitBreaker {
  constructor(options = {}) {
    this.failureThreshold = options.failureThreshold ?? 5
    this.windowMs = options.windowMs ?? 60_000
    this.cooldownMs = options.cooldownMs ?? 30_000
    this.state = 'closed'
    this.failures = []
    this.openedAt = 0
    this.probing = false
    this.metrics = { passed: 0, rejected: 0, failures: 0, opened: 0, recovered: 0 }
  }

  allow() {
    if (this.state === 'closed') return true
    if (this.state === 'open') {
      if (Date.now() - this.openedAt >= this.cooldownMs) {
        this.state = 'half-open'
        this.probing = false
      } else {
        this.metrics.rejected += 1
        return false
      }
    }
    if (this.probing) {
      this.metrics.rejected += 1
      return false
    }
    this.probing = true
    return true
  }

  recordSuccess() {
    if (this.state === 'half-open') {
      this.state = 'closed'
      this.failures = []
      this.probing = false
      this.metrics.recovered += 1
    }
    this.metrics.passed += 1
  }

  recordFailure(error) {
    void error
    const now = Date.now()
    this.failures.push(now)
    this.metrics.failures += 1
    while (this.failures.length && this.failures[0] < now - this.windowMs) this.failures.shift()
    if (this.state === 'half-open' || (this.state === 'closed' && this.failures.length >= this.failureThreshold)) {
      this.state = 'open'
      this.openedAt = now
      this.probing = false
      this.metrics.opened += 1
    }
  }

  snapshot() {
    return {
      state: this.state,
      windowFailures: this.failures.length,
      ...this.metrics,
    }
  }
}

/** 按上游地址维护独立熔断器，避免一个坏上游拖垮其他上游 */
const breakers = new Map()

export const breakerFor = (upstreamId) => {
  const key = String(upstreamId ?? 'env')
  let breaker = breakers.get(key)
  if (!breaker) {
    breaker = new CircuitBreaker({
      failureThreshold: config.breaker.failureThreshold,
      windowMs: config.breaker.windowMs,
      cooldownMs: config.breaker.cooldownMs,
    })
    breakers.set(key, breaker)
  }
  return breaker
}


/** 上游错误是否值得重试 / 计入熔断 */
export const isRetryableUpstreamError = (error) => {
  if (!error) return false
  if (error.code === 'ABORTED' || error.name === 'AbortError') return false
  if (error.retryable === true) return true
  const status = Number(error.status)
  return status === 429 || status >= 500
}

/**
 * 指数退避 + 抖动重试。只在「尚未产出任何字节」时调用。
 * shouldAbort 返回 true 时立刻放弃（客户端断开 / 服务退出）。
 */
export async function withRetry(task, options = {}) {
  const maxAttempts = options.maxAttempts ?? config.breaker.maxAttempts
  const base = options.baseBackoffMs ?? config.breaker.baseBackoffMs
  const cap = options.maxBackoffMs ?? config.breaker.maxBackoffMs
  let lastError
  for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
    if (options.shouldAbort?.()) {
      const error = new Error('aborted before upstream attempt')
      error.code = 'ABORTED'
      throw error
    }
    try {
      return await task(attempt)
    } catch (error) {
      lastError = error
      if (!isRetryableUpstreamError(error) || attempt === maxAttempts) throw error
      const backoff = Math.min(cap, base * 2 ** attempt)
      const delay = Math.round(backoff / 2 + Math.random() * (backoff / 2))
      options.onRetry?.(attempt + 1, delay, error)
      await sleep(delay)
    }
  }
  throw lastError
}
