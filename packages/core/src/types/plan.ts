import type { InjectPosition } from './memory.js'
import type { PlayMode } from './state.js'

export const BUDGET_BUCKETS = ['hardRules', 'recent', 'memory', 'summary', 'lore'] as const
export type BudgetBucket = (typeof BUDGET_BUCKETS)[number]
/** hardRules 不受预算限制，故分账只覆盖其余四档 */
export type ShareableBucket = Exclude<BudgetBucket, 'hardRules'>

export type PlannedSource = 'lore' | 'entity' | 'fact' | 'relation' | 'turn' | 'summary'

export const PLANNED_REASONS = ['hardRule', 'always', 'keyword', 'recent', 'summary'] as const
export type PlannedReason = (typeof PLANNED_REASONS)[number]

export interface PlannedItem {
  source: PlannedSource
  id: number
  content: string
  tokenCount: number
  bucket: BudgetBucket
  reason: PlannedReason
  /** reason 为 keyword 时记录命中了哪些词，便于排查召回 */
  matchedKeys: string[]
  position: InjectPosition
  depth: number | null
  order: number
  /** 非 null 时注入需加归属标注：「守卫认为：…」，见 PRD §6.2 */
  believedByName: string | null
}

export interface DroppedItem {
  source: PlannedSource
  id: number
  tokenCount: number
  bucket: BudgetBucket
  reason: 'budgetExceeded'
}

export interface BucketUsage {
  limit: number
  used: number
}

export const HISTORY_MODES = ['legacy', 'chat', 'prefix'] as const
export type HistoryMode = (typeof HISTORY_MODES)[number]

export interface Message {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** assemble() 的输出。结构化清单而非字符串，见 PRD §6.1 */
export interface ContextPlan {
  atSeq: number
  mode: PlayMode
  viewpointEntityId: number | null
  selected: PlannedItem[]
  /** 因预算不足未进入的条目。禁止静默截断，见 PRD §6.5 */
  dropped: DroppedItem[]
  usage: Record<BudgetBucket, BucketUsage>
  messages: Message[]
}

export interface BudgetConfig {
  total: number
  shares: Record<ShareableBucket, number>
}

/** 默认分账，见 PRD §6.3。recent 份额同时是压缩阈值，见 PRD §5.1 */
export const DEFAULT_BUDGET: BudgetConfig = {
  total: 8000,
  shares: { recent: 0.5, memory: 0.25, summary: 0.15, lore: 0.1 },
}

export interface CompressionPlan {
  shouldCompress: boolean
  reason: 'recentOverBudget' | 'summariesOverThreshold' | 'none'
  /** 要压缩的原文轮次 */
  turnSeqs: number[]
  /** 合并低层摘要时的来源 */
  sourceSummaryIds: number[]
  targetLevel: number
}
