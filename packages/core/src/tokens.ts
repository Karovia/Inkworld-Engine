import { getEncoding, type Tiktoken } from 'js-tiktoken'

/**
 * 首次调用时构造 encoder 并缓存。构造是纯内存计算（词表内联在包里，无文件无网络），
 * 故 countTokens 对相同输入恒返回相同结果，满足内核纯度要求。
 *
 * 之所以惰性而非模块级急切构造：`getEncoding('cl100k_base')` 实测约 133ms、
 * 堆增长约 64MB。index.ts re-export 了本模块，急切构造会让任何 import
 * @inkworld/core 的进程在加载时就付掉这笔代价，哪怕一个 token 都不数。
 */
let encoding: Tiktoken | undefined

export function countTokens(text: string): number {
  if (text === '') return 0
  encoding ??= getEncoding('cl100k_base')
  return encoding.encode(text).length
}
