import {
  applyExtraction,
  InkWorldError,
  type CompressionPlan,
  type EntityRef,
  type Extraction,
  type SessionState,
} from '@inkworld/core'
import type { TurnJournal } from '../log/journal.js'
import type { ExtractionRequest } from '../provider/types.js'
import type { WriteContext } from '../storage/changes.js'
import { insertEntity } from '../storage/entities.js'
import { insertFact, updateFact } from '../storage/facts.js'
import { insertRelation, updateRelation } from '../storage/relations.js'
import { insertSummary } from '../storage/summaries.js'

/** 合章必须把源摘要的内容交给模型，单靠数据库 id 无法总结。 */
export function extractionRequest(state: SessionState, plan: CompressionPlan): ExtractionRequest {
  const seqs = new Set(plan.turnSeqs)
  const ids = new Set(plan.sourceSummaryIds)
  const turns = seqs.size ? state.turns.filter(turn => seqs.has(turn.seq)).map(turn => ({ ...turn })) : []
  const sourceSummaries = ids.size ? state.summaries
    .filter(summary => ids.has(summary.id))
    .map(summary => ({ ...summary, sourceSummaryIds: [...summary.sourceSummaryIds] })) : []
  const coversFromSeq = turns[0]?.seq ?? sourceSummaries.reduce(
    (min, summary) => Math.min(min, summary.coversFromSeq), Infinity,
  )
  const coversToSeq = turns.at(-1)?.seq ?? sourceSummaries.reduce(
    (max, summary) => Math.max(max, summary.coversToSeq), -Infinity,
  )
  return {
    turns, sourceSummaries, coversFromSeq, coversToSeq,
    knownEntityNames: state.entities.map(entity => entity.name),
    targetLevel: plan.targetLevel,
    sourceSummaryIds: [...plan.sourceSummaryIds],
  }
}

function reject(reason: string): never {
  throw new InkWorldError(`抽取结果不合规：${reason}。本批不落库，下轮重试。`, 'INVALID_EXTRACTION')
}

const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0
const nonempty = (value: string) => typeof value === 'string' && !value.includes('\0') && value.trim().length > 0

/** provider 是外部边界。禁止通过虚报覆盖范围让后续压缩永久跳过原文。 */
export function validateExtraction(result: Extraction, request: ExtractionRequest): void {
  const { summary, facts, relations } = result
  if (!summary || !nonempty(summary.content) ||
      summary.level !== request.targetLevel ||
      summary.coversFromSeq !== request.coversFromSeq ||
      summary.coversToSeq !== request.coversToSeq ||
      !Number.isSafeInteger(summary.tokenCount) || summary.tokenCount < 0 ||
      !Array.isArray(summary.sourceSummaryIds) ||
      summary.sourceSummaryIds.length !== request.sourceSummaryIds.length ||
      summary.sourceSummaryIds.some((id, i) => id !== request.sourceSummaryIds[i])) {
    reject('摘要、层级、覆盖范围或来源与请求不一致')
  }
  if (!Array.isArray(facts) || !Array.isArray(relations)) reject('facts 和 relations 必须是数组')
  for (const entry of [...facts, ...relations]) {
    if (!nonempty(entry.content) || !Array.isArray(entry.keys) ||
        !entry.keys.every(nonempty) ||
        (entry.believedByName !== null && !nonempty(entry.believedByName)) ||
        !positiveId(entry.sourceTurn) || typeof entry.sourceQuote !== 'string' || entry.sourceQuote.includes('\0')) {
      reject('记忆内容、关键词、视角或引用格式错误')
    }
  }
  for (const fact of facts) {
    if (!nonempty(fact.entityName) ||
        (fact.supersedesFactId !== null && !positiveId(fact.supersedesFactId))) {
      reject('事实的实体名或取代目标错误')
    }
  }
  for (const relation of relations) {
    if (!nonempty(relation.fromEntityName) || !nonempty(relation.toEntityName) ||
        !nonempty(relation.kind) ||
        (relation.supersedesRelationId !== null && !positiveId(relation.supersedesRelationId))) {
      reject('关系的两端、类型或取代目标错误')
    }
  }
}

