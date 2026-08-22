import type { DatabaseSync } from 'node:sqlite'
import { SCHEMA_VERSION } from '../storage/schema.js'
import { loadSessionState } from '../storage/turns.js'

/** 全量快照。PRD §11.2：有它，「每 N 轮导出一份提交进 git」就是二十行脚本的事 */
export interface Snapshot {
  schemaVersion: number
  session: {
    id: number
    title: string
    playMode: string
    currentSeq: number
  }
  entities: ReturnType<typeof loadSessionState>['entities']
  facts: ReturnType<typeof loadSessionState>['facts']
  relations: ReturnType<typeof loadSessionState>['relations']
  lore: ReturnType<typeof loadSessionState>['lore']
  summaries: ReturnType<typeof loadSessionState>['summaries']
  turns: ReturnType<typeof loadSessionState>['turns']
}

export function exportSnapshot(db: DatabaseSync, sessionId: number): Snapshot {
  const row = db
    .prepare('SELECT title, play_mode FROM sessions WHERE id = ?')
    .get(sessionId) as { title: string; play_mode: string } | undefined
  if (row === undefined) {
    throw new Error(`exportSnapshot: 找不到会话 ${sessionId}`)
  }

  const state = loadSessionState(db, sessionId)
  return {
    schemaVersion: SCHEMA_VERSION,
    session: {
      id: sessionId,
      title: row.title,
      playMode: row.play_mode,
      currentSeq: state.currentSeq,
    },
    entities: state.entities,
    facts: state.facts,
    relations: state.relations,
    lore: state.lore,
    summaries: state.summaries,
    turns: state.turns,
  }
}

/** 人类可读的快照：按实体分组列事实与关系，失效条目标注 */
export function renderSnapshotMarkdown(snapshot: Snapshot): string {
  const lines: string[] = []
  const nameById = new Map(snapshot.entities.map((entity) => [entity.id, entity.name]))

  lines.push(`# ${snapshot.session.title}`)
  lines.push('')
  lines.push(`- 模式：${snapshot.session.playMode}`)
  lines.push(`- 进度：第 ${snapshot.session.currentSeq} 句`)
  lines.push(`- 实体 ${snapshot.entities.length} · 事实 ${snapshot.facts.length} · 关系 ${snapshot.relations.length} · 设定 ${snapshot.lore.length} · 摘要 ${snapshot.summaries.length} · 原文 ${snapshot.turns.length} 句`)
  lines.push('')

  if (snapshot.lore.length > 0) {
    lines.push('## 设定集')
    for (const entry of snapshot.lore) {
      const marker = entry.hard ? '【铁律】' : '【背景】'
      const state = entry.enabled ? '' : '（已停用）'
      lines.push(`- ${marker}${entry.content}${state}`)
    }
    lines.push('')
  }

  for (const entity of snapshot.entities) {
    lines.push(`## ${entity.name}（${entity.kind}）`)
    const facts = snapshot.facts.filter((fact) => fact.entityId === entity.id)
    if (facts.length > 0) {
      lines.push('### 事实')
      for (const fact of facts) {
        const expired = fact.validUntil !== null ? '（已失效）' : ''
        const quarantined = fact.enabled ? '' : '（隔离）'
        lines.push(`- ${fact.content}${expired}${quarantined}`)
      }
    }
    const relations = snapshot.relations.filter(
      (relation) =>
        relation.fromEntityId === entity.id || relation.toEntityId === entity.id,
    )
    if (relations.length > 0) {
      lines.push('### 关系')
      for (const relation of relations) {
        const other =
          relation.fromEntityId === entity.id
            ? (nameById.get(relation.toEntityId) ?? `#${relation.toEntityId}`)
            : (nameById.get(relation.fromEntityId) ?? `#${relation.fromEntityId}`)
        const direction = relation.fromEntityId === entity.id ? `→${other}` : `←${other}`
        const expired = relation.validUntil !== null ? '（已失效）' : ''
        lines.push(`- ${relation.kind} ${direction}：${relation.content}${expired}`)
      }
    }
    lines.push('')
  }

  return lines.join('\n')
}
