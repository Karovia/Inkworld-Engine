import type { SQLInputValue } from 'node:sqlite'
import { INJECT_POSITIONS, enumError, type Fact } from '@inkworld/core'
import { recordInsert, recordUpdate, requireRow, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson, toSqlBoolean, toSqlJson } from './rows.js'

export type NewFact = Omit<Fact, 'id'>

const COLUMNS: Record<keyof NewFact, string> = {
  entityId: 'entity_id',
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

function toSql(field: keyof NewFact, value: unknown): SQLInputValue {
  if (field === 'keys') return toSqlJson(value)
  if (field === 'always' || field === 'enabled') return toSqlBoolean(value as boolean)
  return value as SQLInputValue
}

function assertPosition(position: string): void {
  if (!INJECT_POSITIONS.includes(position as Fact['position'])) {
    throw enumError(
      'position',
      INJECT_POSITIONS,
      position,
      '当下状态类信息请用 atDepth 并配 depth，世界观类请用 systemTop。',
    )
  }
}

export function insertFact(context: WriteContext, fact: NewFact): number {
  assertPosition(fact.position)
  const fields = Object.keys(COLUMNS) as (keyof NewFact)[]
  const placeholders = fields.map(() => '?').join(', ')
  context.db
    .prepare(
      `INSERT INTO facts (session_id, ${fields.map((field) => COLUMNS[field]).join(', ')})
       VALUES (?, ${placeholders})`,
    )
    .run(context.sessionId, ...fields.map((field) => toSql(field, fact[field])))

  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'facts', id, { ...fact })
  return id
}

export function readFact(context: WriteContext, factId: number): Fact {
  const row = requireRow(
    context.db
      .prepare(
        `SELECT id, entity_id, content, believed_by, keys, always, position, depth,
                "order" AS ord, enabled, valid_from, valid_until, superseded_by,
                source_turn, source_quote, confidence
           FROM facts WHERE id = ? AND session_id = ?`,
      )
      .get(factId, context.sessionId) as Record<string, unknown> | undefined,
    'facts',
    factId,
  )
  return {
    id: row.id as number,
    entityId: row.entity_id as number,
    content: row.content as string,
    believedBy: (row.believed_by as number | null) ?? null,
    keys: fromSqlJson<string[]>(row.keys, []),
    always: fromSqlBoolean(row.always),
    position: row.position as Fact['position'],
    depth: (row.depth as number | null) ?? null,
    order: row.ord as number,
    enabled: fromSqlBoolean(row.enabled),
    validFrom: row.valid_from as number,
    validUntil: (row.valid_until as number | null) ?? null,
    supersededBy: (row.superseded_by as number | null) ?? null,
    sourceTurn: (row.source_turn as number | null) ?? null,
    sourceQuote: (row.source_quote as string | null) ?? null,
    confidence: row.confidence as Fact['confidence'],
  }
}

export function updateFact(
  context: WriteContext,
  factId: number,
  patch: Partial<NewFact>,
  op = 'update',
): void {
  if (patch.position !== undefined) assertPosition(patch.position)
  const current = readFact(context, factId)
  const changed = recordUpdate(context, 'facts', factId, { ...current }, { ...patch }, op)
  if (changed.length === 0) return

  const assignments = changed
    .map((field) => `${COLUMNS[field as keyof NewFact]} = ?`)
    .join(', ')
  const values = changed.map((field) =>
    toSql(field as keyof NewFact, (patch as Record<string, unknown>)[field]),
  )
  context.db.prepare(`UPDATE facts SET ${assignments} WHERE id = ?`).run(...values, factId)
}
