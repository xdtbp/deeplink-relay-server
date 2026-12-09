/**
 * 会话标题清洗。
 *
 * DeepSeek 网页对「通过 API 创建、没有界面上下文」的会话，会自动生成这种标题：
 *   `2026-12-06,星期日,,Web,中文\n\n你是谁\n\n我是`
 * 开头是「日期,星期,平台,语言」元信息，后面把首条消息的开头也拼了进来。
 *
 * 这类标题直接展示又长又怪，但它确实是「网页生成的」，所以不该改成首句兜底，
 * 而是把元信息前缀和多余分段剥掉，保留网页给出的内容部分。
 */

const isMetaSegment = (part) => {
  const value = String(part ?? '').trim()
  if (!value) return true
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(value)) return true
  if (/^星期[一二三四五六日天]$/.test(value)) return true
  if (/^(web|网页|app|ios|android|windows|mac|手机|电脑)$/i.test(value)) return true
  if (/^(中文|english|日本語|한국어)$/i.test(value)) return true
  return false
}

const stripLanguage = (text) =>
  String(text ?? '').replace(/^(中文|English|日本語|한국어)\s+/i, '').trim()

const META_LINE = /^\s*\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s*[,，]/

/** 单行里剥掉「日期,星期,,Web,中文」这类段，返回剩余内容 */
const stripMetaLine = (line) => {
  const parts = String(line).split(/[,，]/).map((s) => s.trim()).filter(Boolean)
  if (!parts.length) return ''
  const rest = parts
    .filter((part) => !isMetaSegment(part))
    .map(stripLanguage)
    .filter(Boolean)
  return rest.join(' ')
}

export const cleanSessionTitle = (raw, fallback = '') => {
  const text = String(raw ?? '').replace(/\r/g, '').trim()
  if (!text) return fallback

  // 先按空行分段：元信息、首条消息、后续内容通常各占一段
  const blocks = text.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)
  if (!blocks.length) return fallback

  let content = ''
  let cleaned = false
  for (const block of blocks) {
    if (META_LINE.test(block)) {
      // 整段只有元信息就丢掉；元信息与内容在同一行则剥前缀后继续用
      cleaned = true
      const rest = stripMetaLine(block.split('\n')[0])
      if (rest) { content = rest; break }
      continue
    }
    content = block.split('\n')[0].trim()
    break
  }

  if (!content && cleaned) content = stripMetaLine(text.split('\n')[0])
  if (!content) return fallback

  // 只有清洗过的标题才做「首条消息 + 回复开头」的截断；正常标题保持原样
  if (cleaned) {
    const first = content.split(/\s+/)[0]
    if (first && first.length >= 2) content = first
  }

  return content.slice(0, 60)
}