/** 必须在 SessionStore.write 内调用，SQL 与内存变更一起生效或一起失效。 */
export function persistExtraction(
  state: SessionState,
  result: Extraction,
  request: ExtractionRequest,
  context: WriteContext,
  logger: TurnJournal,
  source: 'provider' | 'cache',
): void {
  validateExtraction(result, request)
  const atSeq = context.turnSeq
  // 只承认本次实际交给抽取器的原文，不允许借用其他轮次的引用。
  const changes = applyExtraction({ ...state, turns: request.turns }, result, atSeq)
  const resolved = new Map<string, number>()
  const resolve = (ref: EntityRef) => {
    if (ref.kind === 'existing') return ref.id
    return resolved.get(ref.tempId) ?? reject('实体引用未解析')
  }
  let conflicts = 0
  for (const change of changes) {
    switch (change.op) {
      case 'insertEntity': {
        const id = insertEntity(context, change.entity)
        resolved.set(change.tempId, id)
        state.entities.push({ id, ...change.entity })
        break
      }
      case 'quarantineFact':
      case 'insertFact': {
        const { entity, believedBy, ...fields } = change.fact
        const fact = {
          entityId: resolve(entity), ...fields,
          believedBy: believedBy === null ? null : resolve(believedBy),
        }
        if (change.op === 'quarantineFact') {
          logger.warn(atSeq, '抽取被隔离：引用在原文中找不到', {
            content: fact.content, sourceQuote: fact.sourceQuote, sourceTurn: fact.sourceTurn,
          })
          if (!request.turns.some(turn => turn.seq === fact.sourceTurn)) fact.sourceTurn = null
        }
        const id = insertFact(context, fact)
        resolved.set(change.tempId, id)
        state.facts.push({ id, ...fact })
        break
      }
      case 'insertRelation': {
        const { from, to, believedBy, ...fields } = change.relation
        const relation = {
          fromEntityId: resolve(from), toEntityId: resolve(to), ...fields,
          believedBy: believedBy === null ? null : resolve(believedBy),
        }
        const id = insertRelation(context, relation)
        resolved.set(change.tempId, id)
        state.relations.push({ id, ...relation })
        break
      }
      case 'supersedeFact': {
        const prior = state.facts.find(fact => fact.id === change.factId)
        const supersededBy = resolved.get(change.supersededByTempId)
        if (!prior || supersededBy === undefined) reject('事实取代目标未解析')
        const next = state.facts.find(fact => fact.id === supersededBy)
        if (!next || prior.validUntil !== null || prior.entityId !== next.entityId ||
            prior.believedBy !== next.believedBy || prior.validFrom > atSeq) {
          reject('不可跨实体、跨视角或重复取代事实')
        }
        const patch = { validUntil: change.validUntil, supersededBy }
        updateFact(context, change.factId, patch, 'supersede')
        Object.assign(prior, patch)
        conflicts++
        break
      }
      case 'supersedeRelation': {
        const prior = state.relations.find(relation => relation.id === change.relationId)
        const supersededBy = resolved.get(change.supersededByTempId)
        if (!prior || supersededBy === undefined) reject('关系取代目标未解析')
        const next = state.relations.find(relation => relation.id === supersededBy)
        if (!next || prior.validUntil !== null || prior.fromEntityId !== next.fromEntityId ||
            prior.toEntityId !== next.toEntityId || prior.believedBy !== next.believedBy ||
            prior.validFrom > atSeq) {
          reject('不可跨关系端点、跨视角或重复取代关系')
        }
        const patch = { validUntil: change.validUntil, supersededBy }
        updateRelation(context, change.relationId, patch, 'supersede')
        Object.assign(prior, patch)
        conflicts++
        break
      }
      case 'insertSummary': {
        const id = insertSummary(context, change.summary)
        state.summaries.push({ id, ...change.summary })
        break
      }
    }
  }
  logger.record(atSeq, 'extraction_completed', {
    appliedChanges: changes.map(change => change.op), ...(source === 'cache' ? { source } : {}),
  })
  if (conflicts > 0) logger.record(atSeq, 'conflict_resolved', { count: conflicts })
  logger.record(atSeq, 'memory_written', { written: changes.length })
}
