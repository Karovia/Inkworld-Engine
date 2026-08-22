export const LOG_LEVELS = ['off', 'summary', 'full'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** summary 档要剥掉的字段：体积大、重复度高 */
const HEAVY_FIELDS: Record<string, readonly string[]> = {
  context_assembled: ['messages'],
  model_called: ['prompt'],
}

/**
 * 剥离体积大的载荷字段。注意只剥 messages / prompt 这类原文，
 * 决策数据（selected / dropped / usage）必须保留 ——
 * 它们是排查「AI 怎么忘了」的第一现场。
 */
export function stripHeavyFields(type: string, payload: unknown): unknown {
  const heavy = HEAVY_FIELDS[type]
  if (heavy === undefined || payload === null || typeof payload !== 'object') return payload

  const copy: Record<string, unknown> = { ...(payload as Record<string, unknown>) }
  for (const field of heavy) {
    delete copy[field]
  }
  return copy
}
