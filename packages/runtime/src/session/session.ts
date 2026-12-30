import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_BUDGET, HISTORY_MODES, InkWorldError, compressionLimits, enumError,
  type BudgetConfig, type HistoryMode, type PlayMode,
} from '@inkworld/core'
import { LOG_LEVELS, type LogLevel } from '../log/levels.js'
import { Logger, type EventFilter } from '../log/logger.js'
import { checkTimeout } from '../provider/request.js'
import type { ModelProvider } from '../provider/types.js'
import { listChanges, type ChangeFilter } from '../storage/changes.js'
import { closeDatabase, openDatabase } from '../storage/database.js'
import { transaction } from '../storage/sqlite.js'
import { backupTo, type BackupOptions } from './backup.js'
import { revert } from './revert.js'
import { exportSnapshot } from './export.js'
import { memoryApi, type WriteOptions } from './memory.js'
import { queryTimeline, queryTurns, type TimelineFilter, type TurnFilter } from './read-api.js'
import {
  TurnRunner, type PreviewOptions, type RunnerSettings, type TurnCommit, type TurnOptions, type TurnResult,
} from './turn-runner.js'

export type { PreviewOptions, TurnCommit, TurnOptions, TurnResult } from './turn-runner.js'

export interface PendingTurn {
  /** 原文事务已提交。请检查 violations 后再展示。 */
  committed: Promise<TurnCommit>
  /** 本轮的摘要处理和日志阶段也已结束，与 turn() 同样的结果。 */
  finished: Promise<TurnResult>
}

export interface OpenSessionOptions {
  path: string
  title?: string
  provider: ModelProvider
  budget?: BudgetConfig
  historyMode?: HistoryMode
  /** 在本会话复用同一快照、时间点、视角和输入的预览计划。默认 8，0 关闭。 */
  previewCacheSize?: number
  /** 超出近场额度才触发。设为 0.7 可压到额度的七成以内。每次打开时指定，默认 1。 */
  compressionTargetRatio?: number
  scanDepth?: number
  summariesPerLevel?: number
  logLevel?: LogLevel
  fullRetentionTurns?: number
  maxRegenerations?: number
  /** 单次生成含首次请求在内的最大尝试次数。 */
  maxAttempts?: number
  /** 单次模型调用的超时，默认 60 秒。 */
  timeoutMs?: number
  /** 首次重试的间隔毫秒数，此后指数退避；0 表示立即重试。 */
  retryDelayMs?: number
}

export class Session {
  private readonly runner: TurnRunner
  private queue: Promise<void> = Promise.resolve()
  private pending = 0
  private closing = false
  readonly entities
  readonly facts
  readonly relations
  readonly lore

  /** @internal 请通过 InkWorld.open 构造。 */
  constructor(
    private readonly db: DatabaseSync,
    private readonly sessionId: number,
    provider: ModelProvider,
    settings: RunnerSettings,
    private readonly logger: Logger,
  ) {
    this.runner = new TurnRunner(db, sessionId, provider, logger, settings)
    const memory = memoryApi(db, sessionId, logger)
    this.entities = memory.entities
    this.facts = memory.facts
    this.relations = memory.relations
    this.lore = memory.lore
  }

  get id(): number {
    return this.sessionId
  }

  /** 供指标与排查工具使用。直接 SQL 写入不会生成字段级变更记录。 */
  get database(): DatabaseSync {
    return this.db
  }

  private assertOpen(): void {
    if (this.closing || !this.db.isOpen) {
      throw new InkWorldError('会话正在关闭或已关闭，请重新打开存档。', 'SESSION_CLOSED')
    }
  }

  /** 预览当前已提交状态下的召回结果，不请求模型、不写日志。 */
  preview(input: string, options: PreviewOptions = {}) {
    this.assertOpen()
    return this.runner.preview(input, options)
  }

  /** 按同一已提交快照与视角比较剧情选项，结果的顺序与输入一一对应。 */
  previewMany(inputs: readonly string[], options: PreviewOptions = {}) {
    this.assertOpen()
    return this.runner.previewMany(inputs, options)
  }

  /** 预览缓存命中统计。与服务端报告的 prompt token 命中量独立。 */
  previewCacheStats() {
    return this.runner.cache.stats()
  }

  clearPreviewCache() {
    this.runner.cache.clear()
  }

  /** 同一会话的并发请求依次执行；一轮失败不会阻塞后面的轮次。 */
  turn(input: string, options: TurnOptions = {}): Promise<TurnResult> {
    const request = { ...options }
    return this.enqueue(() => this.runner.run(input, request))
  }

  /** 同一个排队任务，两次可等待的进度。先显示已提交的回复，再等记忆写入完成。 */
  startTurn(input: string, options: TurnOptions = {}): PendingTurn {
    const request = { ...options }
    let finished!: Promise<TurnResult>
    const committed = new Promise<TurnCommit>((resolve, reject) => {
      finished = this.enqueue(() => this.runner.run(input, request, resolve))
      void finished.catch(reject)
    })
    // 只等待 finished 时也要观察另一项的同一错误。原始 Promise 仍正常拒绝。
    void committed.catch(() => {})
    return { committed, finished }
  }

  /** 与 turn 共用队列，可在两个剧情选择之间保留一份可独立打开的存档。 */
  backupTo(destination: string, options: BackupOptions = {}): Promise<void> {
    const { schemaVersion } = options
    return this.enqueue(() => backupTo(this.db, destination, schemaVersion))
  }

