import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_BUDGET,
  applyExtraction,
  assemble,
  checkHardRules,
  countTokens,
  planCompression,
  type BudgetConfig,
  type ChangeActor,
  type ContextPlan,
  type EntityRef,
  type FactDraft,
  type PlayMode,
  type RelationDraft,
  type StateChange,
  type Violation,
} from '@inkworld/core'
import { Logger } from '../log/logger.js'
import type { LogLevel } from '../log/levels.js'
import type { ModelProvider } from '../provider/types.js'
import { closeDatabase, openDatabase } from '../storage/database.js'
import {
  insertEntity,
  readEntity,
  updateEntity,
} from '../storage/entities.js'
import { insertFact, readFact, updateFact } from '../storage/facts.js'
import { insertLore, readLore, updateLore } from '../storage/lore.js'
import { insertRelation, readRelation, updateRelation } from '../storage/relations.js'
import { insertSummary } from '../storage/summaries.js'
import { insertTurn, loadSessionState } from '../storage/turns.js'
import type { MemoryChange, Page, WriteContext } from '../storage/changes.js'
import { loadLoreFile } from './lore-loader.js'
import {
  factHistory,
  graphRelations,
  queryFacts,
  queryTimeline,
  queryTurns,
} from './read-api.js'

export interface OpenSessionOptions {
  path: string
  title?: string
  provider: ModelProvider
  budget?: BudgetConfig
  scanDepth?: number
  summariesPerLevel?: number
  logLevel?: LogLevel
  fullRetentionTurns?: number
  maxRegenerations?: number
  /** 模型失败重试的间隔毫秒数，测试注入 0 */
  retryDelayMs?: number
}

export interface TurnResult {
  seq: number
  reply: string
  violations: Violation[]
  plan: ContextPlan
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

export class Session {
  /** 仅供 InkWorld.open 构造；外部一律走 InkWorld.open */
  constructor(
    private readonly db: DatabaseSync,
    private readonly sessionId: number,
    private readonly provider: ModelProvider,
    private readonly budget: BudgetConfig,
    private readonly scanDepth: number,
    private readonly summariesPerLevel: number,
    private readonly logLevel: LogLevel,
    private readonly fullRetentionTurns: number,
    private readonly maxRegenerations: number,
    private readonly retryDelayMs: number,
    private readonly playMode: PlayMode,
    private readonly logger: Logger,
  ) {}

  get id(): number {
    return this.sessionId
  }

  /** 质量指标与排查工具需要直接查库；只读场景为主，改动后果自负 */
  get database(): DatabaseSync {
    return this.db
  }

  /** 一轮对话。内部：拼清单 → 调模型 → 查铁律 → 存原文 → 该压缩时压缩并抽取 */
  async turn(input: string): Promise<TurnResult> {
    const state = loadSessionState(this.db, this.sessionId)
    const playerSeq = state.currentSeq + 1
    this.logger.record(playerSeq, 'turn_started', { input })

    const plan = assemble(state, input, {
      atSeq: playerSeq,
      mode: this.playMode,
      viewpointEntityId: null,
      budget: this.budget,
      scanDepth: this.scanDepth,
    })
    this.logger.record(playerSeq, 'context_assembled', plan)

    let reply = ''
    let violations: Violation[] = []
    for (let attempt = 0; attempt <= this.maxRegenerations; attempt += 1) {
      const response = await this.callWithRetry(plan, playerSeq)
      reply = response.content

      violations = checkHardRules(reply, state.lore)
      this.logger.record(playerSeq, 'rule_checked', { violations, attempt })
      if (violations.length === 0) break

      if (attempt < this.maxRegenerations) {
        this.logger.record(playerSeq, 'regenerated', { attempt: attempt + 1, violations })
      }
    }

    // 铁律超限不硬编策略：连同 violations 交给宿主决定
    const narratorSeq = playerSeq + 1
    this.commitTurns(input, reply, playerSeq, narratorSeq)
    this.logger.record(narratorSeq, 'reply_committed', { reply, violations })

    await this.maybeCompress(narratorSeq)
    this.logger.pruneFullPayloads(narratorSeq)

    return { seq: narratorSeq, reply, violations, plan }
  }

