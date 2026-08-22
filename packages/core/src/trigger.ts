import type { Entity } from './types/index.js'
import type { VisibleState } from './visibility.js'

export interface TriggerOptions {
  atSeq: number
  /** 往回扫多少轮原文。不限定会导致整局历史都被扫，越玩越慢 */
  scanDepth: number
  currentInput: string
}

export interface TriggerHit {
  source: 'fact' | 'relation'
  id: number
  matchedKeys: string[]
}

function buildScanText(visible: VisibleState, options: TriggerOptions): string {
  const earliest = options.atSeq - options.scanDepth + 1
  const recent = visible.turns
    .filter((turn) => turn.seq >= earliest && turn.seq <= options.atSeq)
    .map((turn) => turn.content)
  return [...recent, options.currentInput].join('\n')
}

function mentionTerms(entity: Entity | undefined): string[] {
  if (entity === undefined) return []
  return [entity.name, ...entity.aliases]
}

function matchAll(terms: readonly string[], scanText: string): string[] {
  return terms.filter((term) => term !== '' && scanText.includes(term))
}

export function scanTriggers(visible: VisibleState, options: TriggerOptions): TriggerHit[] {
  const scanText = buildScanText(visible, options)
  const entityById = new Map(visible.entities.map((entity) => [entity.id, entity]))
  const hits: TriggerHit[] = []

  for (const fact of visible.facts) {
    if (fact.always) continue
    const matchedKeys = [
      ...matchAll(fact.keys, scanText),
      ...matchAll(mentionTerms(entityById.get(fact.entityId)), scanText),
    ]
    if (matchedKeys.length > 0) {
      hits.push({ source: 'fact', id: fact.id, matchedKeys })
    }
  }

  for (const relation of visible.relations) {
    if (relation.always) continue
    const matchedKeys = [
      ...matchAll(relation.keys, scanText),
      ...matchAll(mentionTerms(entityById.get(relation.fromEntityId)), scanText),
      ...matchAll(mentionTerms(entityById.get(relation.toEntityId)), scanText),
    ]
    if (matchedKeys.length > 0) {
      hits.push({ source: 'relation', id: relation.id, matchedKeys })
    }
  }

  return hits
}
