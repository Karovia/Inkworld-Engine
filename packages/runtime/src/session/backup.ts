import { chmodSync, linkSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { InkWorldError } from '@inkworld/core'
import { asV2Context } from '../log/payload.js'
import { transaction } from '../storage/sqlite.js'
import { SCHEMA_VERSION } from '../storage/schema.js'

export interface BackupOptions {
  /** 默认保留当前格式。给 SDK 0.2 或 0.3 使用的独立副本可指定 2。 */
  schemaVersion?: 2 | typeof SCHEMA_VERSION
}

// 仅转换已备份到临时文件的数据库，不接触源存档。每批有界，避免大存档常驻内存。
function convertToV2(copy: DatabaseSync) {
  if (copy.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND lower(tbl_name) IN ('log_events','schema_meta')").get()) {
    throw new InkWorldError('兼容副本不能改写带有自定义日志或版本触发器的存档。请使用普通备份。', 'BACKUP_TRIGGER')
  }
  // 目标只发布主文件，转换时不依赖另一个 WAL 文件。
  copy.exec('PRAGMA journal_mode = DELETE')
  transaction(copy, () => {
    const next = copy.prepare(`SELECT id, payload FROM log_events
      WHERE id >= ? AND type='context_assembled' ORDER BY id LIMIT 16`)
    const update = copy.prepare('UPDATE log_events SET payload = ? WHERE id = ?')
    let cursor = Number.MIN_SAFE_INTEGER
    for (;;) {
      const batch = next.all(cursor)
      if (!batch.length) break
      for (const row of batch) {
        const id = row.id as number
        cursor = id + 1
        const payload = asV2Context(row.payload as string)
        if (payload !== undefined) update.run(payload, id)
      }
    }
    const changed = copy.prepare("UPDATE schema_meta SET value='2' WHERE key='schemaVersion' AND value=?")
      .run(String(SCHEMA_VERSION)).changes
    if (changed !== 1) throw new InkWorldError('备份中的存档版本不匹配。', 'BACKUP_INVALID')
  })
}

/** 包含 WAL 中的已提交内容。先在目标目录验证独立副本，再原子地创建新文件。 */
export async function backupTo(
  db: DatabaseSync, destination: string, version: BackupOptions['schemaVersion'] = SCHEMA_VERSION,
): Promise<void> {
  if (version !== 2 && version !== SCHEMA_VERSION) {
    throw new InkWorldError('备份 schemaVersion 必须是 2 或 3。', 'INVALID_BACKUP_VERSION')
  }
  const target = resolve(destination)
  const dir = mkdtempSync(join(dirname(target), '.inkworld-backup-'))
  const temp = join(dir, 'save.db')
  try {
    await backup(db, temp)
    chmodSync(temp, 0o600)
    const copy = new DatabaseSync(temp, { readOnly: version !== 2 })
    try {
      if (version === 2) convertToV2(copy)
      if (copy.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
          copy.prepare('PRAGMA foreign_key_check').get()) {
        throw new InkWorldError('备份未通过完整性校验，未创建目标文件。', 'BACKUP_INVALID')
      }
    } finally {
      copy.close()
    }
    try {
      linkSync(temp, target)
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new InkWorldError('备份目标已存在，请选择新的文件名。', 'BACKUP_EXISTS')
      }
      throw cause
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