  /** 某一轮的完整事件流，排查时的第一现场 */
  inspect(turnSeq: number) {
    return this.logger.listTurn(turnSeq)
  }

  close(): void {
    closeDatabase(this.db)
  }

  private async callWithRetry(
    plan: ContextPlan,
    playerSeq: number,
  ): Promise<{ content: string; promptTokens: number; completionTokens: number; model: string }> {
    const maxAttempts = 4
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const startedAt = performance.now()
      try {
        const response = await this.provider.complete({ messages: plan.messages })
        this.logger.record(playerSeq, 'model_called', {
          model: response.model,
          promptTokens: response.promptTokens,
          completionTokens: response.completionTokens,
          prompt: plan.messages,
        }, Math.round(performance.now() - startedAt))
        return response
      } catch (cause) {
        if (attempt === maxAttempts) {
          this.logger.warn(playerSeq, `模型连续 ${maxAttempts} 次失败，本轮中止`, {
            error: String(cause),
          })
          throw cause
        }
        await sleep(this.retryDelayMs)
      }
    }
    throw new Error('unreachable')
  }

  private commitTurns(input: string, reply: string, playerSeq: number, narratorSeq: number): void {
    const context: WriteContext = {
      db: this.db,
      sessionId: this.sessionId,
      turnSeq: playerSeq,
      actor: 'agent',
      reason: '轮次提交',
      eventId: null,
    }
    insertTurn(context, {
      seq: playerSeq,
      role: 'player',
      speaker: null,
      content: input,
      tokenCount: countTokens(input),
    })
    insertTurn(context, {
      seq: narratorSeq,
      role: 'narrator',
      speaker: null,
      content: reply,
      tokenCount: countTokens(reply),
    })
    this.db
      .prepare('UPDATE sessions SET current_seq = ? WHERE id = ?')
      .run(narratorSeq, this.sessionId)
  }

  private async maybeCompress(atSeq: number): Promise<void> {
    try {
      const state = loadSessionState(this.db, this.sessionId)
      const compression = planCompression(state, {
        budget: this.budget,
        summariesPerLevel: this.summariesPerLevel,
      })
      if (!compression.shouldCompress) return
      this.logger.record(atSeq, 'compression_triggered', compression)

      const covered = state.turns.filter((turn) => compression.turnSeqs.includes(turn.seq))
      // 分层合并时 turnSeqs 为空，覆盖区间必须取来源摘要的实际跨度 ——
      // 否则 level-2 摘要只「覆盖」当前句，旧原文永远算未压缩，每轮都会重复压缩
      const isMerge = compression.turnSeqs.length === 0 && compression.sourceSummaryIds.length > 0
      let coversFromSeq: number
      let coversToSeq: number
      if (isMerge) {
        const sources = state.summaries.filter((summary) =>
          compression.sourceSummaryIds.includes(summary.id),
        )
        coversFromSeq = sources.reduce(
          (min, summary) => Math.min(min, summary.coversFromSeq),
          Number.POSITIVE_INFINITY,
        )
        coversToSeq = sources.reduce(
          (max, summary) => Math.max(max, summary.coversToSeq),
          Number.NEGATIVE_INFINITY,
        )
      } else {
        coversFromSeq = compression.turnSeqs[0] ?? atSeq
        coversToSeq = compression.turnSeqs.at(-1) ?? atSeq
      }

      const extraction = await this.provider.summarizeAndExtract({
        turns: covered,
        knownEntityNames: state.entities.map((entity) => entity.name),
        coversFromSeq,
        coversToSeq,
        targetLevel: compression.targetLevel,
        sourceSummaryIds: compression.sourceSummaryIds,
      })

      const changes = applyExtraction(state, extraction, atSeq)
      const resolved = new Map<string, number>()
      let conflicts = 0
      let written = 0

      for (const change of changes) {
        written += this.applyChange(change, atSeq, resolved)
        if (change.op === 'supersedeFact' || change.op === 'supersedeRelation') conflicts += 1
      }

      this.logger.record(atSeq, 'extraction_completed', {
        appliedChanges: changes.map((change) => change.op),
      })
      if (conflicts > 0) {
        this.logger.record(atSeq, 'conflict_resolved', { count: conflicts })
      }
      this.logger.record(atSeq, 'memory_written', { written })
    } catch (cause) {
      // 压缩失败不影响对局：跳过、记 warning、下轮再试
      this.logger.warn(atSeq, '压缩或抽取失败，本轮跳过', { error: String(cause) })
    }
  }

