import type { ContextPlan, DroppedItem } from '@inkworld/core'

/**
 * 场景越长，清单里重复出现的英文属性名越多。仅对引擎自己的大清单作无损列压缩，
 * 每条保留来源、id 和准确 token 数。顺序不变，读取时恢复公开 ContextPlan。
 * 编码值是持久化契约，不得重排。旧存档的对象数组直接透传。
 */
const sources = ['turn', 'summary', 'fact', 'relation', 'lore', 'entity'] as const
const buckets = ['recent', 'summary', 'memory', 'memory', 'lore', 'memory'] as const

export function encodeContext(plan: ContextPlan): unknown {
  if (plan.dropped.length < 32) return plan
  const triples: number[] = []
  for (const item of plan.dropped) {
    const code = sources.indexOf(item.source)
    if (item.reason !== 'budgetExceeded' || item.bucket !== buckets[code]) return plan
    triples.push(code, item.id, item.tokenCount)
  }
  return { ...plan, dropped: { format: 'inkworld.triples.1', triples } }
}

/** 直接用 SQL 读取 log_events 时可调用；正常使用 session.inspect / log.query 自动解码。 */
export function decodeLogPayload(type: string, text: string): unknown {
  const payload = JSON.parse(text)
  if (type !== 'context_assembled' || payload?.dropped?.format !== 'inkworld.triples.1') {
    return payload
  }
  const triples: number[] = payload.dropped.triples
  if (!Array.isArray(triples) || triples.length % 3 !== 0) throw new Error('日志的淘汰清单格式损坏')
  const dropped: DroppedItem[] = []
  for (let i = 0; i < triples.length; i += 3) {
    const code = triples[i]!
    const source = sources[code]
    const bucket = buckets[code]
    if (!source || !bucket) throw new Error('日志中的条目来源无效')
    dropped.push({
      source, id: triples[i + 1]!, tokenCount: triples[i + 2]!, bucket, reason: 'budgetExceeded',
    })
  }
  payload.dropped = dropped
  return payload
}
