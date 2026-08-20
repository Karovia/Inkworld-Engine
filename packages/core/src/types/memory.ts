export const INJECT_POSITIONS = [
  'systemTop',
  'afterCharacter',
  'beforeSummary',
  'atDepth',
] as const
export type InjectPosition = (typeof INJECT_POSITIONS)[number]

export const CONFIDENCE_LEVELS = ['high', 'low'] as const
export type Confidence = (typeof CONFIDENCE_LEVELS)[number]

/** 注入控制。照搬 SillyTavern lorebook 的最小子集，见 PRD §4.7 */
export interface InjectControl {
  /** 触发词，提到才召回 */
  keys: string[]
  /** 常驻，每轮必给（= 钉住） */
  always: boolean
  position: InjectPosition
  /** position 为 atDepth 时生效：贴到倒数第几条消息 */
  depth: number | null
  /** 预算不足时谁先被砍，数字越小越先注入 */
  order: number
  /** 软关闭，不删只停用 */
  enabled: boolean
}

/** 时序。照搬 Graphiti：旧事实不删除，只标记被取代，见 PRD §5.3 */
export interface Temporal {
  validFrom: number
  /** null = 当前仍成立 */
  validUntil: number | null
  supersededBy: number | null
}

export interface Provenance {
  sourceTurn: number | null
  /** 抽取时引用的原文片段，用于校验幻觉，见 PRD §9.5 */
  sourceQuote: string | null
  confidence: Confidence
}

export interface Fact extends InjectControl, Temporal, Provenance {
  id: number
  entityId: number
  content: string
  /** null = 客观事实；有值 = 只是这个角色这么认为，见 PRD §4.4 */
  believedBy: number | null
}

export interface Relation extends InjectControl, Temporal, Provenance {
  id: number
  fromEntityId: number
  toEntityId: number
  /** 关系类型，自由字符串，如 trusts / owes / knowsSecretOf */
  kind: string
  content: string
  believedBy: number | null
}
