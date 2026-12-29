import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import type { EntityKind, Fact, Turn } from '@inkworld/core'
import { listChanges, type MemoryChange, type Page } from '../storage/changes.js'
import { fromSqlBoolean, fromSqlJson } from '../storage/rows.js'

/** 看板直接拿去画的节点 */
export interface GraphNode {
  id: number
  name: string
  kind: EntityKind
  pinned: boolean
}

export interface GraphEdge {
  id: number
  from: number
  to: number
  kind: string
  content: string
  validFrom: number
  validUntil: number | null
  supersededBy: number | null
}

export interface TimelineEntry {
  atSeq: number
  kind: 'factAdded' | 'factSuperseded' | 'relationAdded' | 'relationSuperseded'
  entityId: number | null
  content: string
  sourceTurn: number | null
}

export interface FactFilter {
  entityId?: number
  validAt?: number
  includeSuperseded?: boolean
  believedBy?: number | null
  page?: number
  pageSize?: number
}

export interface GraphFilter {
  validAt?: number
  entityId?: number
  depth?: number
}

export interface TimelineFilter {
  entityId?: number
  from?: number
  to?: number
  page?: number
  pageSize?: number
}

export interface TurnFilter {
  fromSeq?: number
  toSeq?: number
  page?: number
  pageSize?: number
}

/** validAt 省略时取 sessions.current_seq ——「现在」 */
function resolveValidAt(db: DatabaseSync, sessionId: number, validAt?: number): number {
  if (validAt !== undefined) return validAt
  const row = db
    .prepare('SELECT current_seq AS seq FROM sessions WHERE id = ?')
    .get(sessionId) as { seq: number } | undefined
  return row?.seq ?? 0
}

/**
 * 时序条件，与内核 filterVisible 同一套边界语义：
 * validUntil === atSeq 视为已失效（开区间右端），validFrom === atSeq 视为已成立。
 */
function liveClause(includeSuperseded: boolean): string {
  if (includeSuperseded) return '1 = 1'
  return 'valid_from <= ? AND (valid_until IS NULL OR valid_until > ?)'
}

function paginate<T>(items: T[], page: number, pageSize: number): Page<T> {
  const start = (page - 1) * pageSize
  return { items: items.slice(start, start + pageSize), total: items.length, page, pageSize }
}

function readInt(db: DatabaseSync, sql: string, ...values: SQLInputValue[]): number {
  const row = db.prepare(sql).get(...values) as { n: number } | undefined
  return row?.n ?? 0
}

export function queryFacts(db: DatabaseSync, sessionId: number, filter: FactFilter): Page<Fact> {
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 50
  const at = resolveValidAt(db, sessionId, filter.validAt)
  const includeSuperseded = filter.includeSuperseded ?? false

  const clauses = ['session_id = ?']
  const values: SQLInputValue[] = [sessionId]
  if (!includeSuperseded) {
    clauses.push(liveClause(false))
    values.push(at, at)
  }
  if (filter.entityId !== undefined) {
    clauses.push('entity_id = ?')
    values.push(filter.entityId)
  }
  if (filter.believedBy !== undefined) {
    if (filter.believedBy === null) clauses.push('believed_by IS NULL')
    else {
      clauses.push('believed_by = ?')
      values.push(filter.believedBy)
    }
  }

  const where = clauses.join(' AND ')
  const total = readInt(
    db,
    `SELECT COUNT(*) AS n FROM facts WHERE ${where}`,
    ...values,
  )

  const rows = db
    .prepare(
      `SELECT id, entity_id, content, believed_by, keys, always, position, depth,
              "order" AS ord, enabled, valid_from, valid_until, superseded_by,
              source_turn, source_quote, confidence
         FROM facts WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`,
    )
    .all(...values, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]

  return {
    items: rows.map((row) => ({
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
    })),
    total,
    page,
    pageSize,
  }
}

export function graphRelations(
  db: DatabaseSync,
  sessionId: number,
  filter: GraphFilter,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const at = resolveValidAt(db, sessionId, filter.validAt)
  const live = 'enabled = 1 AND ' + liveClause(false)

  // 收集关系。无 entityId 时取全部；有 entityId 时按 depth 做广度扩展
  const wanted = new Set<number>()
  if (filter.entityId !== undefined) wanted.add(filter.entityId)
  const maxDepth = filter.depth ?? 1

  const edges: GraphEdge[] = []
  const seenRelationIds = new Set<number>()

  const toEdge = (row: Record<string, unknown>): GraphEdge => ({
    id: row.id as number,
    from: row.from_entity_id as number,
    to: row.to_entity_id as number,
    kind: row.kind as string,
    content: row.content as string,
    validFrom: row.valid_from as number,
    validUntil: (row.valid_until as number | null) ?? null,
    supersededBy: (row.superseded_by as number | null) ?? null,
  })

  if (filter.entityId === undefined) {
    // 没有中心实体：取该时点全部生效关系
    const rows = db
      .prepare(
        `SELECT id, from_entity_id, to_entity_id, kind, content, valid_from, valid_until,
                superseded_by
           FROM relations WHERE session_id = ? AND ${live}`,
      )
      .all(sessionId, at, at) as Record<string, unknown>[]
    for (const row of rows) {
      edges.push(toEdge(row))
      wanted.add(row.from_entity_id as number)
      wanted.add(row.to_entity_id as number)
    }
  } else {
    let frontier = new Set<number>(wanted)
    for (let depth = 0; depth < maxDepth && frontier.size > 0; depth += 1) {
      const placeholders = [...frontier].map(() => '?').join(', ')
      const rows = db
        .prepare(
          `SELECT id, from_entity_id, to_entity_id, kind, content, valid_from, valid_until,
                  superseded_by
             FROM relations
            WHERE session_id = ? AND ${live}
              AND (from_entity_id IN (${placeholders}) OR to_entity_id IN (${placeholders}))`,
        )
        .all(sessionId, at, at, ...frontier, ...frontier) as Record<string, unknown>[]

      const next = new Set<number>()
      for (const row of rows) {
        const id = row.id as number
        if (seenRelationIds.has(id)) continue
        seenRelationIds.add(id)
        edges.push(toEdge(row))
        next.add(row.from_entity_id as number)
        next.add(row.to_entity_id as number)
        wanted.add(row.from_entity_id as number)
        wanted.add(row.to_entity_id as number)
      }
      frontier = next
    }
  }

  // nodes 只含被 edges 引用到的实体，加上 entityId 指定的中心节点
  const nodes: GraphNode[] = []
  if (wanted.size > 0) {
    const placeholders = [...wanted].map(() => '?').join(', ')
    const rows = db
      .prepare(`SELECT id, name, kind, pinned FROM entities WHERE session_id = ? AND id IN (${placeholders})`)
      .all(sessionId, ...wanted) as Record<string, unknown>[]
    for (const row of rows) {
      nodes.push({
        id: row.id as number,
        name: row.name as string,
        kind: row.kind as EntityKind,
        pinned: fromSqlBoolean(row.pinned),
      })
    }
  }

  return { nodes, edges }
}

