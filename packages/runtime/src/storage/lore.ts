import type { SQLInputValue } from 'node:sqlite'
import { INJECT_POSITIONS, enumError, type LoreEntry } from '@inkworld/core'
import { recordInsert, recordUpdate, requireRow, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson, toSqlBoolean, toSqlJson } from './rows.js'

export type NewLoreEntry = Omit<LoreEntry, 'id'>

// lore 与 facts 不同源：它是作者写的而非玩出来的，
// 没有 believedBy / 时序 / 溯源字段，但有铁律专属的 hard 与 forbid
const COLUMNS: Record<keyof NewLoreEntry, string> = {
  content: 'content',
  hard: 'hard',
  forbid: 'forbid',
  keys: 'keys',
  always: 'always',
  position: 'position',
  depth: 'depth',
  order: '"order"',
  enabled: 'enabled',
}

function toSql(field: keyof NewLoreEntry, value: unknown): SQLInputValue {
  if (field === 'keys' || field === 'forbid') return toSqlJson(value)
  if (field === 'hard' || field === 'always' || field === 'enabled') {
    return toSqlBoolean(value as boolean)
  }
  return value as SQLInputValue
}

function assertPosition(position: string): void {
  if (!INJECT_POSITIONS.includes(position as LoreEntry['position'])) {
    throw enumError(
      'position',
      INJECT_POSITIONS,
      position,
      '世界观类请用 systemTop，角色设定请用 afterCharacter。',
    )
  }
}

export function insertLore(context: WriteContext, entry: NewLoreEntry): number {
  assertPosition(entry.position)
  const fields = Object.keys(COLUMNS) as (keyof NewLoreEntry)[]
  const placeholders = fields.map(() => '?').join(', ')
  context.db
    .prepare(
      `INSERT INTO lore (session_id, ${fields.map((field) => COLUMNS[field]).join(', ')})
       VALUES (?, ${placeholders})`,
    )
    .run(context.sessionId, ...fields.map((field) => toSql(field, entry[field])))

  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'lore', id, { ...entry })
  return id
}

export function readLore(context: WriteContext, loreId: number): LoreEntry {
  const row = requireRow(
    context.db
      .prepare(
        `SELECT id, content, hard, forbid, keys, always, position, depth,
                "order" AS ord, enabled
           FROM lore WHERE id = ? AND session_id = ?`,
      )
      .get(loreId, context.sessionId) as Record<string, unknown> | undefined,
    'lore',
    loreId,
  )
  return {
    id: row.id as number,
    content: row.content as string,
    hard: fromSqlBoolean(row.hard),
    forbid: fromSqlJson<string[]>(row.forbid, []),
    keys: fromSqlJson<string[]>(row.keys, []),
    always: fromSqlBoolean(row.always),
    position: row.position as LoreEntry['position'],
    depth: (row.depth as number | null) ?? null,
    order: row.ord as number,
    enabled: fromSqlBoolean(row.enabled),
  }
}

export function updateLore(
  context: WriteContext,
  loreId: number,
  patch: Partial<NewLoreEntry>,
): void {
  if (patch.position !== undefined) assertPosition(patch.position)
  const current = readLore(context, loreId)
  const changed = recordUpdate(context, 'lore', loreId, { ...current }, { ...patch })
  if (changed.length === 0) return

  const assignments = changed
    .map((field) => `${COLUMNS[field as keyof NewLoreEntry]} = ?`)
    .join(', ')
  const values = changed.map((field) =>
    toSql(field as keyof NewLoreEntry, (patch as Record<string, unknown>)[field]),
  )
  context.db.prepare(`UPDATE lore SET ${assignments} WHERE id = ?`).run(...values, loreId)
}
