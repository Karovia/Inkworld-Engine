import type { VisibleState } from './visibility.js'

export interface TriggerOptions {
  atSeq: number
  /** 回扫的原文句数，含当前输入所在句。 */
  scanDepth: number
  currentInput: string
}

export interface TriggerHit {
  source: 'fact' | 'relation' | 'lore'
  id: number
  matchedKeys: string[]
}

export function scanText(visible: VisibleState, options: TriggerOptions): string {
  const earliest = options.atSeq - options.scanDepth + 1
  const recent: string[] = []
  for (const turn of visible.turns) {
    if (turn.seq >= earliest && turn.seq <= options.atSeq) recent.push(turn.content)
  }
  recent.push(options.currentInput)
  return recent.join('\n')
}

/** 一次拼装共享一次文本扫描。未命中的条目不分配数组，不重复检查实体别名。 */
export class TriggerMatcher {
  private readonly text: string
  private readonly mentions = new Map<number, string[]>()

  constructor(visible: VisibleState, options: TriggerOptions) {
    this.text = scanText(visible, options)
    for (const entity of visible.entities) {
      const matches = this.match([entity.name, ...entity.aliases])
      if (matches) this.mentions.set(entity.id, matches)
    }
  }

  match(keys: readonly string[], entityId?: number, otherId?: number): string[] | undefined {
    let matches: string[] | undefined
    for (const key of keys) {
      if (key && this.text.includes(key)) {
        (matches ??= []).push(key)
      }
    }
    const first = entityId === undefined ? undefined : this.mentions.get(entityId)
    const second = otherId === undefined ? undefined : this.mentions.get(otherId)
    if (first) (matches ??= []).push(...first)
    if (second) (matches ??= []).push(...second)
    return matches
  }
}

export function scanTriggers(visible: VisibleState, options: TriggerOptions): TriggerHit[] {
  const matcher = new TriggerMatcher(visible, options)
  const hits: TriggerHit[] = []
  for (const entry of visible.lore) {
    if (entry.hard || entry.always) continue
    const matchedKeys = matcher.match(entry.keys)
    if (matchedKeys) hits.push({ source: 'lore', id: entry.id, matchedKeys })
  }
  for (const fact of visible.facts) {
    if (fact.always) continue
    const matchedKeys = matcher.match(fact.keys, fact.entityId)
    if (matchedKeys) hits.push({ source: 'fact', id: fact.id, matchedKeys })
  }
  for (const relation of visible.relations) {
    if (relation.always) continue
    const matchedKeys = matcher.match(relation.keys, relation.fromEntityId, relation.toEntityId)
    if (matchedKeys) hits.push({ source: 'relation', id: relation.id, matchedKeys })
  }
  return hits
}