  private applyChange(change: StateChange, atSeq: number, resolved: Map<string, number>): number {
    const context: WriteContext = {
      db: this.db,
      sessionId: this.sessionId,
      turnSeq: atSeq,
      actor: 'extractor',
      reason: '压缩时抽取',
      eventId: null,
    }

    switch (change.op) {
      case 'insertEntity': {
        const id = insertEntity(context, change.entity)
        resolved.set(change.tempId, id)
        return 1
      }
      case 'insertFact':
      case 'quarantineFact': {
        if (change.op === 'quarantineFact') {
          this.logger.warn(atSeq, '抽取被隔离：引用在原文中找不到', {
            content: change.fact.content,
            sourceQuote: change.fact.sourceQuote,
          })
        }
        const id = insertFact(context, this.materializeFactDraft(change.fact, resolved))
        resolved.set(change.tempId, id)
        return 1
      }
      case 'insertRelation': {
        const id = insertRelation(context, this.materializeRelationDraft(change.relation, resolved))
        resolved.set(change.tempId, id)
        return 1
      }
      case 'supersedeFact': {
        updateFact(
          context,
          change.factId,
          {
            validUntil: change.validUntil,
            supersededBy: resolved.get(change.supersededByTempId) ?? null,
          },
          'supersede',
        )
        return 1
      }
      case 'supersedeRelation': {
        updateRelation(
          context,
          change.relationId,
          {
            validUntil: change.validUntil,
            supersededBy: resolved.get(change.supersededByTempId) ?? null,
          },
          'supersede',
        )
        return 1
      }
      case 'insertSummary': {
        insertSummary(context, change.summary)
        return 1
      }
    }
  }

  private materializeFactDraft(draft: FactDraft, resolved: Map<string, number>) {
    return {
      entityId: this.resolveRef(draft.entity, resolved),
      content: draft.content,
      believedBy: draft.believedBy === null ? null : this.resolveRef(draft.believedBy, resolved),
      keys: draft.keys,
      always: draft.always,
      position: draft.position,
      depth: draft.depth,
      order: draft.order,
      enabled: draft.enabled,
      validFrom: draft.validFrom,
      validUntil: draft.validUntil,
      supersededBy: draft.supersededBy,
      sourceTurn: draft.sourceTurn,
      sourceQuote: draft.sourceQuote,
      confidence: draft.confidence,
    }
  }

  private materializeRelationDraft(draft: RelationDraft, resolved: Map<string, number>) {
    return {
      fromEntityId: this.resolveRef(draft.from, resolved),
      toEntityId: this.resolveRef(draft.to, resolved),
      kind: draft.kind,
      content: draft.content,
      believedBy: draft.believedBy === null ? null : this.resolveRef(draft.believedBy, resolved),
      keys: draft.keys,
      always: draft.always,
      position: draft.position,
      depth: draft.depth,
      order: draft.order,
      enabled: draft.enabled,
      validFrom: draft.validFrom,
      validUntil: draft.validUntil,
      supersededBy: draft.supersededBy,
      sourceTurn: draft.sourceTurn,
      sourceQuote: draft.sourceQuote,
      confidence: draft.confidence,
    }
  }

