import type { DatabaseSync } from 'node:sqlite'

export const SCHEMA_VERSION = 1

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
     duration_ms INTEGER,
     created_at TEXT NOT NULL
   )`,

  `CREATE INDEX IF NOT EXISTS idx_events_turn
     ON log_events (session_id, turn_seq, sequence)`,
]

export function createSchema(db: DatabaseSync): void {
  for (const statement of STATEMENTS) {
    db.exec(statement)
  }
  db.prepare(
    `INSERT INTO schema_meta (key, value) VALUES ('schemaVersion', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(SCHEMA_VERSION))
}
