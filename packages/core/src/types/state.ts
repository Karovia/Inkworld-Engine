import type { Entity } from './entity.js'
import type { Fact, Relation } from './memory.js'
import type { LoreEntry } from './lore.js'
import type { Turn } from './turn.js'
import type { Summary } from './summary.js'

export const PLAY_MODES = ['ensemble', 'solo'] as const
/**
 * ensemble = 一个 AI 分饰多角（v1 唯一支持的模式）
 * solo     = 独立演员，按 believedBy 隔离上下文（延后）
 */
export type PlayMode = (typeof PLAY_MODES)[number]

/** 内核四个函数的统一输入。由 runtime 从存储读出后组装 */
export interface SessionState {
  currentSeq: number
  entities: Entity[]
  facts: Fact[]
  relations: Relation[]
  lore: LoreEntry[]
  turns: Turn[]
  summaries: Summary[]
}
