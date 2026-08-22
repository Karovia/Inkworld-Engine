import type { SQLInputValue } from 'node:sqlite'
import { ENTITY_KINDS, enumError, type Entity } from '@inkworld/core'
import { recordInsert, recordUpdate, requireRow, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson, toSqlBoolean, toSqlJson } from './rows.js'

export type NewEntity = Omit<Entity, 'id'>

function assertKind(kind: string): void {
  if (!ENTITY_KINDS.includes(kind as Entity['kind'])) {
    throw enumError('kind', ENTITY_KINDS, kind, '想描述人物请用 person。')
  }
}

export function insertEntity(context: WriteContext, entity: NewEntity): number {
  assertKind(entity.kind)
  context.db
    .prepare(
      `INSERT INTO entities (session_id, name, kind, aliases, description, pinned,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(
      context.sessionId,
      entity.name,
      entity.kind,
      toSqlJson(entity.aliases),
      entity.description,
      toSqlBoolean(entity.pinned),
    )
  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'entities', id, { ...entity })
  return id
}

export function readEntity(context: WriteContext, entityId: number): Entity {
  const row = requireRow(
    context.db
      .prepare(
        `SELECT id, name, kind, aliases, description, pinned
           FROM entities WHERE id = ? AND session_id = ?`,
      )
      .get(entityId, context.sessionId) as Record<string, unknown> | undefined,
    'entities',
    entityId,
  )
  return {
    id: row.id as number,
    name: row.name as string,
    kind: row.kind as Entity['kind'],
    aliases: fromSqlJson<string[]>(row.aliases, []),
    description: (row.description as string | null) ?? null,
    pinned: fromSqlBoolean(row.pinned),
  }
}

export function updateEntity(
  context: WriteContext,
  entityId: number,
  patch: Partial<NewEntity>,
): void {
  if (patch.kind !== undefined) assertKind(patch.kind)
  const current = readEntity(context, entityId)
  const changed = recordUpdate(context, 'entities', entityId, { ...current }, { ...patch })
  if (changed.length === 0) return

  const columns: Record<string, string> = {
    name: 'name',
    kind: 'kind',
    aliases: 'aliases',
    description: 'description',
    pinned: 'pinned',
  }
  const assignments = changed.map((field) => `${columns[field]} = ?`).join(', ')
  const values = changed.map((field): SQLInputValue => {
    const value = (patch as Record<string, unknown>)[field]
    if (field === 'aliases') return toSqlJson(value)
    if (field === 'pinned') return toSqlBoolean(value as boolean)
    return value as SQLInputValue
  })
  context.db
    .prepare(`UPDATE entities SET ${assignments}, updated_at = datetime('now') WHERE id = ?`)
    .run(...values, entityId)
}
