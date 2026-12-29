import type { DatabaseSync, StatementSync } from 'node:sqlite'

const prepared = new WeakMap<DatabaseSync, Map<string, StatementSync>>()

/** 只缓存参数化热路径语句，不把用户输入拼进 SQL。随数据库连接一起释放。 */
export function statement(db: DatabaseSync, sql: string): StatementSync {
  let cache = prepared.get(db)
  if (!cache) {
    cache = new Map()
    prepared.set(db, cache)
  }
  let query = cache.get(sql)
  if (!query) {
    query = db.prepare(sql)
    cache.set(sql, query)
  }
  return query
}

/** 写事务只包同步落库，不可跨越 provider 的 await。嵌套写用保存点隔离。 */
export function transaction<T>(db: DatabaseSync, write: () => T): T {
  const nested = db.isTransaction
  db.exec(nested ? 'SAVEPOINT inkworld_write' : 'BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec(nested ? 'RELEASE inkworld_write' : 'COMMIT')
    return result
  } catch (cause) {
    if (db.isTransaction) {
      db.exec(nested ? 'ROLLBACK TO inkworld_write; RELEASE inkworld_write' : 'ROLLBACK')
    }
    throw cause
  }
}
