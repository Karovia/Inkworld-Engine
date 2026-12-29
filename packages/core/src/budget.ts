import {
  BUDGET_BUCKETS,
  type BucketUsage,
  type BudgetBucket,
  type BudgetConfig,
  type DroppedItem,
  type PlannedItem,
  type ShareableBucket,
} from './types/index.js'

/** 尚未定夺的候选，形状与入选项一致 */
export type Candidate = PlannedItem

export interface AllocationResult {
  selected: PlannedItem[]
  dropped: DroppedItem[]
  usage: Record<BudgetBucket, BucketUsage>
}

function isMandatory(candidate: Candidate): boolean {
  return candidate.bucket === 'hardRules' || candidate.reason === 'always'
}

function bucketLimit(bucket: BudgetBucket, budget: BudgetConfig): number {
  if (bucket === 'hardRules') return Number.POSITIVE_INFINITY
  return Math.floor(budget.total * budget.shares[bucket as ShareableBucket])
}

function toDropped(candidate: Candidate): DroppedItem {
  return {
    source: candidate.source,
    id: candidate.id,
    tokenCount: candidate.tokenCount,
    bucket: candidate.bucket,
    reason: 'budgetExceeded',
  }
}

export function allocateBudget(
  candidates: Candidate[],
  budget: BudgetConfig,
): AllocationResult {
  const usage = Object.fromEntries(
    BUDGET_BUCKETS.map((bucket) => [bucket, { limit: bucketLimit(bucket, budget), used: 0 }]),
  ) as Record<BudgetBucket, BucketUsage>

  const selected: PlannedItem[] = []
  const overflow: Candidate[] = []
  const optional: Candidate[] = []
  let leftover = budget.total

  // 第一遍：必选池无条件入选，铁律在分账外。常驻超出分桶时也要扣减总余额。
  for (const candidate of candidates) {
    if (!isMandatory(candidate)) {
      optional.push(candidate)
      continue
    }
    selected.push(candidate)
    usage[candidate.bucket].used += candidate.tokenCount
    if (candidate.bucket !== 'hardRules') leftover -= candidate.tokenCount
  }

  // 第二遍：其余条目在本桶额度内按 order 升序入选
  optional.sort((left, right) => left.order - right.order)

  for (const candidate of optional) {
    const bucket = usage[candidate.bucket]
    if (candidate.tokenCount <= leftover && bucket.used + candidate.tokenCount <= bucket.limit) {
      selected.push(candidate)
      bucket.used += candidate.tokenCount
      leftover -= candidate.tokenCount
    } else {
      overflow.push(candidate)
    }
  }

  // 第三遍：把没用满的额度让渡给被丢弃的条目，按 order 升序补。
  // 上限是全局剩余，所以不会无限侵占他人份额。
  const dropped: DroppedItem[] = []

  for (const candidate of overflow) {
    if (candidate.tokenCount <= leftover) {
      selected.push(candidate)
      usage[candidate.bucket].used += candidate.tokenCount
      leftover -= candidate.tokenCount
    } else {
      dropped.push(toDropped(candidate))
    }
  }

  return { selected, dropped, usage }
}
