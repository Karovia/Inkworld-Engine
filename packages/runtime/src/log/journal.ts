import type { DatabaseSync } from 'node:sqlite'
import type { EventType, Logger } from './logger.js'

/** 同轮事件先存内存。抽取成功事件只有在对应事务提交后才可见。 */
export class TurnJournal {
  private readonly events: [number, EventType, unknown, number?][] = []

  record(seq: number, type: EventType, payload: unknown, durationMs?: number): void {
    if (durationMs === undefined) this.events.push([seq, type, payload])
    else this.events.push([seq, type, payload, durationMs])
  }

  warn(seq: number, message: string, detail: unknown): void {
    this.record(seq, 'warning', { message, detail })
  }

  /** 同一事务中遇到整笔回滚后立刻停止，后续事件不能单独自动提交。 */
  flush(logger: Logger, db: DatabaseSync): void {
    for (const [seq, type, payload, duration] of this.events) {
      logger.record(seq, type, payload, duration)
      if (!db.isTransaction) throw new Error('日志事务已回滚')
    }
  }
}
