/**
 * 内置图片编码器（sharp）。
 *
 * 附件压缩原来依赖外部 ffmpeg（~100MB，还要用户自己装）；这里换成随包分发的 sharp：
 *  - 平台预编译二进制（win32-x64 约 19MB），随可运行版一起打包，开箱即用；
 *  - 支持 PNG / JPEG / WebP / AVIF / GIF / TIFF / HEIF 解码，输出 WebP / JPEG / PNG；
 *  - 自动按 EXIF 方向旋转，长边等比缩放到 maxDim，不放大。
 *
 * sharp 装不上时（例如源码版没装依赖）返回 available:false，压缩功能会回退到 ffmpeg。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

let sharp = null
let loadError = ''
try {
  sharp = require('sharp')
} catch (error) {
  sharp = null
  loadError = error?.message ?? String(error)
}

/** 当前可用的内置编码器 */
export const detectImageLib = () => {
  if (!sharp) return { available: false, backend: '', version: '', error: loadError }
  const version = String(sharp.versions?.sharp ?? '')
  return { available: true, backend: 'sharp', version }
}

const SWISS_OPTS = { failOn: 'none', limitInputPixels: 268402689 } // 约 16000x16000，防止解压炸弹

/**
 * 压缩一张图片。
 * @param {Buffer} input 原图字节
 * @param {{maxDim?:number, quality?:number, format?:'webp'|'jpeg', effort?:number}} options
 * @returns {Promise<{data:Buffer, width:number, height:number, mime:string}>}
 */
export const compressImage = async (input, { maxDim = 1920, quality = 80, format = 'webp', effort = 4 } = {}) => {
  if (!sharp) throw new Error('未安装 sharp（内置图片编码器）')
  const meta = await sharp(input, SWISS_OPTS).metadata()
  const width = Number(meta.width) || 0
  const height = Number(meta.height) || 0
  if (!width || !height) throw new Error('无法读取图片尺寸')

  const longSide = Math.max(width, height)
  let pipeline = sharp(input, SWISS_OPTS).rotate()
  if (longSide > maxDim) {
    const scale = maxDim / longSide
    pipeline = pipeline.resize({
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      fit: 'inside',
      withoutEnlargement: true,
    })
  }
  if (format === 'jpeg') {
    // JPEG 没有透明通道：透明区域铺白，避免变黑
    pipeline = pipeline.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true })
  } else {
    pipeline = pipeline.webp({ quality, effort: Math.min(6, Math.max(0, Math.round(effort))) })
  }
  const data = await pipeline.toBuffer()
  if (!data.length) throw new Error('输出为空')
  const outMeta = await sharp(data, SWISS_OPTS).metadata()
  return {
    data,
    width: Number(outMeta.width) || 0,
    height: Number(outMeta.height) || 0,
    mime: format === 'jpeg' ? 'image/jpeg' : 'image/webp',
  }
}