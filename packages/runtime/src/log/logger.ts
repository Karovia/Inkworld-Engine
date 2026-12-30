import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { statement } from '../storage/sqlite.js'
import { decodeLogPayload } from './payload.js'
import { stripHeavyFields, type LogLevel } from './levels.js'
// Page<T> 由 T11 的 storage/changes.ts 定义并导出，不在此重复定义 ——
// 两个结构相同但独立演化的同名类型迟早会分叉
import { pagination, type Page } from '../storage/changes.js'

export const EVENT_TYPES = [
  'turn_started',
  'context_assembled',
  'model_called',
  'rule_checked',
  'regenerated',
  'reply_committed',
  'compression_triggered',
  'extraction_completed',
  'conflict_resolved',
  'memory_written',
  'warning',
] as const
export type EventType = (typeof EVENT_TYPES)[number]

export interface LogEvent {
  id: number
  turnSeq: number
  sequence: number
  type: EventType
  payload: unknown
  durationMs: number | null
  createdAt: string
}

export interface EventFilter {
  type?: EventType
  turnSeq?: number
  minDurationMs?: number
  page?: number
  pageSize?: number
}

export interface LoggerOptions {
  db: DatabaseSync
  sessionId: number
  level: LogLevel
  /** 只有最近这么多轮保留 full 载荷 */
  fullRetentionTurns: number
}

export class Logger {
  private readonly options: LoggerOptions

  /** 关闭日志时无需构造诊断清单，警告仍写入。 */
  get capturesContext(): boolean { return this.options.level !== 'off' }

  constructor(options: LoggerOptions) {
    this.options = options
  }

  /**
   * 记一条事件。返回事件 id，写不进去时返回 null。
   *
   * 日志不许拖垮游戏：任何异常都在这里被吞掉并降级，
   * 绝不因为日志写失败而中断玩家的对局。见 PRD §8.6
   */
  record(
    turnSeq: number,
    type: EventType,
    payload: unknown,
    durationMs?: number,
  ): number | null {
    // warning 无论什么档都要记 —— 降级不许静默
    if (this.options.level === 'off' && type !== 'warning') return null

    try {
      const { db, sessionId, level } = this.options
      const stored = level === 'full' ? payload : stripHeavyFields(type, payload)
      const full = level === 'full' && (type === 'context_assembled' || type === 'model_called')
      const result = statement(db, `
        INSERT INTO log_events
          (session_id, turn_seq, sequence, type, payload, full_payload, duration_ms, created_at)
        SELECT ?, ?, COALESCE(MAX(sequence), 0) + 1, ?, ?, ?, ?, datetime('now')
          FROM log_events WHERE session_id = ? AND turn_seq = ?`)
        .run(sessionId, turnSeq, type, JSON.stringify(stored), full ? 1 : 0, durationMs ?? null,
          sessionId, turnSeq)
      return Number(result.lastInsertRowid)
    } catch {
      // 连 warning 都写不进去时静默放弃，否则会无限递归
      return null
    }
  }

  warn(turnSeq: number, message: string, detail: unknown): void {
    this.record(turnSeq, 'warning', { message, detail })
  }

  listTurn(turnSeq: number): LogEvent[] {
    return this.query({ turnSeq, pageSize: 1000 }).items
  }

  query(filter: EventFilter): Page<LogEvent> {
    const { page, pageSize } = pagination(filter)
    const clauses = ['session_id = ?']
    const values: SQLInputValue[] = [this.options.sessionId]

    if (filter.type !== undefined) {
      clauses.push('type = ?')
      values.push(filter.type as SQLInputValue)
    }
    if (filter.turnSeq !== undefined) {
      clauses.push('turn_seq = ?')
      values.push(filter.turnSeq as SQLInputValue)
    }
    if (filter.minDurationMs !== undefined) {
      clauses.push('duration_ms >= ?')
      values.push(filter.minDurationMs as SQLInputValue)
    }

    const where = clauses.join(' AND ')
    let total = 0
    let rows: Record<string, unknown>[] = []
    try {
      const countRow = this.options.db
        .prepare(`SELECT COUNT(*) AS total FROM log_events WHERE ${where}`)
        .get(...values) as { total: number }
      total = countRow.total
      rows = this.options.db
        .prepare(
          `SELECT id, turn_seq, sequence, type, payload, duration_ms, created_at
             FROM log_events WHERE ${where}
            ORDER BY turn_seq ASC, sequence ASC
            LIMIT ? OFFSET ?`,
        )
        .all(...values, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]
    } catch {
      return { items: [], total: 0, page, pageSize }
    }

    return {
      items: rows.map((row) => ({
        id: row.id as number,
        turnSeq: row.turn_seq as number,
        sequence: row.sequence as number,
        type: row.type as EventType,
        payload: decodeLogPayload(row.type as string, row.payload as string),
        durationMs: (row.duration_ms as number | null) ?? null,
        createdAt: row.created_at as string,
      })),
      total,
      page,
      pageSize,
    }
  }

  /** 把超出保留窗口的 full 载荷降级为 summary 形态，长期玩下去文件不失控 */
  pruneFullPayloads(currentSeq: number): void {
    const boundary = currentSeq - this.options.fullRetentionTurns
    if (boundary <= 0) return
    const inTransaction = this.options.db.isTransaction

    try {
      // 部分索引只包含尚未剥离的 full 行。换档、重开、跨轮次清理都不需要回扫历史。
      statement(this.options.db, `
        UPDATE log_events SET full_payload = 0,
          payload = CASE type
            WHEN 'context_assembled' THEN json_remove(payload, '$.messages')
            WHEN 'model_called' THEN json_remove(payload, '$.prompt')
            ELSE payload END
        WHERE full_payload = 1 AND session_id = ? AND turn_seq < ?`)
        .run(this.options.sessionId, boundary)
    } catch {
      if (inTransaction && !this.options.db.isTransaction) return
      this.warn(currentSeq, '完整日志清理失败，下次继续尝试', { boundary })
    }
  }
}
