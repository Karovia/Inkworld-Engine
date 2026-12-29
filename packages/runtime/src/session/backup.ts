import { chmodSync, linkSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { InkWorldError } from '@inkworld/core'

/** 包含 WAL 中的已提交内容。先在目标目录验证独立副本，再原子地创建新文件。 */
export async function backupTo(db: DatabaseSync, destination: string): Promise<void> {
  const target = resolve(destination)
  const dir = mkdtempSync(join(dirname(target), '.inkworld-backup-'))
  const temp = join(dir, 'save.db')
  try {
    await backup(db, temp)
    chmodSync(temp, 0o600)
    const copy = new DatabaseSync(temp, { readOnly: true })
    try {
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
