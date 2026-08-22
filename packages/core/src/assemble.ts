import { allocateBudget, type Candidate } from './budget.js'
import { renderMessages } from './messages.js'
import { countTokens } from './tokens.js'
import { scanTriggers } from './trigger.js'
import { filterVisible, type VisibleState } from './visibility.js'
import type {
  BudgetConfig,
  ContextPlan,
  Entity,
  PlayMode,
  SessionState,
} from './types/index.js'

export interface AssembleOptions {
  atSeq: number
  mode: PlayMode
  viewpointEntityId: number | null
  budget: BudgetConfig
  scanDepth: number
}

function nameOf(entityById: Map<number, Entity>, entityId: number | null): string | null {
  if (entityId === null) return null
  return entityById.get(entityId)?.name ?? null
}

function collectCandidates(
  visible: VisibleState,
  input: string,
  options: AssembleOptions,
): Candidate[] {
  const entityById = new Map(visible.entities.map((entity) => [entity.id, entity]))
  const candidates: Candidate[] = []

  // 第 2 步 必选池：铁律 / 常驻设定 / always 的事实关系 / 钉住的实体
  for (const entry of visible.lore) {
    candidates.push({
      source: 'lore',
      id: entry.id,
      content: entry.content,
      tokenCount: countTokens(entry.content),
      bucket: entry.hard ? 'hardRules' : 'lore',
      reason: entry.hard ? 'hardRule' : 'always',
      matchedKeys: [],
      position: entry.position,
      depth: entry.depth,
      order: entry.order,
      believedByName: null,
    })
  }

  for (const entity of visible.entities) {
    if (!entity.pinned || entity.description === null) continue
    candidates.push({
      source: 'entity',
      id: entity.id,
      content: `${entity.name}：${entity.description}`,
      tokenCount: countTokens(entity.description),
      bucket: 'memory',
      reason: 'always',
      matchedKeys: [],
      position: 'afterCharacter',
      depth: null,
      order: 20,
      believedByName: null,
    })
  }

  const alwaysFacts = visible.facts.filter((fact) => fact.always)
  const alwaysRelations = visible.relations.filter((relation) => relation.always)

  // 第 3 步 触发池
  const hits = scanTriggers(visible, {
    atSeq: options.atSeq,
    scanDepth: options.scanDepth,
    currentInput: input,
  })
  const hitByKey = new Map(hits.map((hit) => [`${hit.source}:${hit.id}`, hit.matchedKeys]))

  const triggeredFacts = visible.facts.filter((fact) => hitByKey.has(`fact:${fact.id}`))
  const triggeredRelations = visible.relations.filter((relation) =>
    hitByKey.has(`relation:${relation.id}`),
  )

  for (const fact of [...alwaysFacts, ...triggeredFacts]) {
    candidates.push({
      source: 'fact',
      id: fact.id,
      content: fact.content,
      tokenCount: countTokens(fact.content),
      bucket: 'memory',
      reason: fact.always ? 'always' : 'keyword',
      matchedKeys: hitByKey.get(`fact:${fact.id}`) ?? [],
      position: fact.position,
      depth: fact.depth,
      order: fact.order,
      believedByName: nameOf(entityById, fact.believedBy),
    })
  }

  for (const relation of [...alwaysRelations, ...triggeredRelations]) {
    candidates.push({
      source: 'relation',
      id: relation.id,
      content: relation.content,
      tokenCount: countTokens(relation.content),
      bucket: 'memory',
      reason: relation.always ? 'always' : 'keyword',
      matchedKeys: hitByKey.get(`relation:${relation.id}`) ?? [],
      position: relation.position,
      depth: relation.depth,
      order: relation.order,
      believedByName: nameOf(entityById, relation.believedBy),
    })
  }

  // 第 4 步 近场原文：越近的 order 越小，预算不足先砍最老的
  const byRecency = [...visible.turns].sort((left, right) => right.seq - left.seq)
  byRecency.forEach((turn, index) => {
    candidates.push({
      source: 'turn',
      id: turn.id,
      content: turn.speaker === null ? turn.content : `${turn.speaker}：${turn.content}`,
      tokenCount: turn.tokenCount,
      bucket: 'recent',
      reason: 'recent',
      matchedKeys: [],
      position: 'atDepth',
      depth: index + 1,
      order: index,
      believedByName: null,
    })
  })

  // 第 5 步 摘要：从近往远，层级越高越划算
  const bySpan = [...visible.summaries].sort((left, right) => right.coversToSeq - left.coversToSeq)
  bySpan.forEach((summary, index) => {
    candidates.push({
      source: 'summary',
      id: summary.id,
      content: summary.content,
      tokenCount: summary.tokenCount,
      bucket: 'summary',
      reason: 'summary',
      matchedKeys: [],
      position: 'beforeSummary',
      depth: null,
      order: index,
      believedByName: null,
    })
  })

  return candidates
}

export function assemble(
  state: SessionState,
  input: string,
  options: AssembleOptions,
): ContextPlan {
  // 第 1 步
  const visible = filterVisible(state, {
    atSeq: options.atSeq,
    mode: options.mode,
    viewpointEntityId: options.viewpointEntityId,
  })

  const candidates = collectCandidates(visible, input, options)

  // 第 6 步
  const { selected, dropped, usage } = allocateBudget(candidates, options.budget)

  return {
    atSeq: options.atSeq,
    mode: options.mode,
    viewpointEntityId: options.viewpointEntityId,
    selected,
    dropped,
    usage,
    messages: renderMessages(selected, input),
  }
}
