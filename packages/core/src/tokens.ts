import { getEncoding } from 'js-tiktoken'

/**
 * 模块级缓存 encoder。这是纯计算的记忆化，不是 I/O：
 * countTokens 对相同输入恒返回相同结果，满足内核纯度要求。
 */
const encoding = getEncoding('cl100k_base')

export function countTokens(text: string): number {
  if (text === '') return 0
  return encoding.encode(text).length
}
