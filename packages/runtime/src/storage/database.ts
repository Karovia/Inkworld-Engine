import { DatabaseSync } from 'node:sqlite'
import { InkWorldError } from '@inkworld/core'
import { SCHEMA_VERSION, createSchema } from './schema.js'

export { SCHEMA_VERSION }

export interface OpenOptions {
  path: string
}

/**
 * 打开存档。校验完整性后建表。
 *
 * 损坏时拒绝打开而不尝试恢复：读出半个错乱的世界比打不开更糟。
 * 见 PRD §9.4
 */
export function openDatabase(options: OpenOptions): DatabaseSync {
  let db: DatabaseSync
  try {
    db = new DatabaseSync(options.path)
  } catch (cause) {
    throw new InkWorldError(
      `存档打不开：${options.path}。文件可能已损坏或不是 SQLite 存档。原始错误：${String(cause)}`,
      'SAVE_UNREADABLE',
    )
  }

  let verdict: unknown
  try {
    verdict = db.prepare('PRAGMA integrity_check').get()
  } catch (cause) {
    db.close()
    throw new InkWorldError(
      `存档已损坏，拒绝打开：${options.path}。原始错误：${String(cause)}`,
      'SAVE_CORRUPT',
    )
  }

  const result = (verdict as { integrity_check?: string } | undefined)?.integrity_check
  if (result !== 'ok') {
    db.close()
    throw new InkWorldError(
      `存档已损坏，拒绝打开：${options.path}。integrity_check 返回 ${String(result)}。` +
        `引擎不做「尽力恢复」——半个错乱的世界比打不开更糟。`,
      'SAVE_CORRUPT',
    )
  }

  try {
    db.exec('PRAGMA foreign_keys = ON')
    createSchema(db)
    // WAL 减少反复写回相同页，保留 FULL 的每次提交同步；内存库自动维持 memory。
    db.exec(`PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA wal_autocheckpoint = 4096;
      PRAGMA cache_size = -8192`)
    return db
  } catch (cause) {
    db.close()
    throw cause
  }
}

export function closeDatabase(db: DatabaseSync): void {
  db.close()
}