  private async enqueue<T>(task: () => Promise<T>): Promise<T> {
    this.assertOpen()
    if (this.db.isTransaction) {
      throw new InkWorldError('请在外部事务结束后再运行 turn。', 'TURN_IN_TRANSACTION')
    }
    this.pending++
    const result = this.queue.then(task)
    this.queue = result.then(() => {}, () => {})
    try {
      return await result
    } finally {
      this.pending--
    }
  }

  inspect(turnSeq: number) {
    return this.logger.listTurn(turnSeq)
  }

  export() {
    this.assertOpen()
    return exportSnapshot(this.db, this.sessionId)
  }

  get turns() {
    return { range: (filter: TurnFilter = {}) => queryTurns(this.db, this.sessionId, filter) }
  }

  timeline(filter: TimelineFilter = {}) {
    return queryTimeline(this.db, this.sessionId, filter)
  }

  get log() {
    return {
      listTurn: (seq: number) => this.logger.listTurn(seq),
      query: (filter: EventFilter = {}) => this.logger.query(filter),
      changes: (filter: ChangeFilter = {}) => listChanges(this.db, this.sessionId, filter),
      revert: (changeId: number, options?: WriteOptions) =>
        revert(this.db, this.sessionId, this, changeId, options),
      warn: (seq: number, message: string, detail: unknown) => this.logger.warn(seq, message, detail),
    }
  }

  close(): void {
    if (this.pending > 0) {
      throw new InkWorldError('还有未完成的轮次，请使用 await session.closeWhenIdle()。', 'SESSION_BUSY')
    }
    this.closing = true
    this.clearPreviewCache()
    if (this.db.isOpen) closeDatabase(this.db)
  }

  async closeWhenIdle(): Promise<void> {
    this.closing = true
    await this.queue
    this.close()
  }
}

interface SavedOptions {
  id: number
  play_mode: PlayMode
  budget_total: number
  budget_shares: string
  scan_depth: number
  summaries_per_level: number
  log_level: LogLevel
}

function integer(name: string, value: number, min: number): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new InkWorldError(`${name} 必须是至少为 ${min} 的整数。`, 'INVALID_OPTIONS')
  }
  return value
}

function resolveSettings(options: OpenSessionOptions, saved?: SavedOptions) {
  const budget: BudgetConfig = structuredClone(options.budget ?? (saved ? {
    total: saved.budget_total, shares: JSON.parse(saved.budget_shares),
  } : DEFAULT_BUDGET))
  integer('budget.total', budget.total, 1)
  let total = 0
  for (const bucket of ['memory', 'lore', 'summary', 'recent'] as const) {
    const share = budget.shares?.[bucket]
    if (!Number.isFinite(share) || share < 0 || share > 1) {
      throw new InkWorldError(`budget.shares.${bucket} 必须在 0 到 1 之间。`, 'INVALID_BUDGET')
    }
    total += share
  }
  if (total > 1 + 1e-9) {
    throw new InkWorldError('budget.shares 四项之和不能超过 1。', 'INVALID_BUDGET')
  }
  const logLevel = options.logLevel ?? saved?.log_level ?? 'summary'
  if (!LOG_LEVELS.includes(logLevel)) {
    throw enumError('logLevel', LOG_LEVELS, logLevel, '排查提示词时请用 full。')
  }
  const historyMode = options.historyMode ?? options.provider.historyMode ?? 'legacy'
  if (!HISTORY_MODES.includes(historyMode)) {
    throw enumError('historyMode', HISTORY_MODES, historyMode, '聊天模型建议使用 chat。')
  }
  const timeoutMs = options.timeoutMs ?? 60_000
  checkTimeout(timeoutMs)
  const compressionTargetRatio = options.compressionTargetRatio ?? 1
  compressionLimits(budget, compressionTargetRatio)
  return {
    budget, logLevel, timeoutMs, historyMode, compressionTargetRatio,
    previewCacheSize: integer('previewCacheSize', options.previewCacheSize ?? 8, 0),
    playMode: saved?.play_mode ?? 'ensemble',
    scanDepth: integer('scanDepth', options.scanDepth ?? saved?.scan_depth ?? 3, 0),
    summariesPerLevel: integer('summariesPerLevel',
      options.summariesPerLevel ?? saved?.summaries_per_level ?? 4, 1),
    fullRetentionTurns: integer('fullRetentionTurns', options.fullRetentionTurns ?? 20, 0),
    maxRegenerations: integer('maxRegenerations', options.maxRegenerations ?? 2, 0),
    maxAttempts: integer('maxAttempts', options.maxAttempts ?? 4, 1),
    retryDelayMs: integer('retryDelayMs', options.retryDelayMs ?? 500, 0),
  }
}

export class InkWorld {
  static async open(options: OpenSessionOptions): Promise<Session> {
    const db = openDatabase({ path: options.path })
    try {
      return transaction(db, () => {
        const existing = db.prepare(`
          SELECT id, play_mode, budget_total, budget_shares, scan_depth, summaries_per_level, log_level
          FROM sessions ORDER BY id LIMIT 1`).get() as SavedOptions | undefined
        const settings = resolveSettings(options, existing)
        const { budget, playMode, logLevel, scanDepth, summariesPerLevel, fullRetentionTurns } = settings
        const sessionId = existing?.id ?? Number(db.prepare(
          `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
             summaries_per_level, log_level, current_seq, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))`,
        ).run(
          options.title ?? '未命名的故事', playMode, budget.total, JSON.stringify(budget.shares),
          scanDepth, summariesPerLevel, logLevel,
        ).lastInsertRowid)
        const logger = new Logger({ db, sessionId, level: logLevel, fullRetentionTurns })
        return new Session(db, sessionId, options.provider, settings, logger)
      })
    } catch (cause) {
      closeDatabase(db)
      throw cause
    }
  }
}
