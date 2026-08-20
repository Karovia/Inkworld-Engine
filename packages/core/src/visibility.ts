import type {
  Entity,
  Fact,
  LoreEntry,
  PlayMode,
  Relation,
  SessionState,
  Summary,
  Turn,
} from './types/index.js'

export interface FilterOptions {
  /** 以第几句为「现在」。传历史值即可回看当时的世界状态 */
  atSeq: number
  mode: PlayMode
  /** solo 模式下的视角角色；ensemble 模式忽略 */
  viewpointEntityId: number | null
}

export interface VisibleState {
  entities: Entity[]
  facts: Fact[]
  relations: Relation[]
  lore: LoreEntry[]
  turns: Turn[]
  summaries: Summary[]
}

function isLiveAt<T extends { validFrom: number; validUntil: number | null; enabled: boolean }>(
  entry: T,
  atSeq: number,
): boolean {
  if (!entry.enabled) return false
  if (entry.validFrom > atSeq) return false
  if (entry.validUntil !== null && entry.validUntil <= atSeq) return false
  return true
}

/**
 * ensemble（v1 唯一模式）下不按 believedBy 过滤：一个 AI 分饰多角，
 * 必须知道全部主观认知才能把「被骗的守卫」演对。归属标注在渲染阶段加。
 * 过滤只在 solo 模式启用，那时角色不该知道的事物理上进不了上下文。
 */
function isKnownTo(believedBy: number | null, options: FilterOptions): boolean {
  if (options.mode === 'ensemble') return true
  if (believedBy === null) return true
  return believedBy === options.viewpointEntityId
}

export function filterVisible(state: SessionState, options: FilterOptions): VisibleState {
  const { atSeq } = options

  return {
    entities: state.entities,
    facts: state.facts.filter(
      (fact) => isLiveAt(fact, atSeq) && isKnownTo(fact.believedBy, options),
    ),
    relations: state.relations.filter(
      (relation) => isLiveAt(relation, atSeq) && isKnownTo(relation.believedBy, options),
    ),
    lore: state.lore.filter((entry) => entry.enabled),
    turns: state.turns.filter((turn) => turn.seq <= atSeq),
    summaries: state.summaries.filter((summary) => summary.coversToSeq <= atSeq),
  }
}
