/**
 * SSE 帧缓冲：生产者 / 消费者分离，使浏览器断线后能按游标续推。
 *
 * 设计要点（移植自 auth-demo，零依赖实现）：
 *  - 生产者只有一份，独立读上游并写缓冲；浏览器断开只影响消费者，上游继续跑完，
 *    这样重连时不会重发请求，也不会重复计费。
 *  - 每帧带单调递增 id；消费者只发 id > cursor 的帧。
 *  - 控制帧（relay_meta / relay_end）不带 id，避免污染浏览器 lastEventId。
 *  - 缓冲按 TTL + 最大条数回收，孤儿流（无消费者且超时）主动中止。
 *
 * 这是纯内存实现：进程重启会丢失进行中的流。跨实例续推需要换 Redis/SQLite，
 * 但当前单进程部署下，主要价值（网络抖动、切后台、重复计费）已经覆盖。
 */
import { EventEmitter } from 'node:events'
import { config } from './config.mjs'

export const encodeFrame = ({ id, event = 'message', data }) => {
  let text = ''
  if (id !== undefined && id !== null) text += `id: ${String(id).replace(/[\r\n]/g, '')}\n`
  text += `event: ${event}\n`
  for (const line of String(data ?? '').split(/\r?\n/)) text += `data: ${line}\n`
  return `${text}\n`
}

export const encodeComment = (text) => `: ${String(text).replace(/[\r\n]/g, '')}\n\n`

class StreamBuffer {
  constructor() {
    this.streams = new Map()
    this.events = new EventEmitter()
    this.events.setMaxListeners(0)
    this.timer = setInterval(() => this.sweep(), Math.max(1000, config.stream.sweepMs))
    this.timer.unref()
  }

  /** 每条流：{ id, userId, frames, status, errorCode, finishReason, createdAt, updatedAt } */
  create(id, userId) {
    const previous = this.streams.get(id)
    if (previous) return { existing: true, stream: previous }
    const stream = {
      id,
      userId: String(userId),
      frames: [],
      status: 'inflight',
      errorCode: '',
      finishReason: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    this.streams.set(id, stream)
    return { existing: false, stream }
  }

  append(id, frame) {
    const stream = this.streams.get(id)
    if (!stream) return false
    stream.frames.push({ id: stream.frames.length + 1, ...frame })
    stream.updatedAt = Date.now()
    if (stream.frames.length > config.stream.maxFrames) stream.frames.shift()
    this.events.emit(id)
    return true
  }

  finish(id, status, detail = {}) {
    const stream = this.streams.get(id)
    if (!stream) return false
    stream.status = status
    stream.errorCode = detail.errorCode ?? ''
    stream.finishReason = detail.finishReason ?? ''
    stream.updatedAt = Date.now()
    this.events.emit(id)
    return true
  }

  getState(id, userId) {
    const stream = this.streams.get(id)
    if (!stream) return null
    if (userId && stream.userId !== String(userId)) return null
    return {
      id: stream.id,
      userId: stream.userId,
      count: stream.frames.length,
      firstId: stream.frames[0]?.id ?? 1,
      lastId: stream.frames[stream.frames.length - 1]?.id ?? 0,
      status: stream.status,
      errorCode: stream.errorCode,
      finishReason: stream.finishReason,
      createdAt: stream.createdAt,
      updatedAt: stream.updatedAt,
    }
  }

  read(id, after, limit = 500) {
    const stream = this.streams.get(id)
    if (!stream) return null
    return { items: stream.frames.filter((f) => f.id > after).slice(0, limit) }
  }

  /** 等待新帧或状态变化；timeout 后返回 false */
  waitAppend(id, timeoutMs) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.events.off(id, onChange)
        resolve(false)
      }, timeoutMs)
      const onChange = () => {
        clearTimeout(timer)
        this.events.off(id, onChange)
        resolve(true)
      }
      this.events.once(id, onChange)
    })
  }

  remove(id) {
    this.streams.delete(id)
    this.events.emit(id)
  }

  sweep() {
    const now = Date.now()
    for (const [id, stream] of this.streams) {
      if (now - stream.updatedAt > config.stream.ttlMs) this.streams.delete(id)
    }
  }

  stats() {
    return {
      streams: this.streams.size,
      frames: [...this.streams.values()].reduce((sum, s) => sum + s.frames.length, 0),
    }
  }

  close() {
    clearInterval(this.timer)
    this.streams.clear()
  }
}

export const streamBuffer = new StreamBuffer()
