import type { DatabaseSync } from 'node:sqlite'
import type { Entity, Fact, LoreEntry, Relation, SessionState, Summary, Turn } from '@inkworld/core'
import { recordInsert, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson } from './rows.js'

export type NewTurn = Omit<Turn, 'id'>

/** 原文永不删除（PRD §4.2），所以 turns 只有插入，没有 update */
export function insertTurn(context: WriteContext, turn: NewTurn): number {
  context.db
    .prepare(
      `INSERT INTO turns (session_id, seq, role, speaker, content, token_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
    )
    .run(
      context.sessionId,
      turn.seq,
      turn.role,
      turn.speaker,
      turn.content,
      turn.tokenCount,
    )
  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'turns', id, { ...turn })
  return id
}

/**
 * 把七张表读成内核四函数的统一输入。
 * currentSeq 取 sessions.current_seq；turns / summaries 只取全部行，
 * 「按时间点裁剪」是内核 filterVisible 的职责，装载不做。
 */
export function loadSessionState(db: DatabaseSync, sessionId: number): SessionState {
  const session = db
    .prepare('SELECT current_seq FROM sessions WHERE id = ?')
    .get(sessionId) as { current_seq: number } | undefined
  if (session === undefined) {
    throw new Error(`loadSessionState: 找不到会话 ${sessionId}`)
  }

  const entities = (
    db
      .prepare(
        `SELECT id, name, kind, aliases, description, pinned
           FROM entities WHERE session_id = ? ORDER BY id`,
      )
      .all(sessionId) as Record<string, unknown>[]
  ).map((row) => ({
    id: row.id as number,
    name: row.name as string,
    kind: row.kind as Entity['kind'],
    aliases: fromSqlJson<string[]>(row.aliases, []),
    description: (row.description as string | null) ?? null,
    pinned: fromSqlBoolean(row.pinned),
  }))

  const facts = (
    db
      .prepare(
        `SELECT id, entity_id, content, believed_by, keys, always, position, depth,
                "order" AS ord, enabled, valid_from, valid_until, superseded_by,
                source_turn, source_quote, confidence
           FROM facts WHERE session_id = ? ORDER BY id`,
      )
      .all(sessionId) as Record<string, unknown>[]
  ).map((row) => ({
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
  }))

  const relations = (
    db
      .prepare(
        `SELECT id, from_entity_id, to_entity_id, kind, content, believed_by, keys, always,
                position, depth, "order" AS ord, enabled, valid_from, valid_until,
                superseded_by, source_turn, source_quote, confidence
           FROM relations WHERE session_id = ? ORDER BY id`,
      )
      .all(sessionId) as Record<string, unknown>[]
  ).map((row) => ({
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
  }))

  const lore = (
    db
      .prepare(
        `SELECT id, content, hard, forbid, keys, always, position, depth,
                "order" AS ord, enabled
           FROM lore WHERE session_id = ? ORDER BY id`,
      )
      .all(sessionId) as Record<string, unknown>[]
  ).map((row) => ({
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
  }))

  const turns = (
    db
      .prepare(
        `SELECT id, seq, role, speaker, content, token_count
           FROM turns WHERE session_id = ? ORDER BY seq`,
      )
      .all(sessionId) as Record<string, unknown>[]
  ).map((row) => ({
    id: row.id as number,
    seq: row.seq as number,
    role: row.role as Turn['role'],
    speaker: (row.speaker as string | null) ?? null,
    content: row.content as string,
    tokenCount: row.token_count as number,
  }))

  const summaries = (
    db
      .prepare(
        `SELECT id, level, covers_from_seq, covers_to_seq, content, token_count,
                source_summary_ids
           FROM summaries WHERE session_id = ? ORDER BY id`,
      )
      .all(sessionId) as Record<string, unknown>[]
  ).map((row) => ({
    id: row.id as number,
    level: row.level as number,
    coversFromSeq: row.covers_from_seq as number,
    coversToSeq: row.covers_to_seq as number,
    content: row.content as string,
    tokenCount: row.token_count as number,
    sourceSummaryIds: fromSqlJson<number[]>(row.source_summary_ids, []),
  }))

  return {
    currentSeq: session.current_seq,
    entities,
    facts,
    relations,
    lore,
    turns,
    summaries,
  }
}
