import type { DatabaseSync } from 'node:sqlite'
import { InkWorldError } from '@inkworld/core'
import { transaction } from './sqlite.js'

// v3 在上下文日志中增加可逆的压缩记录。无需批量重写 v1 或 v2 的历史事件。
export const SCHEMA_VERSION = 3

/**
 * 全部建表 DDL。约定：
 * - 布尔存 INTEGER 0/1
 * - 数组与对象存 JSON 文本
 * - order 是 SQL 保留字，必须写成 "order"
 */
const STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS schema_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS sessions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL,
     rule_file_path TEXT,
     play_mode TEXT NOT NULL DEFAULT 'ensemble',
     budget_total INTEGER NOT NULL,
     budget_shares TEXT NOT NULL,
     scan_depth INTEGER NOT NULL,
     summaries_per_level INTEGER NOT NULL,
     log_level TEXT NOT NULL DEFAULT 'summary',
     current_seq INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS turns (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     seq INTEGER NOT NULL,
     role TEXT NOT NULL,
     speaker TEXT,
     content TEXT NOT NULL,
     token_count INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (session_id, seq)
   )`,

  `CREATE TABLE IF NOT EXISTS summaries (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     level INTEGER NOT NULL,
     covers_from_seq INTEGER NOT NULL,
     covers_to_seq INTEGER NOT NULL,
     content TEXT NOT NULL,
     token_count INTEGER NOT NULL,
     source_summary_ids TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS entities (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     name TEXT NOT NULL,
     kind TEXT NOT NULL,
     aliases TEXT NOT NULL DEFAULT '[]',
     description TEXT,
     pinned INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (session_id, name)
   )`,

  `CREATE TABLE IF NOT EXISTS facts (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     entity_id INTEGER NOT NULL REFERENCES entities(id),
     content TEXT NOT NULL,
     believed_by INTEGER REFERENCES entities(id),
     keys TEXT NOT NULL DEFAULT '[]',
     always INTEGER NOT NULL DEFAULT 0,
     position TEXT NOT NULL,
     depth INTEGER,
     "order" INTEGER NOT NULL DEFAULT 100,
     enabled INTEGER NOT NULL DEFAULT 1,
     valid_from INTEGER NOT NULL,
     valid_until INTEGER,
     superseded_by INTEGER REFERENCES facts(id),
     source_turn INTEGER,
     source_quote TEXT,
     confidence TEXT NOT NULL DEFAULT 'high'
   )`,

  `CREATE INDEX IF NOT EXISTS idx_facts_entity ON facts (session_id, entity_id)`,
  `CREATE INDEX IF NOT EXISTS idx_facts_valid ON facts (session_id, valid_from, valid_until)`,

  `CREATE TABLE IF NOT EXISTS relations (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     from_entity_id INTEGER NOT NULL REFERENCES entities(id),
     to_entity_id INTEGER NOT NULL REFERENCES entities(id),
     kind TEXT NOT NULL,
     content TEXT NOT NULL,
     believed_by INTEGER REFERENCES entities(id),
     keys TEXT NOT NULL DEFAULT '[]',
     always INTEGER NOT NULL DEFAULT 0,
     position TEXT NOT NULL,
     depth INTEGER,
     "order" INTEGER NOT NULL DEFAULT 100,
     enabled INTEGER NOT NULL DEFAULT 1,
     valid_from INTEGER NOT NULL,
     valid_until INTEGER,
     superseded_by INTEGER REFERENCES relations(id),
     source_turn INTEGER,
     source_quote TEXT,
     confidence TEXT NOT NULL DEFAULT 'high'
   )`,

  `CREATE INDEX IF NOT EXISTS idx_relations_ends
     ON relations (session_id, from_entity_id, to_entity_id)`,

  `CREATE TABLE IF NOT EXISTS lore (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     content TEXT NOT NULL,
     hard INTEGER NOT NULL DEFAULT 0,
     forbid TEXT NOT NULL DEFAULT '[]',
     keys TEXT NOT NULL DEFAULT '[]',
     always INTEGER NOT NULL DEFAULT 1,
     position TEXT NOT NULL DEFAULT 'systemTop',
     depth INTEGER,
     "order" INTEGER NOT NULL DEFAULT 10,
     enabled INTEGER NOT NULL DEFAULT 1
   )`,

  `CREATE TABLE IF NOT EXISTS memory_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     turn_seq INTEGER NOT NULL,
     event_id INTEGER,
     table_name TEXT NOT NULL,
     row_id INTEGER NOT NULL,
     field TEXT NOT NULL,
     before_value TEXT,
     after_value TEXT,
     op TEXT NOT NULL,
     actor TEXT NOT NULL,
     reason TEXT,
     created_at TEXT NOT NULL
   )`,

  `CREATE INDEX IF NOT EXISTS idx_changes_row
     ON memory_changes (session_id, table_name, row_id)`,

  `CREATE TABLE IF NOT EXISTS log_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     turn_seq INTEGER NOT NULL,
     sequence INTEGER NOT NULL,
     type TEXT NOT NULL,
     payload TEXT NOT NULL,
     full_payload INTEGER NOT NULL DEFAULT 0,
     duration_ms INTEGER,
     created_at TEXT NOT NULL
   )`,

  `CREATE INDEX IF NOT EXISTS idx_events_turn
     ON log_events (session_id, turn_seq, sequence)`,
]

export function createSchema(db: DatabaseSync): void {
  transaction(db, () => {
    for (const statement of STATEMENTS) db.exec(statement)
    const existing = db.prepare(
      "SELECT value FROM schema_meta WHERE key = 'schemaVersion'",
    ).get() as { value: string } | undefined
    if (existing && !['1', '2', String(SCHEMA_VERSION)].includes(existing.value)) {
      throw new InkWorldError(
        `不支持存档版本 ${existing.value}。当前引擎支持版本 1 至 ${SCHEMA_VERSION}，请检查引擎版本。`,
        'UNSUPPORTED_SCHEMA',
      )
    }

    // 旧版本没有标志位，只在迁移时扫描一次。保留原 payload、事件 id 及时间顺序。
    if (!db.prepare("SELECT 1 FROM pragma_table_info('log_events') WHERE name='full_payload'").get()) {
      db.exec(`ALTER TABLE log_events ADD COLUMN full_payload INTEGER NOT NULL DEFAULT 0;
        UPDATE log_events SET full_payload = 1
        WHERE CASE WHEN json_valid(payload) THEN
          (type = 'context_assembled' AND json_type(payload, '$.messages') IS NOT NULL)
          OR (type = 'model_called' AND json_type(payload, '$.prompt') IS NOT NULL)
        END`)
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_events_full
      ON log_events (session_id, turn_seq) WHERE full_payload = 1`)
    if (existing?.value !== String(SCHEMA_VERSION)) {
      db.prepare(
        `INSERT INTO schema_meta (key, value) VALUES ('schemaVersion', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(String(SCHEMA_VERSION))
    }
  })
}
