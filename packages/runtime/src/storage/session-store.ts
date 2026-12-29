import type { DatabaseSync } from 'node:sqlite'
import { InkWorldError, type SessionState } from '@inkworld/core'
import { loadSessionState } from './turns.js'
import { statement, transaction } from './sqlite.js'

type Revision = { local: number; external: number }

/**
 * 每条连接最多持有一份快照。total_changes 观测同连接的 SDK / 直接 SQL 写入，
 * data_version 观测其他连接提交。版本变化后从存档重建，绝不复用旧的上下文。
 * 此处返回的引用只供会话内部使用，不能交给外部 provider 或用户。
 */
export class SessionStore {
  private snapshot: { state: SessionState; revision: Revision } | undefined

  constructor(private readonly db: DatabaseSync, private readonly sessionId: number) {}

  /** 只在 read 之后使用。未提交的事务不参与预览缓存。 */
  get cacheVersion(): object | undefined {
    return this.db.isTransaction ? undefined : this.snapshot?.revision
  }

  private revision(): Revision {
    return statement(
      this.db,
      'SELECT total_changes() AS local, data_version AS external FROM pragma_data_version',
    ).get() as Revision
  }

  private unchanged(): boolean {
    if (!this.snapshot) return false
    const { local, external } = this.revision()
    return this.snapshot.revision.local === local && this.snapshot.revision.external === external
  }

  read(): SessionState {
    // 宿主事务可能回滚，其中看到的未提交视图不能放进缓存。
    if (this.db.isTransaction) return loadSessionState(this.db, this.sessionId)
    if (this.snapshot && this.unchanged()) return this.snapshot.state
    this.snapshot = transaction(this.db, () => ({
      state: loadSessionState(this.db, this.sessionId),
      revision: this.revision(),
    }))
    return this.snapshot.state
  }

  private hasTriggers(): boolean {
    return !!statement(this.db, `
      SELECT 1 FROM sqlite_schema WHERE type = 'trigger'
      UNION ALL
      SELECT 1 FROM sqlite_temp_schema WHERE type = 'trigger'
      LIMIT 1`).get()
  }

  /** 日志可降级。更新缓存水位前先排除在两次提交间发生的其他写入。 */
  record(write: () => void): void {
    try {
      transaction(this.db, () => {
        const current = this.unchanged() ? this.snapshot : undefined
        write()
        // 宿主的日志触发器也可能修改记忆表，不能用新的水位掩盖间接写入。
        if (current) {
          if (this.hasTriggers()) this.snapshot = undefined
          else current.revision = this.revision()
        }
      })
    } catch {
      this.snapshot = undefined
    }
  }

  /**
   * 原文已独立提交。通常把抽取和日志合并为第二次落盘。宿主若自定义了触发器，
   * 仍单独运行它们，避免 RAISE(ROLLBACK) 或触发器副作用波及抽取事务。
   * apply 只做同步数据库写入，不调用 provider。日志导致整个事务回滚时只恢复一次抽取。
   */
  writeExtraction<T>(state: SessionState, apply: (target: SessionState) => T, record: (events: T) => void) {
    const revision = this.snapshot?.revision
    const summaryCount = state.summaries.length
    let separate = false
    let recording = false
    let events!: T
    try {
      this.write(state, () => {
        events = apply(state)
        separate = this.hasTriggers()
        if (separate) return
        recording = true
        record(events)
      })
    } catch (cause) {
      if (!recording || !revision || this.db.isTransaction) throw cause
      // 写入失败已使快照失效。丢弃未提交的增量，在新快照上核对外部版本及覆盖边界，
      // 不能在其他连接接手存档后重放，也不能在提交结果不明时重复追加摘要。
      const fresh = this.read()
      if (this.snapshot?.revision.external !== revision.external ||
          fresh.currentSeq !== state.currentSeq || fresh.summaries.length !== summaryCount) {
        throw new InkWorldError('抽取恢复时存档已变化，跳过过期结果。', 'SESSION_CONFLICT')
      }
      this.write(fresh, () => { apply(fresh) })
      return
    }
    if (separate) this.record(() => record(events))
  }

  /** 在同一短事务内核对版本、写入、增量更新快照。失败时直接丢弃内存副本。 */
  write(state: SessionState, apply: () => void): void {
    if (this.db.isTransaction) {
      throw new InkWorldError('请在外部事务结束后再运行 turn。', 'TURN_IN_TRANSACTION')
    }
    try {
      transaction(this.db, () => {
        if (!this.snapshot || this.snapshot.state !== state || !this.unchanged()) {
          throw new InkWorldError(
            '生成时存档发生了其他写入，已停止提交过期结果。请刷新后重新发起本轮。',
            'SESSION_CONFLICT',
          )
        }
        apply()
        this.snapshot.revision = this.revision()
      })
    } catch (cause) {
      this.snapshot = undefined
      throw cause
    }
  }
}
