import type { VisibleState } from './visibility.js'

export interface TriggerOptions {
  atSeq: number
  /** 往回扫多少轮原文。不限定会导致整局历史都被扫，越玩越慢 */
  scanDepth: number
  currentInput: string
}

export interface TriggerHit {
  source: 'fact' | 'relation' | 'lore'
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

function matchAll(terms: readonly string[], scanText: string): string[] {
  return terms.filter((term) => term !== '' && scanText.includes(term))
}

export function scanTriggers(visible: VisibleState, options: TriggerOptions): TriggerHit[] {
  const scanText = buildScanText(visible, options)
  // 同一实体可以挂几千条记忆。名字与别名只检查一次。
  const mentions = new Map<number, string[]>()
  for (const entity of visible.entities) {
    const keys = matchAll([entity.name, ...entity.aliases], scanText)
    if (keys.length > 0) mentions.set(entity.id, keys)
  }
  const hits: TriggerHit[] = []
  for (const entry of visible.lore) {
    if (entry.hard || entry.always) continue
    const matchedKeys = matchAll(entry.keys, scanText)
    if (matchedKeys.length > 0) hits.push({ source: 'lore', id: entry.id, matchedKeys })
  }

  for (const fact of visible.facts) {
    if (fact.always) continue
    const matchedKeys = matchAll(fact.keys, scanText)
    const mentioned = mentions.get(fact.entityId)
    if (mentioned) matchedKeys.push(...mentioned)
    if (matchedKeys.length > 0) {
      hits.push({ source: 'fact', id: fact.id, matchedKeys })
    }
  }

  for (const relation of visible.relations) {
    if (relation.always) continue
    const matchedKeys = matchAll(relation.keys, scanText)
    const from = mentions.get(relation.fromEntityId)
    const to = mentions.get(relation.toEntityId)
    if (from) matchedKeys.push(...from)
    if (to) matchedKeys.push(...to)
    if (matchedKeys.length > 0) {
      hits.push({ source: 'relation', id: relation.id, matchedKeys })
    }
  }

  return hits
}
