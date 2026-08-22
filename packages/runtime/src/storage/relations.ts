import type { SQLInputValue } from 'node:sqlite'
import { INJECT_POSITIONS, enumError, type Relation } from '@inkworld/core'
import { recordInsert, recordUpdate, requireRow, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson, toSqlBoolean, toSqlJson } from './rows.js'

export type NewRelation = Omit<Relation, 'id'>

const COLUMNS: Record<keyof NewRelation, string> = {
  fromEntityId: 'from_entity_id',
  toEntityId: 'to_entity_id',
  kind: 'kind',
  content: 'content',
  believedBy: 'believed_by',
  keys: 'keys',
  always: 'always',
  position: 'position',
  depth: 'depth',
  order: '"order"',
  enabled: 'enabled',
  validFrom: 'valid_from',
  validUntil: 'valid_until',
  supersededBy: 'superseded_by',
  sourceTurn: 'source_turn',
  sourceQuote: 'source_quote',
  confidence: 'confidence',
}

function toSql(field: keyof NewRelation, value: unknown): SQLInputValue {
  if (field === 'keys') return toSqlJson(value)
  if (field === 'always' || field === 'enabled') return toSqlBoolean(value as boolean)
  return value as SQLInputValue
}

function assertPosition(position: string): void {
  if (!INJECT_POSITIONS.includes(position as Relation['position'])) {
    throw enumError(
      'position',
      INJECT_POSITIONS,
      position,
      '当下状态类信息请用 atDepth 并配 depth，世界观类请用 systemTop。',
    )
  }
}

export function insertRelation(context: WriteContext, relation: NewRelation): number {
  assertPosition(relation.position)
  const fields = Object.keys(COLUMNS) as (keyof NewRelation)[]
  const placeholders = fields.map(() => '?').join(', ')
  context.db
    .prepare(
      `INSERT INTO relations (session_id, ${fields.map((field) => COLUMNS[field]).join(', ')})
       VALUES (?, ${placeholders})`,
    )
    .run(context.sessionId, ...fields.map((field) => toSql(field, relation[field])))

  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'relations', id, { ...relation })
  return id
}

export function readRelation(context: WriteContext, relationId: number): Relation {
  const row = requireRow(
    context.db
      .prepare(
        `SELECT id, from_entity_id, to_entity_id, kind, content, believed_by, keys, always,
                position, depth, "order" AS ord, enabled, valid_from, valid_until,
                superseded_by, source_turn, source_quote, confidence
           FROM relations WHERE id = ? AND session_id = ?`,
      )
      .get(relationId, context.sessionId) as Record<string, unknown> | undefined,
    'relations',
    relationId,
  )
  return {
    id: row.id as number,
    fromEntityId: row.from_entity_id as number,
    toEntityId: row.to_entity_id as number,
    kind: row.kind as string,
    content: row.content as string,
    believedBy: (row.believed_by as number | null) ?? null,
    keys: fromSqlJson<string[]>(row.keys, []),
    always: fromSqlBoolean(row.always),
    position: row.position as Relation['position'],
    depth: (row.depth as number | null) ?? null,
    order: row.ord as number,
    enabled: fromSqlBoolean(row.enabled),
    validFrom: row.valid_from as number,
    validUntil: (row.valid_until as number | null) ?? null,
    supersededBy: (row.superseded_by as number | null) ?? null,
    sourceTurn: (row.source_turn as number | null) ?? null,
    sourceQuote: (row.source_quote as string | null) ?? null,
    confidence: row.confidence as Relation['confidence'],
  }
}

export function updateRelation(
  context: WriteContext,
  relationId: number,
  patch: Partial<NewRelation>,
  op = 'update',
): void {
  if (patch.position !== undefined) assertPosition(patch.position)
  const current = readRelation(context, relationId)
  const changed = recordUpdate(context, 'relations', relationId, { ...current }, { ...patch }, op)
  if (changed.length === 0) return

  const assignments = changed
    .map((field) => `${COLUMNS[field as keyof NewRelation]} = ?`)
    .join(', ')
  const values = changed.map((field) =>
    toSql(field as keyof NewRelation, (patch as Record<string, unknown>)[field]),
  )
  context.db.prepare(`UPDATE relations SET ${assignments} WHERE id = ?`).run(...values, relationId)
}