  private resolveRef(ref: EntityRef, resolved: Map<string, number>): number {
    if (ref.kind === 'existing') return ref.id
    const id = resolved.get(ref.tempId)
    if (id === undefined) {
      throw new Error(`applyChange: tempId ${ref.tempId} 在同批变更里找不到对应实体`)
    }
    return id
  }

  // ---- 写侧与读侧（PRD §7.3 / §7.4）----

  private writeContext(actor: ChangeActor, reason: string | null, turnSeq?: number): WriteContext {
    const state = loadSessionState(this.db, this.sessionId)
    return {
      db: this.db,
      sessionId: this.sessionId,
      turnSeq: turnSeq ?? state.currentSeq,
      actor,
      reason,
      eventId: null,
    }
  }

  get entities() {
    const db = this.db
    const sessionId = this.sessionId
    const self = this
    return {
      add(input: {
        name: string
        kind: 'person' | 'place' | 'item' | 'org' | 'concept'
        aliases?: string[]
        description?: string | null
        pinned?: boolean
      }, options?: { actor?: ChangeActor; reason?: string }): number {
        return insertEntity(self.writeContext(options?.actor ?? 'agent', options?.reason ?? null), {
          name: input.name,
          kind: input.kind,
          aliases: input.aliases ?? [],
          description: input.description ?? null,
          pinned: input.pinned ?? false,
        })
      },
      get(entityId: number) {
        return readEntity(
          { db, sessionId, turnSeq: 0, actor: 'agent', reason: null, eventId: null },
          entityId,
        )
      },
      update(entityId: number, patch: Record<string, unknown>, options?: { actor?: ChangeActor; reason?: string }): void {
        updateEntity(self.writeContext(options?.actor ?? 'agent', options?.reason ?? null), entityId, patch)
      },
      pin(entityId: number, description?: string): void {
        const context = self.writeContext('agent', '钉住实体')
        const patch: Record<string, unknown> = { pinned: true }
        if (description !== undefined) patch.description = description
        updateEntity(context, entityId, patch)
      },
    }
  }

  get facts() {
    const db = this.db
    const sessionId = this.sessionId
    const self = this
    return {
      add(input: Record<string, unknown>, options?: { actor?: ChangeActor; reason?: string }): number {
        return insertFact(self.writeContext(options?.actor ?? 'agent', options?.reason ?? null), input as never)
      },
      get(factId: number) {
        return readFact({ db, sessionId, turnSeq: 0, actor: 'agent', reason: null, eventId: null }, factId)
      },
      update(factId: number, patch: Record<string, unknown>, options?: { actor?: ChangeActor; reason?: string }): void {
        updateFact(self.writeContext(options?.actor ?? 'agent', options?.reason ?? null), factId, patch)
      },
      disable(factId: number, options?: { actor?: ChangeActor; reason?: string }): void {
        updateFact(self.writeContext(options?.actor ?? 'agent', options?.reason ?? '停用'), factId, { enabled: false })
      },
      query(filter: Record<string, unknown> = {}) {
        return queryFacts(db, sessionId, filter as never)
      },
      history(factId: number): Page<MemoryChange> {
        return factHistory(db, sessionId, factId)
      },
    }
  }

  get relations() {
    const db = this.db
    const sessionId = this.sessionId
    const self = this
    return {
      add(input: Record<string, unknown>, options?: { actor?: ChangeActor; reason?: string }): number {
        return insertRelation(self.writeContext(options?.actor ?? 'agent', options?.reason ?? null), input as never)
      },
      get(relationId: number) {
        return readRelation({ db, sessionId, turnSeq: 0, actor: 'agent', reason: null, eventId: null }, relationId)
      },
      update(relationId: number, patch: Record<string, unknown>, options?: { actor?: ChangeActor; reason?: string }): void {
        updateRelation(self.writeContext(options?.actor ?? 'agent', options?.reason ?? null), relationId, patch)
      },
      graph(filter: Record<string, unknown> = {}) {
        return graphRelations(db, sessionId, filter as never)
      },
    }
  }

