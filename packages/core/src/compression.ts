import type { BudgetConfig, CompressionPlan, SessionState, Summary } from './types/index.js'

export interface CompressionConfig {
  budget: BudgetConfig
  /** 同层摘要累积到这个数量就合并成上一层 */
  summariesPerLevel: number
}

function idle(): CompressionPlan {
  return {
    shouldCompress: false, reason: 'none', turnSeqs: [], sourceSummaryIds: [], targetLevel: 1,
  }
}

/** 近场额度。与 assemble 的 recent 桶共用同一个数，见 PRD §5.1 */
function recentLimit(budget: BudgetConfig): number {
  return Math.floor(budget.total * budget.shares.recent)
}

function coveredThrough(summaries: Summary[]): number {
  return summaries.reduce((furthest, summary) => Math.max(furthest, summary.coversToSeq), 0)
}

function unmergedAtLevel(summaries: Summary[], level: number): Summary[] {
  const alreadyMerged = new Set<number>()
  for (const summary of summaries) {
    if (summary.level > level) {
      for (const id of summary.sourceSummaryIds) alreadyMerged.add(id)
    }
  }
  return summaries
    .filter((summary) => summary.level === level && !alreadyMerged.has(summary.id))
    .sort((left, right) => left.coversFromSeq - right.coversFromSeq)
}

export function planCompression(
  state: SessionState,
  config: CompressionConfig,
): CompressionPlan {
  // 优先处理分层合并：同层摘要堆积比近场超标更划算先解决
  const level1 = unmergedAtLevel(state.summaries, 1)
  if (level1.length >= config.summariesPerLevel) {
    return {
      shouldCompress: true,
      reason: 'summariesOverThreshold',
      turnSeqs: [],
      sourceSummaryIds: level1.map((summary) => summary.id),
      targetLevel: 2,
    }
  }

  const boundary = coveredThrough(state.summaries)
  const uncovered = state.turns
    .filter((turn) => turn.seq > boundary)
    .sort((left, right) => left.seq - right.seq)

  const limit = recentLimit(config.budget)
  let total = uncovered.reduce((sum, turn) => sum + turn.tokenCount, 0)
  if (total <= limit) return idle()

  // 从最老的往后压，压到剩余部分落回额度内
  const toCompress: number[] = []
  for (const turn of uncovered) {
    if (total <= limit) break
    toCompress.push(turn.seq)
    total -= turn.tokenCount
  }

  return {
    shouldCompress: true,
    reason: 'recentOverBudget',
    turnSeqs: toCompress,
    sourceSummaryIds: [],
    targetLevel: 1,
  }
}
