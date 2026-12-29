import { createHash } from 'node:crypto'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { InkWorldError, type ChangeActor } from '@inkworld/core'
import { statement } from './sqlite.js'

const MAX_RECORDED_LENGTH = 4096

export interface WriteContext {
  db: DatabaseSync
  sessionId: number
  /** 这次写入发生在第几轮 */
  turnSeq: number
  /** 谁改的。没有默认值——默认值会让「谁改的」失去意义 */
  actor: ChangeActor
  reason: string | null
  eventId: number | null
}

export interface MemoryChange {
  id: number
  turnSeq: number
  table: string
  rowId: number
  field: string
  before: string | null
  after: string | null
  op: string
  actor: ChangeActor
  reason: string | null
  createdAt: string
}

export interface ChangeFilter {
  table?: string
  rowId?: number
  field?: string
  op?: string
  actor?: ChangeActor
  turnSeq?: number
  page?: number
  pageSize?: number
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export function pagination(filter: { page?: number; pageSize?: number }) {
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 50
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 ||
      !Number.isSafeInteger((page - 1) * pageSize)) {
    throw new InkWorldError('page 和 pageSize 需要正整数，偏移量不能超过安全整数范围。', 'INVALID_PAGE')
  }
  return { page, pageSize }
}

/** 超长值存摘要加哈希，防极端情况撑爆存档 */
function serializeValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text.length <= MAX_RECORDED_LENGTH) return text
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16)
  return `${text.slice(0, MAX_RECORDED_LENGTH - 64)}…[截断 ${text.length} 字符 sha256:${digest}]`
}

export function recordChange(
  context: WriteContext,
  entry: { table: string; rowId: number; field: string; before: unknown; after: unknown; op: string },
): void {
  statement(
    context.db,
    `INSERT INTO memory_changes
         (session_id, turn_seq, event_id, table_name, row_id, field,
          before_value, after_value, op, actor, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
  ).run(
    context.sessionId,
    context.turnSeq,
    context.eventId,
    entry.table,
    entry.rowId,
    entry.field,
    serializeValue(entry.before),
    serializeValue(entry.after),
    entry.op,
    context.actor,
    context.reason,
  )
}

/** 插入时逐字段记录，before 恒为 null */
export function recordInsert(
  context: WriteContext,
  table: string,
  rowId: number,
  fields: Record<string, unknown>,
): void {
  for (const [field, after] of Object.entries(fields)) {
    recordChange(context, { table, rowId, field, before: null, after, op: 'insert' })
  }
}

/**
 * 更新时逐字段比较：值没变的不记录。
 * current 必须由调用方先读出——读不到就该拒绝写入，不能假设为空。
 */
export function recordUpdate(
  context: WriteContext,
  table: string,
  rowId: number,
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  op = 'update',
): string[] {
  const changedFields: string[] = []
  for (const [field, after] of Object.entries(patch)) {
    if (after === undefined) continue
    const before = current[field]
    if (JSON.stringify(before) === JSON.stringify(after)) continue
    recordChange(context, { table, rowId, field, before, after, op })
    changedFields.push(field)
  }
  return changedFields
}

export function requireRow<T>(row: T | undefined, table: string, rowId: number): T {
  if (row === undefined) {
    throw new InkWorldError(
      `读不到 ${table} 的第 ${rowId} 条现值，拒绝写入。` +
        `不假设它是空的——读不到现值就无法记录 before，变更历史会出现断层。`,
      'CURRENT_VALUE_UNREADABLE',
    )
  }
  return row
}

export function listChanges(
  db: DatabaseSync,
  sessionId: number,
  filter: ChangeFilter,
): Page<MemoryChange> {
  const { page, pageSize } = pagination(filter)

  const clauses = ['session_id = ?']
  const values: SQLInputValue[] = [sessionId]
  const add = (clause: string, value: unknown): void => {
    if (value === undefined) return
    clauses.push(clause)
    values.push(value as SQLInputValue)
  }
  add('table_name = ?', filter.table)
  add('row_id = ?', filter.rowId)
  add('field = ?', filter.field)
  add('op = ?', filter.op)
  add('actor = ?', filter.actor)
  add('turn_seq = ?', filter.turnSeq)

  const where = clauses.join(' AND ')
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM memory_changes WHERE ${where}`)
    .get(...values) as { total: number }

  const rows = db
    .prepare(
      `SELECT id, turn_seq, table_name, row_id, field, before_value, after_value,
              op, actor, reason, created_at
         FROM memory_changes
        WHERE ${where}
        ORDER BY turn_seq ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...values, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]

  return {
    items: rows.map((row) => ({
      id: row.id as number,
      turnSeq: row.turn_seq as number,
      table: row.table_name as string,
      rowId: row.row_id as number,
      field: row.field as string,
      before: (row.before_value as string | null) ?? null,
      after: (row.after_value as string | null) ?? null,
      op: row.op as string,
      actor: row.actor as ChangeActor,
      reason: (row.reason as string | null) ?? null,
      createdAt: row.created_at as string,
    })),
    total: countRow.total,
    page,
    pageSize,
  }
}
