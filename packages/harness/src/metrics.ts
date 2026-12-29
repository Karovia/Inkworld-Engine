import type { DatabaseSync } from 'node:sqlite'
import { assemble, DEFAULT_BUDGET, type BudgetConfig } from '@inkworld/core'
import { decodeLogPayload, loadSessionState } from '@inkworld/runtime'
import type { GoldenCase } from './golden.js'

export interface QualityMetrics {
  /** 同一实体同一语义键上，未失效事实超过一条的对数。红线：0 */
  unresolvedConflicts: number
  /** sourceTurn 非空但原文里找不到对应轮次的条数。红线：0 */
  brokenProvenance: number
  /** 黄金用例命中率。红线：1 */
  goldenHitRate: number
  /** 被砍名单里出现 always 条目或铁律的次数。红线：0 */
  droppedAlways: number
  /** 没命中的黄金用例名，排查用 */
  missedCases: string[]
}

/** 语义键 = 冒号前的部分。「左臂：骨裂」与「左臂：痊愈」是同一语义键的两个值 */
function semanticKey(content: string): string {
  const separator = content.indexOf('：')
  return separator === -1 ? content : content.slice(0, separator)
}

export function measureQuality(
  db: DatabaseSync,
  sessionId: number,
  goldenCases: GoldenCase[],
): QualityMetrics {
  const state = loadSessionState(db, sessionId)

  // 指标 1：未消解矛盾。只看仍然生效（validUntil 为 null 且未被停用？—— enabled=false
  // 的隔离条目不参与注入，但看板上仍是「活着的记录」，一并计入语义键分组）
  const liveByKey = new Map<string, number>()
  for (const fact of state.facts) {
    if (fact.validUntil !== null) continue
    const key = `${fact.entityId}::${semanticKey(fact.content)}`
    liveByKey.set(key, (liveByKey.get(key) ?? 0) + 1)
  }
  let unresolvedConflicts = 0
  for (const count of liveByKey.values()) {
    if (count > 1) unresolvedConflicts += count - 1
  }

  // 指标 2：溯源断裂
  const seqSet = new Set(state.turns.map((turn) => turn.seq))
  let brokenProvenance = 0
  for (const fact of state.facts) {
    if (fact.sourceTurn !== null && !seqSet.has(fact.sourceTurn)) brokenProvenance += 1
  }
  for (const relation of state.relations) {
    if (relation.sourceTurn !== null && !seqSet.has(relation.sourceTurn)) brokenProvenance += 1
  }

  // 指标 3：黄金用例命中率
  const sessionRow = db
    .prepare('SELECT budget_total, budget_shares, scan_depth FROM sessions WHERE id = ?')
    .get(sessionId) as { budget_total: number; budget_shares: string; scan_depth: number } | undefined
  const budget: BudgetConfig =
    sessionRow === undefined
      ? DEFAULT_BUDGET
      : {
          total: sessionRow.budget_total,
          shares: JSON.parse(sessionRow.budget_shares) as BudgetConfig['shares'],
        }
  const scanDepth = sessionRow?.scan_depth ?? 3

  const missedCases: string[] = []
  for (const goldenCase of goldenCases) {
    const plan = assemble(state, goldenCase.input, {
      atSeq: goldenCase.atSeq,
      mode: 'ensemble',
      viewpointEntityId: null,
      budget,
      scanDepth,
    })
    const allRecalled = goldenCase.mustRecall.every((expected) =>
      plan.selected.some(
        (item) =>
          item.source === expected.source &&
          (item.content === expected.content || item.content.includes(expected.content)),
      ),
    )
    if (!allRecalled) missedCases.push(goldenCase.name)
  }
  const goldenHitRate =
    goldenCases.length === 0 ? 1 : (goldenCases.length - missedCases.length) / goldenCases.length

  // 指标 4：被砍名单里不许出现 always 条目或铁律
  let droppedAlways = 0
  const payloadRows = db
    .prepare(
      `SELECT payload FROM log_events WHERE session_id = ? AND type = 'context_assembled'`,
    )
    .iterate(sessionId) as Iterable<{ payload: string }>
  for (const row of payloadRows) {
    const payload = decodeLogPayload('context_assembled', row.payload) as {
      dropped?: { reason?: string; bucket?: string }[]
    }
    for (const dropped of payload.dropped ?? []) {
      if (dropped.reason === 'always' || dropped.bucket === 'hardRules') droppedAlways += 1
    }
  }

  return { unresolvedConflicts, brokenProvenance, goldenHitRate, droppedAlways, missedCases }
}
