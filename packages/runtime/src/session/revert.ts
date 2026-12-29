import type { DatabaseSync } from 'node:sqlite'
import { InkWorldError } from '@inkworld/core'
import { transaction } from '../storage/sqlite.js'
import type { memoryApi, WriteOptions } from './memory.js'

const truncated = /…\[截断 \d+ 字符 sha256:[0-9a-f]{16}\]$/u

function refuse(reason: string): never {
  throw new InkWorldError(`无法安全撤销：${reason}。请查阅 log.changes 后手工纠正。`, 'REVERT_UNSAFE')
}

/**
 * 只撤销末次尚未被后续写入依赖的文本纠错。原文、时序、外键和摘要不在撤销范围内。
 * 使用正常的 SDK 写入路径生成新的审计行，历史不变。
 */
export function revert(
  db: DatabaseSync,
  sessionId: number,
  memory: ReturnType<typeof memoryApi>,
  changeId: number,
  options: WriteOptions = {},
): void {
  transaction(db, () => {
    const row = db.prepare(`
      SELECT id, table_name, row_id, field, before_value, after_value, op
        FROM memory_changes WHERE session_id = ? ORDER BY id DESC LIMIT 1`
    ).get(sessionId)
    if (!row || row.id !== changeId) refuse('找不到变更或已有后续写入')
    if (row.op !== 'update' || row.field !== 'content' ||
        typeof row.before_value !== 'string' || typeof row.after_value !== 'string') {
      refuse('仅支持撤销最近一次对事实、关系或设定的 content 更新')
    }
    if (truncated.test(row.before_value) || truncated.test(row.after_value)) refuse('原值过长，审计中已截断')
    const target = row.table_name
    if (target !== 'facts' && target !== 'relations' && target !== 'lore') refuse('此表不支持撤销')
    const id = Number(row.row_id)
    if (memory[target].get(id).content !== row.after_value) refuse('现值与变更记录不一致')
    memory[target].update(id, { content: row.before_value }, {
      actor: options.actor ?? 'agent', reason: options.reason ?? `撤销变更 #${changeId}`,
    })
  })
}
