import type { Summary } from '@inkworld/core'
import { recordInsert, type WriteContext } from './changes.js'
import { fromSqlJson, toSqlJson } from './rows.js'

export type NewSummary = Omit<Summary, 'id'>

/** 摘要是缓存不是唯一真相（PRD §4.3）：可丢掉重做，所以只有插入 */
export function insertSummary(context: WriteContext, summary: NewSummary): number {
  context.db
    .prepare(
      `INSERT INTO summaries (session_id, level, covers_from_seq, covers_to_seq, content,
         token_count, source_summary_ids, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    )
    .run(
      context.sessionId,
      summary.level,
      summary.coversFromSeq,
      summary.coversToSeq,
      summary.content,
      summary.tokenCount,
      toSqlJson(summary.sourceSummaryIds),
    )
  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'summaries', id, { ...summary })
  return id
}

export function readSummary(context: WriteContext, summaryId: number): Summary {
  const row = context.db
    .prepare(
      `SELECT id, level, covers_from_seq, covers_to_seq, content, token_count, source_summary_ids
         FROM summaries WHERE id = ? AND session_id = ?`,
    )
    .get(summaryId, context.sessionId) as Record<string, unknown> | undefined
  if (row === undefined) {
    throw new Error(`读不到 summaries 的第 ${summaryId} 条现值`)
  }
  return {
    id: row.id as number,
    level: row.level as number,
    coversFromSeq: row.covers_from_seq as number,
    coversToSeq: row.covers_to_seq as number,
    content: row.content as string,
    tokenCount: row.token_count as number,
    sourceSummaryIds: fromSqlJson<number[]>(row.source_summary_ids, []),
  }
}
