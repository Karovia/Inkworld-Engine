import { countTokens } from './tokens.js'
import type {
  EntityRef,
  FactDraft,
  RelationDraft,
  SessionState,
  StateChange,
} from './types/index.js'

export interface ExtractedFact {
  entityName: string
  content: string
  keys: string[]
  believedByName: string | null
  sourceTurn: number
  /** 必须是原文里真实存在的片段，否则视为幻觉 */
  sourceQuote: string
  supersedesFactId: number | null
}

export interface ExtractedRelation {
  fromEntityName: string
  toEntityName: string
  kind: string
  content: string
  keys: string[]
  believedByName: string | null
  sourceTurn: number
  sourceQuote: string
  supersedesRelationId: number | null
}

export interface ExtractedSummary {
  level: number
  coversFromSeq: number
  coversToSeq: number
  content: string
  sourceSummaryIds: number[]
  tokenCount: number
}

export interface Extraction {
  summary: ExtractedSummary | null
  facts: ExtractedFact[]
  relations: ExtractedRelation[]
}

/** 实体解析器。已有实体返回 existing，未知实体登记为待建并返回 temp */
class EntityResolver {
  private readonly existing: Map<string, number>
  private readonly pending = new Map<string, EntityRef>()
  private readonly creations: StateChange[] = []

  constructor(state: SessionState) {
    this.existing = new Map(state.entities.map((entity) => [entity.name, entity.id]))
  }

  resolve(name: string): EntityRef {
    const found = this.existing.get(name)
    if (found !== undefined) return { kind: 'existing', id: found }

    const already = this.pending.get(name)
    if (already !== undefined) return already

    const tempId = `entity:${name}`
    const reference: EntityRef = { kind: 'temp', tempId }
    this.pending.set(name, reference)
    this.creations.push({
      op: 'insertEntity',
      tempId,
      entity: {
        name,
        kind: 'person',
        aliases: [],
        description: null,
        pinned: false,
      },
    })
    return reference
  }

  resolveOptional(name: string | null): EntityRef | null {
    return name === null ? null : this.resolve(name)
  }

  takeCreations(): StateChange[] {
    return this.creations
  }
}

/**
 * 引用校验：抽取器声称的原文片段必须真的出现在它指定的那一轮里。
 * 便宜、确定、无需再调一次模型。见 PRD §9.5
 */
function quoteExists(state: SessionState, sourceTurn: number, sourceQuote: string): boolean {
  const turn = state.turns.find((candidate) => candidate.seq === sourceTurn)
  if (turn === undefined) return false
  if (sourceQuote.trim() === '') return false
  return turn.content.includes(sourceQuote)
}

function draftFact(
  extracted: ExtractedFact,
  resolver: EntityResolver,
  atSeq: number,
  trusted: boolean,
): FactDraft {
  return {
    entity: resolver.resolve(extracted.entityName),
    content: extracted.content,
    believedBy: resolver.resolveOptional(extracted.believedByName),
    keys: extracted.keys,
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: trusted,
    validFrom: atSeq,
    validUntil: null,
    supersededBy: null,
    sourceTurn: extracted.sourceTurn,
    sourceQuote: extracted.sourceQuote,
    confidence: trusted ? 'high' : 'low',
  }
}

function draftRelation(
  extracted: ExtractedRelation,
  resolver: EntityResolver,
  atSeq: number,
): RelationDraft {
  return {
    from: resolver.resolve(extracted.fromEntityName),
    to: resolver.resolve(extracted.toEntityName),
    kind: extracted.kind,
    content: extracted.content,
    believedBy: resolver.resolveOptional(extracted.believedByName),
    keys: extracted.keys,
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: atSeq,
    validUntil: null,
    supersededBy: null,
    sourceTurn: extracted.sourceTurn,
    sourceQuote: extracted.sourceQuote,
    confidence: 'high',
  }
}

export function applyExtraction(
  state: SessionState,
  extraction: Extraction,
  atSeq: number,
): StateChange[] {
  const resolver = new EntityResolver(state)
  const factChanges: StateChange[] = []
  const relationChanges: StateChange[] = []

  // 单纯追加不需要扫描已有的事实和关系。需要取代时，各自只建一次索引。
  let knownFactIds: Set<number> | undefined
  let knownRelationIds: Set<number> | undefined

  extraction.facts.forEach((extracted, index) => {
    const tempId = `fact:${index}`
    const trusted = quoteExists(state, extracted.sourceTurn, extracted.sourceQuote)

    if (!trusted) {
      factChanges.push({
        op: 'quarantineFact',
        tempId,
        fact: draftFact(extracted, resolver, atSeq, false),
        reason: 'quoteNotFound',
      })
      return
    }

    factChanges.push({
      op: 'insertFact',
      tempId,
      fact: draftFact(extracted, resolver, atSeq, true),
    })

    // 抽取器可能记错 id；指向不存在的事实时忽略取代声明，但保留内容
    if (extracted.supersedesFactId === null) return
    knownFactIds ??= new Set(state.facts.map(fact => fact.id))
    if (knownFactIds.has(extracted.supersedesFactId)) {
      factChanges.push({
        op: 'supersedeFact',
        factId: extracted.supersedesFactId,
        validUntil: atSeq,
        supersededByTempId: tempId,
      })
    }
  })

  extraction.relations.forEach((extracted, index) => {
    const tempId = `relation:${index}`
    if (!quoteExists(state, extracted.sourceTurn, extracted.sourceQuote)) return

    relationChanges.push({
      op: 'insertRelation',
      tempId,
      relation: draftRelation(extracted, resolver, atSeq),
    })

    if (extracted.supersedesRelationId === null) return
    knownRelationIds ??= new Set(state.relations.map(relation => relation.id))
    if (knownRelationIds.has(extracted.supersedesRelationId)) {
      relationChanges.push({
        op: 'supersedeRelation',
        relationId: extracted.supersedesRelationId,
        validUntil: atSeq,
        supersededByTempId: tempId,
      })
    }
  })

  const summaryChanges: StateChange[] =
    extraction.summary === null
      ? []
      : [
          {
            op: 'insertSummary',
            summary: {
              level: extraction.summary.level,
              coversFromSeq: extraction.summary.coversFromSeq,
              coversToSeq: extraction.summary.coversToSeq,
              content: extraction.summary.content,
              tokenCount:
                extraction.summary.tokenCount || countTokens(extraction.summary.content),
              sourceSummaryIds: extraction.summary.sourceSummaryIds,
            },
          },
        ]

  // 实体创建必须排在引用它们的事实之前
  return [...resolver.takeCreations(), ...factChanges, ...relationChanges, ...summaryChanges]
}
