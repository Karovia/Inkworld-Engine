import cl100k from 'js-tiktoken/ranks/cl100k_base'

// 只需要 token 数，不构造 token 数组和反向解码表。用每个字符对应一个字节的
// 字符串作键，避免在每次查表时拼接十进制字节序列。词表按需解包一次。
const utf8 = new TextEncoder()
let ranks: Map<string, number> | undefined

function loadRanks(): Map<string, number> {
  const result = new Map<string, number>()
  for (const line of cl100k.bpe_ranks.split('\n')) {
    if (!line) continue
    const [, offset, ...tokens] = line.split(' ')
    let rank = Number(offset)
    for (const token of tokens) result.set(atob(token), rank++)
  }
  return result
}

function byteString(piece: string): string {
  const bytes = utf8.encode(piece)
  let result = ''
  // 避免长段无标点原文超过 JS 函数的参数个数上限。
  for (let i = 0; i < bytes.length; i += 8192) {
    result += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return result
}

// 合并队列是最小堆：低 rank 优先，同 rank 取最左。无需每合并一次就重扫全部相邻对。
function push(heap: number[], key: number): void {
  let index = heap.length
  while (index > 0) {
    const parent = (index - 1) >>> 1
    if (heap[parent]! <= key) break
    heap[index] = heap[parent]!
    index = parent
  }
  heap[index] = key
}

function pop(heap: number[]): number {
  const first = heap[0]!
  const last = heap.pop()!
  if (heap.length === 0) return first
  let index = 0
  while (2 * index + 1 < heap.length) {
    let child = 2 * index + 1
    if (child + 1 < heap.length && heap[child + 1]! < heap[child]!) child++
    if (heap[child]! >= last) break
    heap[index] = heap[child]!
    index = child
  }
  heap[index] = last
  return first
}

export function countPiece(piece: string): number {
  if (piece.length === 1 && piece.charCodeAt(0) < 128) return 1
  const bytes = byteString(piece)
  const vocabulary = ranks ??= loadRanks()
  if (vocabulary.has(bytes)) return 1
  const length = bytes.length
  if (length === 2) return 2

  // 双向链表由仍有效 token 的起始字节位置索引，length 是末尾哨兵。
  const next = new Int32Array(length + 1)
  const prev = new Int32Array(length + 1)
  const heap: number[] = []
  function enqueue(left: number): void {
    const right = next[left]!
    if (right === length) return
    const rank = vocabulary.get(bytes.slice(left, next[right]))
    // cl100k rank < 2^17，JS 字符串长度 < 2^31，打包后仍是精确整数。
    if (rank !== undefined) push(heap, rank * length + left)
  }

  for (let i = length - 1; i >= 0; i--) {
    next[i] = i + 1
    prev[i + 1] = i
    enqueue(i)
  }
  let count = length
  while (heap.length > 0) {
    const key = pop(heap)
    const left = key % length
    const right = next[left]!
    if (right < 0 || right === length) continue
    const end = next[right]!
    // 邻居被吞并后，旧的队列项会失效。rank 唯一标识字节串。
    if (vocabulary.get(bytes.slice(left, end)) !== Math.floor(key / length)) continue
    next[left] = end
    prev[end] = left
    next[right] = -1
    count--
    if (left > 0) enqueue(prev[left]!)
    enqueue(left)
  }
  return count
}
