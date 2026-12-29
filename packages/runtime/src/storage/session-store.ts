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

  /** 日志可降级。更新缓存水位前先排除在两次提交间发生的其他写入。 */
  record(write: () => void): void {
    try {
      transaction(this.db, () => {
        const current = this.unchanged() ? this.snapshot : undefined
        write()
        if (current) current.revision = this.revision()
      })
    } catch {
      this.snapshot = undefined
    }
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
