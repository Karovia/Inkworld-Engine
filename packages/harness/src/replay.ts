import type { DatabaseSync } from 'node:sqlite'
import { InkWorldError, type Message } from '@inkworld/core'

/** 从日志里还原出的一轮：给了模型什么、模型回了什么 */
export interface ReplayRecord {
  turnSeq: number
  prompt: Message[]
  reply: string
}

/**
 * 用 full 档日志重建整局的「输入 → 回复」序列。
 * summary 档剥掉了 prompt，无法重放 —— 必须明确报错而非静默产出错误结果。
 */
export function replayFromLog(db: DatabaseSync, sessionId: number): ReplayRecord[] {
  const rows = db
    .prepare(
      `SELECT turn_seq, type, payload FROM log_events
        WHERE session_id = ? AND type IN ('model_called', 'reply_committed')
        ORDER BY turn_seq ASC, sequence ASC`,
    )
    .all(sessionId) as { turn_seq: number; type: string; payload: string }[]

  const records: ReplayRecord[] = []
  let pendingPrompt: Message[] | null = null
  let pendingSeq = 0

  for (const row of rows) {
    const payload = JSON.parse(row.payload) as {
      prompt?: Message[]
      reply?: string
    }
    if (row.type === 'model_called') {
      if (payload.prompt === undefined) {
        throw new InkWorldError(
          '这份日志是 summary 档：model_called 的 prompt 已被剥离，无法重放。' +
            '要可重放的日志请用 full 档开局（logLevel: "full"）。',
          'REPLAY_UNAVAILABLE',
        )
      }
      pendingPrompt = payload.prompt
      pendingSeq = row.turn_seq
    } else if (row.type === 'reply_committed' && pendingPrompt !== null) {
      records.push({ turnSeq: pendingSeq, prompt: pendingPrompt, reply: payload.reply ?? '' })
      pendingPrompt = null
    }
  }

  return records
}
