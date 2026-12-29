import type { BudgetConfig, CompressionPlan, SessionState, Summary } from './types/index.js'
import { InkWorldError } from './errors.js'

export interface CompressionConfig {
  budget: BudgetConfig
  /** 同层摘要累积到这个数量就合并成上一层 */
  summariesPerLevel: number
  /** 溢出后保留的未摘要原文占近场额度的比例。默认 1，按需压缩。 */
  compressionTargetRatio?: number
}

function idle(): CompressionPlan {
  return {
    shouldCompress: false, reason: 'none', turnSeqs: [], sourceSummaryIds: [], targetLevel: 1,
  }
}

/** 触发点与 recent 桶一致。独立目标让一次摘要为后续若干轮预留空间。 */
export function compressionLimits(budget: BudgetConfig, ratio = 1) {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
    throw new InkWorldError('compressionTargetRatio 必须大于 0 且不超过 1。', 'INVALID_OPTIONS')
  }
  const limit = Math.floor(budget.total * budget.shares.recent)
  return { limit, target: Math.floor(limit * ratio) }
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
  const { limit, target } = compressionLimits(config.budget, config.compressionTargetRatio)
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

  let total = uncovered.reduce((sum, turn) => sum + turn.tokenCount, 0)
  if (total <= limit) return idle()

  // 只改变摘要覆盖边界。原始对话仍完整保留。
  const toCompress: number[] = []
  for (const turn of uncovered) {
    if (total <= target) break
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
