import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SCHEMA_VERSION, closeDatabase, openDatabase } from '../src/storage/database.js'

function tempPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), 'inkworld-')), name)
}

describe('openDatabase', () => {
  it('新文件建出全部表', () => {
    const db = openDatabase({ path: tempPath('new.db') })

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[]
    const names = tables.map((row) => row.name)

    for (const expected of [
      'sessions',
      'turns',
      'summaries',
      'entities',
      'facts',
      'relations',
      'lore',
      'memory_changes',
      'log_events',
      'schema_meta',
    ]) {
      expect(names).toContain(expected)
    }
    closeDatabase(db)
  })

  it('写入 schema 版本号', () => {
    const db = openDatabase({ path: tempPath('versioned.db') })

    const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as
      | { value: string }
      | undefined

    expect(Number(row?.value)).toBe(SCHEMA_VERSION)
    closeDatabase(db)
  })

  it('重复打开同一文件不重复建表也不报错', () => {
    const path = tempPath('reopen.db')
    closeDatabase(openDatabase({ path }))

    const db = openDatabase({ path })
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 })
    closeDatabase(db)
  })

  it('损坏文件拒绝打开并明确报错，不尝试恢复', () => {
    const path = tempPath('corrupt.db')
    writeFileSync(path, `SQLite format 3${String.fromCharCode(0)} 这不是一个合法的数据库文件`)

    expect(() => openDatabase({ path })).toThrowError(/损坏|integrity/i)
  })

  it('order 是保留字，facts 表仍能正常插入与读取', () => {
    const db = openDatabase({ path: tempPath('reserved.db') })
    db.prepare(
      `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
        summaries_per_level, log_level, current_seq, created_at)
       VALUES ('测试', 'ensemble', 8000, '{}', 3, 4, 'summary', 0, '2026-08-20')`,
    ).run()
    db.prepare(
      `INSERT INTO entities (session_id, name, kind, aliases, pinned, created_at, updated_at)
       VALUES (1, '艾莉亚', 'person', '[]', 0, '2026-08-20', '2026-08-20')`,
    ).run()
    db.prepare(
      `INSERT INTO facts (session_id, entity_id, content, keys, always, position, depth,
        "order", enabled, valid_from, confidence)
       VALUES (1, 1, '左臂骨裂', '[]', 0, 'atDepth', 2, 42, 1, 0, 'high')`,
    ).run()

    const row = db.prepare('SELECT "order" AS ord FROM facts').get()

    expect(row).toEqual({ ord: 42 })
    closeDatabase(db)
  })
})

describe('版本兼容', () => {
  it('v1 存档升级保留日志、标记需清理行，重复打开幂等', () => {
    const path = tempPath('old.db')
    const old = openDatabase({ path })
    old.exec(`
      DROP INDEX idx_events_full;
      ALTER TABLE log_events DROP COLUMN full_payload;
      UPDATE schema_meta SET value='1' WHERE key='schemaVersion';
      INSERT INTO sessions (title, budget_total, budget_shares, scan_depth, summaries_per_level, created_at)
        VALUES ('旧局', 8000, '{}', 3, 4, '2026-08-20');
      INSERT INTO log_events (session_id, turn_seq, sequence, type, payload, created_at) VALUES
        (1,1,1,'model_called','{"prompt":[]}', '2026-08-20'),
        (1,1,2,'context_assembled','{"messages":[]}', '2026-08-20'),
        (1,2,1,'model_called','{"promptTokens":2}', '2026-08-20'),
        (1,2,2,'warning','{"message":"保留"}', '2026-08-20');
    `)
    old.close()
    closeDatabase(openDatabase({ path }))
    const db = openDatabase({ path })
    expect(db.prepare('SELECT full_payload AS flag, payload FROM log_events ORDER BY id').all()).toEqual([
      { flag: 1, payload: '{"prompt":[]}' },
      { flag: 1, payload: '{"messages":[]}' },
      { flag: 0, payload: '{"promptTokens":2}' },
      { flag: 0, payload: '{"message":"保留"}' },
    ])
    db.close()
  })

  it('拒绝未来版本，不会把版本号覆盖成当前版本', () => {
    const path = tempPath('future.db')
    const db = openDatabase({ path })
    db.exec("UPDATE schema_meta SET value='999' WHERE key='schemaVersion'")
    db.close()
    expect(() => openDatabase({ path })).toThrowError(/999/)
    expect(() => openDatabase({ path })).toThrowError(/999/)
  })
})
