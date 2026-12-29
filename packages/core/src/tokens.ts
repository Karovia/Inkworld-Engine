import cl100k from 'js-tiktoken/ranks/cl100k_base'
import { countPiece } from './byte-pairs.js'

// 与 js-tiktoken 使用同一份预分词规则。一个匹配项内的 BPE 合并不会跨越匹配边界。
const pieces = new RegExp(cl100k.pat_str, 'gu')

// 只复用确定的计数，不缓存模型输出。限制条目长度和数量，大文本的切片也不驻留。
const counts = new Map<string, number>()
const MAX_ENTRIES = 4096
const MAX_CHARS = 512

function remember(text: string, count: number): void {
  if (counts.size >= MAX_ENTRIES) counts.delete(counts.keys().next().value!)
  counts.set(text, count)
}

/** cl100k_base 精确计数。把用户输入中的特殊标记按普通文本处理。 */
export function countTokens(text: string): number {
  if (!text) return 0
  const known = counts.get(text)
  if (known !== undefined) return known
  let total = 0
  const cacheable = text.length <= MAX_CHARS
  for (const [piece] of text.matchAll(pieces)) {
    let count = counts.get(piece)
    if (count === undefined) {
      count = countPiece(piece)
      if (cacheable) remember(piece, count)
    }
    total += count
  }
  if (cacheable) remember(text, total)
  return total
}