export function queryTimeline(
  db: DatabaseSync,
  sessionId: number,
  filter: TimelineFilter,
): Page<TimelineEntry> {
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 50
  const clauses = ['session_id = ?']
  const values: SQLInputValue[] = [sessionId]
  if (filter.entityId !== undefined) {
    clauses.push('entity_id = ?')
    values.push(filter.entityId)
  }

  const where = clauses.join(' AND ')
  const entries: TimelineEntry[] = []

  const factRows = db
    .prepare(
      `SELECT valid_from, valid_until, entity_id, content, source_turn
         FROM facts WHERE ${where}`,
    )
    .all(...values) as Record<string, unknown>[]
  for (const row of factRows) {
    entries.push({
      atSeq: row.valid_from as number,
      kind: 'factAdded',
      entityId: row.entity_id as number,
      content: row.content as string,
      sourceTurn: (row.source_turn as number | null) ?? null,
    })
    if (row.valid_until !== null) {
      entries.push({
        atSeq: row.valid_until as number,
        kind: 'factSuperseded',
        entityId: row.entity_id as number,
        content: row.content as string,
        sourceTurn: (row.source_turn as number | null) ?? null,
      })
    }
  }

  // relations 的实体过滤是两端任一命中，与 facts 的 entity_id 列不同
  const relationWhere =
    filter.entityId === undefined
      ? 'session_id = ?'
      : 'session_id = ? AND (from_entity_id = ? OR to_entity_id = ?)'
  const relationValues: SQLInputValue[] =
    filter.entityId === undefined ? [sessionId] : [sessionId, filter.entityId, filter.entityId]
  const relationRows = db
    .prepare(
      `SELECT valid_from, valid_until, from_entity_id, content, source_turn
         FROM relations WHERE ${relationWhere}`,
    )
    .all(...relationValues) as Record<string, unknown>[]
  for (const row of relationRows) {
    entries.push({
      atSeq: row.valid_from as number,
      kind: 'relationAdded',
      entityId: row.from_entity_id as number,
      content: row.content as string,
      sourceTurn: (row.source_turn as number | null) ?? null,
    })
    if (row.valid_until !== null) {
      entries.push({
        atSeq: row.valid_until as number,
        kind: 'relationSuperseded',
        entityId: row.from_entity_id as number,
        content: row.content as string,
        sourceTurn: (row.source_turn as number | null) ?? null,
      })
    }
  }

  entries.sort((left, right) => left.atSeq - right.atSeq || left.kind.localeCompare(right.kind))
  const from = filter.from ?? Number.NEGATIVE_INFINITY
  const to = filter.to ?? Number.POSITIVE_INFINITY
  return paginate(entries.filter((entry) => entry.atSeq >= from && entry.atSeq <= to), page, pageSize)
}

export function queryTurns(db: DatabaseSync, sessionId: number, filter: TurnFilter): Page<Turn> {
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 50
  const clauses = ['session_id = ?']
  const values: SQLInputValue[] = [sessionId]
  if (filter.fromSeq !== undefined) {
    clauses.push('seq >= ?')
    values.push(filter.fromSeq)
  }
  if (filter.toSeq !== undefined) {
    clauses.push('seq <= ?')
    values.push(filter.toSeq)
  }

  const where = clauses.join(' AND ')
  const total = readInt(db, `SELECT COUNT(*) AS n FROM turns WHERE ${where}`, ...values)
  const rows = db
    .prepare(
      `SELECT id, seq, role, speaker, content, token_count
         FROM turns WHERE ${where} ORDER BY seq LIMIT ? OFFSET ?`,
    )
    .all(...values, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]

  return {
    items: rows.map((row) => ({
      id: row.id as number,
      seq: row.seq as number,
      role: row.role as Turn['role'],
      speaker: (row.speaker as string | null) ?? null,
      content: row.content as string,
      tokenCount: row.token_count as number,
    })),
    total,
    page,
    pageSize,
  }
}

export function factHistory(
  db: DatabaseSync,
  sessionId: number,
  factId: number,
): Page<MemoryChange> {
  return listChanges(db, sessionId, { table: 'facts', rowId: factId, pageSize: 1000 })
}
