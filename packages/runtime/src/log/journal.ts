import type { EventType, Logger } from './logger.js'

/**
 * 同轮诊断事件集中提交。日志单独落库，哪怕日志触发器回滚整个事务，
 * 也无法撤销已经写好的原文和字段变更。
 */
export class TurnJournal {
  private readonly events: [number, EventType, unknown, number?][] = []

  record(seq: number, type: EventType, payload: unknown, durationMs?: number): void {
    if (durationMs === undefined) this.events.push([seq, type, payload])
    else this.events.push([seq, type, payload, durationMs])
  }

  warn(seq: number, message: string, detail: unknown): void {
    this.record(seq, 'warning', { message, detail })
  }

  flush(logger: Logger): void {
    for (const [seq, type, payload, duration] of this.events) {
      logger.record(seq, type, payload, duration)
    }
  }
}
