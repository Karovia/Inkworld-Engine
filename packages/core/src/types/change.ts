import type { Entity } from './entity.js'
import type { Fact, Relation } from './memory.js'
import type { Summary } from './summary.js'

export const CHANGE_ACTORS = ['extractor', 'agent', 'human'] as const
/** 排查记忆变错时第一件事是分清病因，见 PRD §8.2 */
export type ChangeActor = (typeof CHANGE_ACTORS)[number]

export type NewEntity = Omit<Entity, 'id'>
export type NewFact = Omit<Fact, 'id'>
export type NewRelation = Omit<Relation, 'id'>
export type NewSummary = Omit<Summary, 'id'>

/**
 * 实体引用。抽取时实体可能尚未入库（还没有 id），
 * 所以变更载荷里不能直接写 entityId，要区分「已存在」与「同批新建」。
 */
export type EntityRef = { kind: 'existing'; id: number } | { kind: 'temp'; tempId: string }

/** 待插入的事实。实体关联用 EntityRef 而非裸 id */
export type FactDraft = Omit<NewFact, 'entityId' | 'believedBy'> & {
  entity: EntityRef
  believedBy: EntityRef | null
}

export type RelationDraft = Omit<
  NewRelation,
  'fromEntityId' | 'toEntityId' | 'believedBy'
> & {
  from: EntityRef
  to: EntityRef
  believedBy: EntityRef | null
}

/**
 * applyExtraction 的输出。内核不写库，只描述该做什么变更；
 * tempId 由 runtime 在插入后解析成真实 id。
 */
export type StateChange =
  | { op: 'insertEntity'; tempId: string; entity: NewEntity }
  | { op: 'insertFact'; tempId: string; fact: FactDraft }
  | { op: 'insertRelation'; tempId: string; relation: RelationDraft }
  | { op: 'supersedeFact'; factId: number; validUntil: number; supersededByTempId: string }
  | {
      op: 'supersedeRelation'
      relationId: number
      validUntil: number
      supersededByTempId: string
    }
  | { op: 'insertSummary'; summary: NewSummary }
  /**
   * 引用校验失败的事实。仍然入库（看板要能看到、人工能放行），
   * 但 enabled=false 且 confidence='low'，永不被注入。见 PRD §9.5
   */
  | { op: 'quarantineFact'; tempId: string; fact: FactDraft; reason: 'quoteNotFound' }