  get lore() {
    const db = this.db
    const sessionId = this.sessionId
    const self = this
    return {
      add(input: Record<string, unknown>, options?: { actor?: ChangeActor; reason?: string }): number {
        return insertLore(self.writeContext(options?.actor ?? 'agent', options?.reason ?? '载入规则'), input as never)
      },
      get(loreId: number) {
        return readLore({ db, sessionId, turnSeq: 0, actor: 'agent', reason: null, eventId: null }, loreId)
      },
      load(path: string, options?: { actor?: ChangeActor; reason?: string }): number {
        return loadLoreFile(self.writeContext(options?.actor ?? 'agent', options?.reason ?? '载入规则文件'), path)
      },
    }
  }

  get turns() {
    const db = this.db
    const sessionId = this.sessionId
    return {
      range(filter: { fromSeq?: number; toSeq?: number; page?: number; pageSize?: number } = {}) {
        return queryTurns(db, sessionId, filter)
      },
    }
  }

  timeline(filter: Record<string, unknown> = {}) {
    return queryTimeline(this.db, this.sessionId, filter as never)
  }

  get log() {
    return {
      listTurn: (turnSeq: number) => this.logger.listTurn(turnSeq),
      query: (filter: Record<string, unknown> = {}) =>
        this.logger.query(filter as never),
      warn: (turnSeq: number, message: string, detail: unknown) =>
        this.logger.warn(turnSeq, message, detail),
    }
  }
}

export class InkWorld {
  static async open(options: OpenSessionOptions): Promise<Session> {
    const db = openDatabase({ path: options.path })
    const existing = db
      .prepare('SELECT id, play_mode, budget_total, budget_shares, scan_depth, summaries_per_level, log_level FROM sessions ORDER BY id LIMIT 1')
      .get() as
      | {
          id: number
          play_mode: PlayMode
          budget_total: number
          budget_shares: string
          scan_depth: number
          summaries_per_level: number
          log_level: LogLevel
        }
      | undefined

    let sessionId: number
    let budget = options.budget ?? DEFAULT_BUDGET
    let scanDepth = options.scanDepth ?? 3
    let summariesPerLevel = options.summariesPerLevel ?? 4
    let logLevel = options.logLevel ?? 'summary'
    let playMode: PlayMode = 'ensemble'

    if (existing === undefined) {
      db.prepare(
        `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
           summaries_per_level, log_level, current_seq, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, datetime('now'))`,
      ).run(
        options.title ?? '未命名的故事',
        'ensemble',
        budget.total,
        JSON.stringify(budget.shares),
        scanDepth,
        summariesPerLevel,
        logLevel,
      )
      sessionId = (db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id
    } else {
      sessionId = existing.id
      playMode = existing.play_mode
      budget = options.budget ?? {
        total: existing.budget_total,
        shares: JSON.parse(existing.budget_shares) as BudgetConfig['shares'],
      }
      scanDepth = options.scanDepth ?? existing.scan_depth
      summariesPerLevel = options.summariesPerLevel ?? existing.summaries_per_level
      logLevel = options.logLevel ?? existing.log_level
    }

    const logger = new Logger({
      db,
      sessionId,
      level: logLevel,
      fullRetentionTurns: options.fullRetentionTurns ?? 20,
    })

    return new Session(
      db,
      sessionId,
      options.provider,
      budget,
      scanDepth,
      summariesPerLevel,
      logLevel,
      options.fullRetentionTurns ?? 20,
      options.maxRegenerations ?? 2,
      options.retryDelayMs ?? 500,
      playMode,
      logger,
    )
  }
}
