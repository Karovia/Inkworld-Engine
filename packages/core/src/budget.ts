import type { BudgetBucket, BucketUsage, BudgetConfig, DroppedItem, PlannedItem, Summary, Turn } from './types/index.js'

export type Candidate = PlannedItem

export interface AllocationResult {
  selected: PlannedItem[]
  dropped: DroppedItem[]
  usage: Record<BudgetBucket, BucketUsage>
}

/** 近场和摘要按时间从新到旧排列，相同终点的摘要保留输入顺序。 */
export interface History {
  turns: readonly Turn[]
  summaries: readonly Summary[]
}

function fromTurn(turn: Turn, order: number): PlannedItem {
  return {
    source: 'turn', id: turn.id,
    content: turn.speaker === null ? turn.content : `${turn.speaker}：${turn.content}`,
    tokenCount: turn.tokenCount, bucket: 'recent', reason: 'recent', matchedKeys: [],
    position: 'atDepth', depth: order + 1, order, believedByName: null,
  }
}

function fromSummary(summary: Summary, order: number): PlannedItem {
  return {
    source: 'summary', id: summary.id, content: summary.content, tokenCount: summary.tokenCount,
    bucket: 'summary', reason: 'summary', matchedKeys: [], position: 'beforeSummary',
    depth: null, order, believedByName: null,
  }
}

export function allocateBudget(
  candidates: Candidate[],
  budget: BudgetConfig,
  history?: History,
): AllocationResult {
  const { total, shares } = budget
  const usage = {
    hardRules: { limit: Number.POSITIVE_INFINITY, used: 0 },
    recent: { limit: Math.floor(total * shares.recent), used: 0 },
    memory: { limit: Math.floor(total * shares.memory), used: 0 },
    summary: { limit: Math.floor(total * shares.summary), used: 0 },
    lore: { limit: Math.floor(total * shares.lore), used: 0 },
  }

  const selected: PlannedItem[] = []
  const dropped: DroppedItem[] = []
  const optional: Candidate[] = []
  let leftover = budget.total

  // 铁律在分账外，常驻项即使超过分桶也扣减总余额。
  for (const candidate of candidates) {
    if (candidate.bucket !== 'hardRules' && candidate.reason !== 'always') {
      optional.push(candidate)
      continue
    }
    selected.push(candidate)
    usage[candidate.bucket].used += candidate.tokenCount
    if (candidate.bucket !== 'hardRules') leftover -= candidate.tokenCount
  }

  const turns = history?.turns ?? []
  const summaries = history?.summaries ?? []
  // 暂缓的历史只存下标，按 [原文..., 摘要...] 连续编号，避免为超出预算的
  // 数千条原文拼接说话人、分配命中数组或构造完整 PlannedItem。
  const overflow: (Candidate | number)[] = []
  function spend(bucket: BucketUsage, tokens: number, share: boolean): boolean {
    if (!(tokens <= leftover && (share || bucket.used + tokens <= bucket.limit))) return false
    bucket.used += tokens
    leftover -= tokens
    return true
  }
  function consider(candidate: Candidate) {
    if (spend(usage[candidate.bucket], candidate.tokenCount, false)) selected.push(candidate)
    else overflow.push(candidate)
  }

  // 对三条有序序列做稳定归并。同一 order 依次为普通候选、原文、摘要。
  optional.sort((left, right) => left.order - right.order)
  let next = 0
  const size = Math.max(turns.length, summaries.length)
  for (let i = 0; i < size; i++) {
    while (next < optional.length && optional[next]!.order <= i) consider(optional[next++]!)
    if (i < turns.length) {
      const turn = turns[i]!
      if (spend(usage.recent, turn.tokenCount, false)) selected.push(fromTurn(turn, i))
      else overflow.push(i)
    }
    if (i < summaries.length) {
      const summary = summaries[i]!
      if (spend(usage.summary, summary.tokenCount, false)) selected.push(fromSummary(summary, i))
      else overflow.push(turns.length + i)
    }
  }
  while (next < optional.length) consider(optional[next++]!)

  // 各桶剩余额度统一让渡。保持完整淘汰顺序，包括预算用完后的零 token 条目。
  for (const entry of overflow) {
    if (typeof entry !== 'number') {
      const { source, id, tokenCount, bucket } = entry
      if (spend(usage[bucket], tokenCount, true)) selected.push(entry)
      else dropped.push({ source, id, tokenCount, bucket, reason: 'budgetExceeded' })
    } else if (entry < turns.length) {
      const turn = turns[entry]!
      if (spend(usage.recent, turn.tokenCount, true)) selected.push(fromTurn(turn, entry))
      else dropped.push({ source: 'turn', id: turn.id, tokenCount: turn.tokenCount, bucket: 'recent', reason: 'budgetExceeded' })
    } else {
      const order = entry - turns.length
      const summary = summaries[order]!
      if (spend(usage.summary, summary.tokenCount, true)) selected.push(fromSummary(summary, order))
      else dropped.push({ source: 'summary', id: summary.id, tokenCount: summary.tokenCount, bucket: 'summary', reason: 'budgetExceeded' })
    }
  }

  return { selected, dropped, usage }
}
