import { allocateBudget, type Candidate } from './budget.js'
import { renderChatMessages, renderMessages } from './messages.js'
import { countTokens } from './tokens.js'
import { scanTriggers } from './trigger.js'
import { filterVisible, type VisibleState } from './visibility.js'
import type {
  BudgetConfig,
  ContextPlan,
  Entity,
  HistoryMode,
  PlayMode,
  SessionState,
} from './types/index.js'

export interface AssembleOptions {
  atSeq: number
  mode: PlayMode
  viewpointEntityId: number | null
  budget: BudgetConfig
  scanDepth: number
  historyMode?: HistoryMode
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

  // 第 2、3 步：常驻条目直接入池，其他条目按来源隔离匹配（不同表可以同 id）。
  const hits = { lore: new Map<number, string[]>(), fact: new Map<number, string[]>(),
    relation: new Map<number, string[]>() }
  for (const hit of scanTriggers(visible, {
    atSeq: options.atSeq, scanDepth: options.scanDepth, currentInput: input,
  })) hits[hit.source].set(hit.id, hit.matchedKeys)

  for (const entry of visible.lore) {
    const matchedKeys = hits.lore.get(entry.id)
    if (!entry.hard && !entry.always && !matchedKeys) continue
    candidates.push({
      source: 'lore',
      id: entry.id,
      content: entry.content,
      tokenCount: countTokens(entry.content),
      bucket: entry.hard ? 'hardRules' : 'lore',
      reason: entry.hard ? 'hardRule' : entry.always ? 'always' : 'keyword',
      matchedKeys: matchedKeys ?? [],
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

  for (const fact of visible.facts) {
    const matchedKeys = hits.fact.get(fact.id)
    if (!fact.always && !matchedKeys) continue
    candidates.push({
      source: 'fact',
      id: fact.id,
      content: fact.content,
      tokenCount: countTokens(fact.content),
      bucket: 'memory',
      reason: fact.always ? 'always' : 'keyword',
      matchedKeys: matchedKeys ?? [],
      position: fact.position,
      depth: fact.depth,
      order: fact.order,
      believedByName: nameOf(entityById, fact.believedBy),
    })
  }

  for (const relation of visible.relations) {
    const matchedKeys = hits.relation.get(relation.id)
    if (!relation.always && !matchedKeys) continue
    candidates.push({
      source: 'relation',
      id: relation.id,
      content: relation.content,
      tokenCount: countTokens(relation.content),
      bucket: 'memory',
      reason: relation.always ? 'always' : 'keyword',
      matchedKeys: matchedKeys ?? [],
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
    messages: options.historyMode === 'chat'
      ? renderChatMessages(selected, input, visible.turns)
      : renderMessages(selected, input),
  }
}
