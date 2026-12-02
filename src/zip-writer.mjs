/**
 * 极简流式 ZIP 写入器（store / deflate），零依赖。
 *
 * 为什么不用现成库：导出 1000+ 会话、几百张图片，整包放内存会直接吃掉几百 MB；
 * 这里每个条目边读边写，data descriptor 记录 CRC 与大小，内存只跟单条大小相关。
 *
 * 限制：不支持 zip64（单文件 / 整包 < 4GB），本项目单文件上限 64MB，足够。
 */
import { createDeflateRaw } from 'node:zlib'
import { Transform } from 'node:stream'
import { once } from 'node:events'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export const crc32 = (buf, seed = 0) => {
  let crc = (seed ^ 0xffffffff) >>> 0
  for (let i = 0; i < buf.length; i += 1) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

const dosTime = (date) => {
  const d = date instanceof Date ? date : new Date(date ?? Date.now())
  const year = Math.max(1980, d.getFullYear())
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  }
}

const u16 = (value) => {
  const buf = Buffer.allocUnsafe(2)
  buf.writeUInt16LE(value & 0xffff)
  return buf
}
const u32 = (value) => {
  const buf = Buffer.allocUnsafe(4)
  buf.writeUInt32LE(value >>> 0)
  return buf
}

const localHeader = (name, method, time, date) => {
  const nameBuf = Buffer.from(name, 'utf8')
  return Buffer.concat([
    u32(0x04034b50),
    u16(20),
    u16(0x0808), // 使用 data descriptor + UTF-8 文件名
    u16(method),
    u16(time),
    u16(date),
    u32(0), // crc 稍后写入 descriptor
    u32(0),
    u32(0),
    u16(nameBuf.length),
    u16(0),
    nameBuf,
  ])
}

const dataDescriptor = (crc, compSize, rawSize) =>
  Buffer.concat([u32(0x08074b50), u32(crc), u32(compSize), u32(rawSize)])

const centralHeader = (entry, time, date) => {
  const nameBuf = Buffer.from(entry.name, 'utf8')
  return Buffer.concat([
    u32(0x02014b50),
    u16(20),
    u16(20),
    u16(0x0808),
    u16(entry.method),
    u16(time),
    u16(date),
    u32(entry.crc),
    u32(entry.compSize),
    u32(entry.rawSize),
    u16(nameBuf.length),
    u16(0), // extra
    u16(0), // comment
    u16(0), // disk start
    u16(0), // internal attrs
    u32(0), // external attrs
    u32(entry.offset),
    nameBuf,
  ])
}

export class ZipWriter {
  constructor(stream) {
    this.out = stream
    this.offset = 0
    this.entries = []
    this.closed = false
  }

  async #write(buf) {
    if (this.closed) throw new Error('客户端已断开')
    if (!this.out.write(buf)) await once(this.out, 'drain')
    this.offset += buf.length
  }

  async #startEntry(name, method, mtime) {
    const stamp = dosTime(mtime)
    const offset = this.offset
    await this.#write(localHeader(name, method, stamp.time, stamp.date))
    return { name, method, offset, time: stamp.time, date: stamp.date, crc: 0, compSize: 0, rawSize: 0 }
  }

  /** 写入内存中的条目（JSON 等） */
  async addBuffer(name, data, { compress = true, mtime = new Date() } = {}) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
    const crc = crc32(raw)
    const body = compress ? await new Promise((resolve, reject) => {
      const deflate = createDeflateRaw({ level: 6 })
      const chunks = []
      deflate.on('data', (chunk) => chunks.push(chunk))
      deflate.on('end', () => resolve(Buffer.concat(chunks)))
      deflate.on('error', reject)
      deflate.end(raw)
    }) : raw
    const entry = await this.#startEntry(name, compress ? 8 : 0, mtime)
    await this.#write(body)
    await this.#write(dataDescriptor(crc, body.length, raw.length))
    this.entries.push({ ...entry, crc, compSize: body.length, rawSize: raw.length })
  }

  /** 写入流式条目（附件原件），边读边算 CRC，避免整文件进内存 */
  async addStream(name, readable, { compress = false, mtime = new Date(), size = 0 } = {}) {
    const method = compress ? 8 : 0
    const entry = await this.#startEntry(name, method, mtime)
    let crc = 0
    let rawSize = 0
    let compSize = 0

    const meter = new Transform({
      transform(chunk, _enc, callback) {
        crc = crc32(chunk, crc)
        rawSize += chunk.length
        callback(null, chunk)
      },
    })
    const deflate = compress ? createDeflateRaw({ level: 6 }) : null
    readable.on('error', (error) => meter.destroy(error))
    readable.pipe(meter)
    const source = deflate ? meter.pipe(deflate) : meter

    for await (const chunk of source) {
      compSize += chunk.length
      await this.#write(chunk)
    }
    await this.#write(dataDescriptor(crc, compSize, rawSize))
    this.entries.push({ ...entry, crc, compSize, rawSize })
  }

  /** 写中央目录并结束；返回条目数与总字节数 */
  async end() {
    const start = this.offset
    for (const entry of this.entries) await this.#write(centralHeader(entry, entry.time, entry.date))
    const cdSize = this.offset - start
    await this.#write(
      Buffer.concat([
        u32(0x06054b50),
        u16(0),
        u16(0),
        u16(this.entries.length),
        u16(this.entries.length),
        u32(cdSize),
        u32(start),
        u16(0),
      ])
    )
    this.closed = true
    this.out.end()
    return { entries: this.entries.length, bytes: this.offset }
  }
}
