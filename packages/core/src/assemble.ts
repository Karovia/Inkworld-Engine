import { allocateBudget, type Candidate } from './budget.js'
import { renderChatMessages, renderMessages } from './messages.js'
import { countTokens } from './tokens.js'
import { scanText, TriggerMatcher } from './trigger.js'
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
  const entityById = new Map<number, Entity>()
  const candidates: Candidate[] = []

  // 第 2、3 步：常驻条目直接入池，其他条目按来源隔离匹配（不同表可以同 id）。
  const matcher = new TriggerMatcher(visible, {
    atSeq: options.atSeq, scanDepth: options.scanDepth, currentInput: input,
  })

  for (const entry of visible.lore) {
    const matchedKeys = entry.hard || entry.always ? undefined : matcher.match(entry.keys)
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
    entityById.set(entity.id, entity)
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
    const matchedKeys = fact.always ? undefined : matcher.match(fact.keys, fact.entityId)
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
    const matchedKeys = relation.always ? undefined
      : matcher.match(relation.keys, relation.fromEntityId, relation.toEntityId)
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
  return planVisible(filterVisible(state, options), input, options)
}

function planVisible(visible: VisibleState, input: string, options: AssembleOptions): ContextPlan {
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
    messages: options.historyMode === 'chat' || options.historyMode === 'prefix'
      ? renderChatMessages(selected, input, visible.turns, options.historyMode === 'prefix')
      : renderMessages(selected, input),
  }
}

/**
 * 同一时刻、同一视角下，输入仅影响命中词集合及最后一条 user 消息。
 * 按 UTF-16 首单元建立倒排表，仍用 includes 做字面匹配，保留嵌套词和跨行词。
 * 用整数下标形成无歧义的分组键。只在一次批量调用中存活。
 */
function makeSignature(visible: VisibleState) {
  const words = new Set<string>()
  for (const entity of visible.entities) {
    words.add(entity.name)
    for (const alias of entity.aliases) words.add(alias)
  }
  for (const entries of [visible.facts, visible.relations, visible.lore]) {
    for (const entry of entries) {
      if (!entry.always) for (const key of entry.keys) words.add(key)
    }
  }
  words.delete('')
  const keys = Array.from(words)
  const index = new Map<string, number[]>()
  keys.forEach((key, id) => {
    const first = key[0]!
    const ids = index.get(first)
    if (ids) ids.push(id)
    else index.set(first, [id])
  })
  return (text: string) => {
    // 大段历史、少量不同首字时，直接按倒排表的固定顺序遍历。
    // 其他情况下仍扫描输入，避免短句触碰整份词表。
    const hits: number[] = []
    if (index.size < text.length) {
      for (const [first, ids] of index) {
        if (!text.includes(first)) continue
        for (const id of ids) if (text.includes(keys[id]!)) hits.push(id)
      }
    } else {
      const seen = new Set<string>()
      for (let i = 0; i < text.length; i++) {
        const first = text[i]!
        const ids = index.get(first)
        if (!ids || seen.has(first)) continue
        seen.add(first)
        for (const id of ids) if (text.includes(keys[id]!)) hits.push(id)
      }
    }
    return hits.sort((a, b) => a - b).join(',')
  }
}

function copyForInput(plan: ContextPlan, input?: string): ContextPlan {
  // 每个调用者可以自由修改自己的计划。不要共享任何可变叶子。
  const messages = plan.messages.map(message => ({ role: message.role, content: message.content }))
  if (input !== undefined) messages[messages.length - 1] = { role: 'user', content: input }
  const { hardRules, recent, memory, summary, lore } = plan.usage
  return {
    ...plan,
    selected: plan.selected.map(item => ({
      source: item.source, id: item.id, content: item.content, tokenCount: item.tokenCount,
      bucket: item.bucket, reason: item.reason, matchedKeys: item.matchedKeys.slice(),
      position: item.position, depth: item.depth, order: item.order, believedByName: item.believedByName,
    })),
    dropped: plan.dropped.map(item => ({ ...item })),
    usage: {
      hardRules: { ...hardRules }, recent: { ...recent }, memory: { ...memory },
      summary: { ...summary }, lore: { ...lore },
    },
    messages,
  }
}

/** 复制上下文计划，保留无穷预算和所有可变叶子的独立性。 */
export function cloneContextPlan(plan: ContextPlan): ContextPlan {
  return copyForInput(plan)
}

/** 比较同一剧情节点下的多个选项，顺序与输入一致，不复用任何生成结果。 */
export function assembleMany(
  state: SessionState,
  inputs: readonly string[],
  options: AssembleOptions,
): ContextPlan[] {
  if (!inputs.length) return []
  const visible = filterVisible(state, options)
  if (inputs.length < 8) return inputs.map(input => planVisible(visible, input, options))

  const signature = makeSignature(visible)
  const prefix = scanText(visible, { atSeq: options.atSeq, scanDepth: options.scanDepth, currentInput: '' })
  const plans = new Map<string, ContextPlan>()
  return inputs.map(input => {
    const key = signature(prefix + input)
    const existing = plans.get(key)
    if (existing) return copyForInput(existing, input)
    const plan = planVisible(visible, input, options)
    plans.set(key, plan)
    return plan
  })
}
