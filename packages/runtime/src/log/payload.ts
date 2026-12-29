import { deflateSync, inflateSync } from 'node:zlib'
import { InkWorldError, type ContextPlan, type DroppedItem } from '@inkworld/core'

// 这些编号是持久化契约，旧存档的编号不能重排。
const sources = ['turn', 'summary', 'fact', 'relation', 'lore', 'entity'] as const
const buckets = ['recent', 'summary', 'memory', 'memory', 'lore', 'memory'] as const
const triplesFormat = 'inkworld.triples.1'
const traceFormat = 'inkworld.trace.1'
const maxBytes = 4 * 1024 * 1024
const maxDropped = 131_072

function invalid(): never {
  throw new InkWorldError('上下文日志损坏或超过编码限制。', 'INVALID_LOG_PAYLOAD')
}

/**
 * v2 将淘汰清单表示成 [来源, id, token 数]。v3 对大清单按来源分别记录 id 增量，
 * 再与入选项一起无损压缩。messages 留在外层，保留窗口仍可用 json_remove 精确剥离。
 */
export function encodeContext(plan: ContextPlan, version: 2 | 3 = 3): unknown {
  const size = plan.dropped.length
  if (size < 32) return plan
  const pack = version === 3 && size >= 64 && size <= maxDropped
  const ids = [0, 0, 0, 0, 0, 0]
  const triples: number[] = []
  for (const item of plan.dropped) {
    const code = sources.indexOf(item.source)
    if (code < 0 || item.reason !== 'budgetExceeded' || item.bucket !== buckets[code] ||
        !Number.isSafeInteger(item.id) || item.id < 0 ||
        !Number.isSafeInteger(item.tokenCount) || item.tokenCount < 0) return plan
    triples.push(code, pack ? item.id - ids[code]! : item.id, item.tokenCount)
    ids[code] = item.id
  }
  if (!pack) return { ...plan, dropped: { format: triplesFormat, triples } }
  try {
    const raw = Buffer.from(JSON.stringify([plan.selected, triples]))
    if (raw.byteLength <= maxBytes) {
      const data = deflateSync(raw, { level: 1 }).toString('base64')
      if (data.length < raw.byteLength) {
        return { ...plan, selected: null, dropped: { format: traceFormat, data } }
      }
    }
  } catch {
    // 编码只是空间优化。失败时仍可按 v2 保留整份计划。
  }
  return encodeContext(plan, 2)
}

function unpack(data: unknown): [unknown[], number[]] {
  if (typeof data !== 'string' || data.length > maxBytes) invalid()
  try {
    const input = Buffer.from(data, 'base64')
    if (input.toString('base64') !== data) invalid()
    const raw = inflateSync(input, { maxOutputLength: maxBytes })
    const decoded: unknown = JSON.parse(raw.toString('utf8'))
    if (Array.isArray(decoded) && decoded.length === 2 &&
        Array.isArray(decoded[0]) && Array.isArray(decoded[1]) && decoded[1].length <= maxDropped * 3) {
      return [decoded[0], decoded[1]]
    }
  } catch {
    // 不把内部解码异常或存档片段带入公开错误。
  }
  return invalid()
}

/** 使用原始 SQL 读取 log_events 时可以调用。inspect 与 log.query 自动解码三代记录。 */
export function decodeLogPayload(type: string, text: string): unknown {
  const payload = JSON.parse(text)
  if (type !== 'context_assembled') return payload
  const format = payload?.dropped?.format
  if (format !== traceFormat && format !== triplesFormat) return payload
  const packed = format === traceFormat
  let triples: number[]
  if (packed) {
    if (payload.selected !== null) invalid()
    const [selected, deltas] = unpack(payload.dropped.data)
    payload.selected = selected
    triples = deltas
  } else {
    triples = payload.dropped.triples
  }
  if (!Array.isArray(triples) || triples.length % 3 !== 0) invalid()
  const ids = [0, 0, 0, 0, 0, 0]
  const dropped: DroppedItem[] = []
  for (let i = 0; i < triples.length; i += 3) {
    const code = triples[i]!
    const change = triples[i + 1]!
    const tokenCount = triples[i + 2]!
    if (!Number.isSafeInteger(code) || !Number.isSafeInteger(change) ||
        !Number.isSafeInteger(tokenCount) || tokenCount < 0) invalid()
    const source = sources[code]
    const bucket = buckets[code]
    const id = change + (packed ? ids[code]! : 0)
    if (!source || !bucket || !Number.isSafeInteger(id) || id < 0) invalid()
    ids[code] = id
    dropped.push({ source, id, tokenCount, bucket, reason: 'budgetExceeded' })
  }
  payload.dropped = dropped
  return payload
}

/** 仅对独立的 v2 兼容副本重新编码。旧记录和其他事件不改动。 */
export function asV2Context(text: string): string | undefined {
  if (JSON.parse(text)?.dropped?.format !== traceFormat) return
  const decoded = decodeLogPayload('context_assembled', text) as ContextPlan
  return JSON.stringify(encodeContext(decoded, 2))
}
