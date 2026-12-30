import type { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import {
  InkWorldError,
  assemble,
  assembleMany,
  type AssembleOptions,
  checkHardRules,
  countTokens,
  planCompression,
  type BudgetConfig,
  type ContextPlan,
  type Extraction,
  type PlayMode,
  type HistoryMode,
  type SessionState,
  type Violation,
} from '@inkworld/core'
import { encodeContext } from '../log/payload.js'
import { TurnJournal } from '../log/journal.js'
import type { Logger } from '../log/logger.js'
import { ProviderError, checkCancellation, checkTimeout, requestWithTimeout } from '../provider/request.js'
import type { ModelProvider, ModelResponse } from '../provider/types.js'
import { SessionStore } from '../storage/session-store.js'
import { statement } from '../storage/sqlite.js'
import { insertTurn, type NewTurn } from '../storage/turns.js'
import { openReplay, type ReplayCache } from './replay-cache.js'
import {
  commitExtraction, prepareExtraction, type ExtractionCache, type ExtractionLease, type ExtractionLookup,
} from './extraction-cache.js'
import { PreviewCache } from './preview-cache.js'
import { extractionRequest, persistExtraction } from './extraction.js'

export interface TurnOptions {
  /** 限定事实、关系中可见的主观认知；原文、摘要和世界观仍为全局共享。 */
  viewpointEntityId?: number
  signal?: AbortSignal
  /** 仅用于重复执行完全一致的剧情分支，默认不缓存回复。 */
  replayCache?: ReplayCache
  /** 各分支可单独复用相同旧文的抽取，无需开启回复重放。 */
  extractionCache?: ExtractionCache
  /** 单次模型请求的超时，包括抽取。 */
  timeoutMs?: number
}

export interface PreviewOptions extends Pick<TurnOptions, 'viewpointEntityId'> {
  atSeq?: number
}

export interface TurnResult {
  seq: number
  reply: string
  replySource: 'provider' | 'replay'
  /** 本轮成功写入的抽取来源。无需压缩或抽取未提交时为 null。 */
  extractionSource: 'provider' | 'cache' | null
  violations: Violation[]
  plan: ContextPlan
  /** 包括违规重生成的所有成功 complete 响应，不含抽取调用。 */
  usage: {
    promptTokens: number
    /** 任一成功调用未报告命中数时，两项都为 null。 */
    cachedPromptTokens: number | null
    cacheHitRate: number | null
    completionTokens: number
    modelCalls: number
    attempts: number
    costUsd: number | null
  }
  timings: {
    contextMs: number
    modelMs: number
    commitMs: number
    compressionMs: number
    logMs: number
    totalMs: number
  }
}

/** 原文事务提交后的独立结果。摘要和日志可能仍在写入。 */
export type TurnCommit = Pick<TurnResult, 'seq' | 'reply' | 'replySource' | 'violations'>

export interface RunnerSettings {
  previewCacheSize: number
  compressionTargetRatio: number
  budget: BudgetConfig
  playMode: PlayMode
  historyMode: HistoryMode
  scanDepth: number
  summariesPerLevel: number
  maxRegenerations: number
  retryDelayMs: number
  maxAttempts: number
  timeoutMs: number
}

export class TurnRunner {
  private readonly store: SessionStore
  readonly cache: PreviewCache

  constructor(
    private readonly db: DatabaseSync,
    private readonly sessionId: number,
    private readonly provider: ModelProvider,
    private readonly logger: Logger,
    private readonly settings: RunnerSettings,
  ) {
    this.store = new SessionStore(db, sessionId)
    this.cache = new PreviewCache(settings.previewCacheSize)
  }

  preview(input: string, options: PreviewOptions = {}): ContextPlan {
    const { prior, atSeq } = this.previewState(options)
    return this.context(prior, input, atSeq, options)
  }

  previewMany(inputs: readonly string[], options: PreviewOptions): ContextPlan[] {
    const { prior, atSeq } = this.previewState(options)
    if (!Array.isArray(inputs)) throw new InkWorldError('inputs 必须是数组。', 'INVALID_INPUT')
    for (const input of inputs) this.checkInput(input)
    const config = this.contextOptions(prior, atSeq, options)
    return this.cache.batch(this.store.cacheVersion, atSeq, config.viewpointEntityId, inputs,
      missing => assembleMany(prior, missing, config))
  }

  private previewState(options: PreviewOptions) {
    const state = this.store.read()
    const atSeq = options.atSeq ?? state.currentSeq + 1
    if (!Number.isSafeInteger(atSeq) || atSeq < 0 || atSeq > state.currentSeq + 1) {
      throw new InkWorldError(`atSeq 必须是 0 至 ${state.currentSeq + 1} 的整数。`, 'INVALID_SEQUENCE')
    }
    // 预览历史输入时不把当句原文再次放进历史。
    const prior = atSeq > state.currentSeq ? state : {
      ...state,
      turns: state.turns.filter(turn => turn.seq < atSeq),
      summaries: state.summaries.filter(summary => summary.coversToSeq < atSeq),
    }
    return { prior, atSeq }
  }

  private context(state: SessionState, input: string, atSeq: number, options: PreviewOptions, forTurn = false) {
    this.checkInput(input)
    const config = this.contextOptions(state, atSeq, options)
    const key = this.cache.key(this.store.cacheVersion, atSeq, config.viewpointEntityId, input)
    const cached = this.cache.lookup(key, forTurn)
    if (cached) return cached
    const plan = assemble(state, input, config)
    if (!forTurn) this.cache.remember(key, plan)
    return plan
  }

  private checkInput(input: string) {
    if (typeof input !== 'string' || input.includes('\0')) {
      throw new InkWorldError('input 必须是无 NUL 字符的字符串。', 'INVALID_INPUT')
    }
  }

  private contextOptions(state: SessionState, atSeq: number, options: PreviewOptions): AssembleOptions {
    const viewpointEntityId = options.viewpointEntityId ?? null
    if (viewpointEntityId !== null && !state.entities.some(entity => entity.id === viewpointEntityId)) {
      throw new InkWorldError('找不到视角实体，请先用 entities.add 创建角色。', 'UNKNOWN_VIEWPOINT')
    }
    return {
      atSeq, viewpointEntityId,
      mode: viewpointEntityId === null ? this.settings.playMode : 'solo',
      historyMode: this.settings.historyMode,
      budget: this.settings.budget,
      scanDepth: this.settings.scanDepth,
    }
  }

  async run(input: string, options: TurnOptions, committed?: (value: TurnCommit) => void): Promise<TurnResult> {
    checkCancellation(options.signal)
    const timeoutMs = options.timeoutMs ?? this.settings.timeoutMs
    checkTimeout(timeoutMs)
    const lookup = options.extractionCache
      ? prepareExtraction(options.extractionCache, this.provider, options.viewpointEntityId ?? null, timeoutMs, options.signal)
      : undefined
    const start = performance.now()
    const state = this.store.read()
    const playerSeq = state.currentSeq + 1
    const narratorSeq = playerSeq + 1
    const plan = this.context(state, input, playerSeq, options, true)
    const contextMs = performance.now() - start
    const journal = new TurnJournal()
    journal.record(playerSeq, 'turn_started', { input })
    if (this.logger.capturesContext) {
      journal.record(playerSeq, 'context_assembled', encodeContext(plan), Math.round(contextMs))
    }
    const usage: TurnResult['usage'] = {
      promptTokens: 0, cachedPromptTokens: 0, cacheHitRate: null, completionTokens: 0, modelCalls: 0, attempts: 0, costUsd: 0,
    }
    let replay: Awaited<ReturnType<typeof openReplay>> | undefined
    let reply = ''
    let violations: Violation[] = []
    const generationStart = performance.now()
    let commitStart: number
    try {
      try {
        if (options.replayCache) {
          const probe = openReplay(options.replayCache, this.provider, state, plan,
            options.viewpointEntityId ?? null, timeoutMs, options.signal)
          replay = probe instanceof Promise ? await probe : probe
        }
        if (replay?.hit) {
          reply = replay.content
          usage.cachedPromptTokens = null
          journal.record(playerSeq, 'rule_checked', { violations, attempt: 0, source: 'replay' })
        }
        for (let attempt = 0; !replay?.hit && attempt <= this.settings.maxRegenerations; attempt++) {
          const response = await this.generate(plan, usage, journal, options.signal, timeoutMs)
          reply = response.content
          violations = checkHardRules(reply, state.lore)
          journal.record(playerSeq, 'rule_checked', { violations, attempt })
          if (violations.length === 0 || attempt === this.settings.maxRegenerations) break
          journal.record(playerSeq, 'regenerated', { attempt: attempt + 1, violations })
        }
        checkCancellation(options.signal)
      } catch (cause) {
        journal.warn(playerSeq, '生成中止，未提交原文', {
          attempts: usage.attempts,
          code: cause instanceof InkWorldError ? cause.code : 'PROVIDER_FAILURE',
        })
        this.store.record(() => journal.flush(this.logger, this.db))
        throw cause
      }
      commitStart = performance.now()
      this.commitTurns(state, playerSeq, narratorSeq, input, reply)
      if (replay && !replay.hit && !violations.length) replay.commit(reply)
    } finally {
      // 等待者只依赖已提交并通过校验的原文，摘要与日志仍由每个分支独立处理。
      if (replay && !replay.hit) replay.release()
    }
    this.cache.clear()
    journal.record(narratorSeq, 'reply_committed', {
      reply, violations, ...(replay?.hit ? { source: 'replay' } : {}),
    })
    // 仅把已落盘的最终文本交给等待中的界面，废弃的重试或写入失败的草稿不可见。
    const replySource = replay?.hit ? 'replay' : 'provider'
    committed?.({ seq: narratorSeq, reply, replySource, violations: violations.map(v => ({ ...v })) })
    const compressionStart = performance.now()
    let logStart = 0
    const flush = (completion?: TurnJournal) => {
      logStart = performance.now()
      journal.flush(this.logger, this.db)
      completion?.flush(this.logger, this.db)
      this.logger.pruneFullPayloads(narratorSeq)
    }
    const extractionSource = await this.maybeCompress(state, journal, options.signal, timeoutMs, flush, lookup)
    if (!extractionSource) {
      logStart = performance.now()
      this.store.record(flush)
    }
    const end = performance.now()
    return {
      seq: narratorSeq, reply, replySource, extractionSource, violations, plan, usage,
      timings: {
        contextMs,
        modelMs: commitStart - generationStart,
        commitMs: compressionStart - commitStart,
        compressionMs: logStart - compressionStart,
        logMs: end - logStart,
        totalMs: end - start,
      },
    }
  }

  private commitTurns(state: SessionState, playerSeq: number, narratorSeq: number, input: string, reply: string) {
    const turns: NewTurn[] = [
      { seq: playerSeq, role: 'player', speaker: null, content: input, tokenCount: countTokens(input) },
      { seq: narratorSeq, role: 'narrator', speaker: null, content: reply, tokenCount: countTokens(reply) },
    ]
    const context = {
      db: this.db, sessionId: this.sessionId, turnSeq: playerSeq,
      actor: 'agent' as const, reason: '轮次提交', eventId: null,
    }
    this.store.write(state, () => {
      for (const turn of turns) state.turns.push({ id: insertTurn(context, turn), ...turn })
      statement(this.db, 'UPDATE sessions SET current_seq = ? WHERE id = ?')
        .run(narratorSeq, this.sessionId)
      state.currentSeq = narratorSeq
    })
  }

  private async generate(
    plan: ContextPlan,
    usage: TurnResult['usage'],
    journal: TurnJournal,
    signal: AbortSignal | undefined,
    timeoutMs: number,
  ): Promise<ModelResponse> {
    for (let attempt = 1; ; attempt++) {
      checkCancellation(signal)
      const startedAt = performance.now()
      usage.attempts++
      try {
        const response = await requestWithTimeout(
          requestSignal => this.provider.complete({
            messages: plan.messages.map(message => ({ ...message })), signal: requestSignal,
          }),
          timeoutMs, signal,
        )
        if (!response || typeof response.content !== 'string' || response.content.includes('\0') ||
            typeof response.model !== 'string' ||
            !Number.isSafeInteger(response.promptTokens) || response.promptTokens < 0 ||
            !Number.isSafeInteger(response.completionTokens) || response.completionTokens < 0 ||
            (response.costUsd !== undefined && (!Number.isFinite(response.costUsd) || response.costUsd < 0))) {
          throw new ProviderError('模型响应需要 content、model 和非负 token 统计。', false)
        }
        usage.promptTokens += response.promptTokens
        const cached = response.cachedPromptTokens
        const measured = cached !== undefined && Number.isSafeInteger(cached) &&
          cached >= 0 && cached <= response.promptTokens
        usage.cachedPromptTokens = usage.cachedPromptTokens === null || !measured
          ? null : usage.cachedPromptTokens + cached
        usage.cacheHitRate = usage.cachedPromptTokens !== null && usage.promptTokens > 0
          ? usage.cachedPromptTokens / usage.promptTokens : null
        usage.completionTokens += response.completionTokens
        usage.modelCalls++
        usage.costUsd = usage.costUsd === null || response.costUsd === undefined
          ? null : usage.costUsd + response.costUsd
        journal.record(plan.atSeq, 'model_called', {
          model: response.model,
          ...(measured ? { cachedPromptTokens: cached } : {}),
          promptTokens: response.promptTokens,
          completionTokens: response.completionTokens,
          costUsd: response.costUsd,
          prompt: plan.messages,
        }, Math.round(performance.now() - startedAt))
        return response
      } catch (cause) {
        checkCancellation(signal)
        if (attempt >= this.settings.maxAttempts ||
            (cause instanceof ProviderError && !cause.retryable)) throw cause
        const ms = Math.min(30_000, this.settings.retryDelayMs * 2 ** (attempt - 1))
        if (ms > 0) await delay(ms, undefined, { signal }).catch(() => checkCancellation(signal))
      }
    }
  }

  private async maybeCompress(
    state: SessionState, journal: TurnJournal, signal: AbortSignal | undefined, timeoutMs: number,
    flush: (completion: TurnJournal) => void, lookup: ExtractionLookup | undefined,
  ): Promise<TurnResult['extractionSource']> {
    const atSeq = state.currentSeq
    let lease: ExtractionLease
    try {
      const compression = planCompression(state, this.settings)
      if (!compression.shouldCompress) return null
      journal.record(atSeq, 'compression_triggered', compression)
      const request = extractionRequest(state, compression)
      checkCancellation(signal)
      const probe = lookup?.(request)
      lease = probe instanceof Promise ? await probe : probe
      const source = lease?.hit ? 'cache' : 'provider'
      const result: Extraction = lease?.hit ? JSON.parse(lease.content) : structuredClone(
        await requestWithTimeout(
          requestSignal => this.provider.summarizeAndExtract({
            ...structuredClone(request), signal: requestSignal,
          }),
          timeoutMs, signal,
        ),
      )
      checkCancellation(signal)
      this.store.writeExtraction(state, target => {
        const completion = new TurnJournal()
        persistExtraction(target, result, request, {
          db: this.db, sessionId: this.sessionId, turnSeq: atSeq,
          actor: 'extractor', reason: '压缩时抽取', eventId: null,
        }, completion, source)
        return completion
      }, flush)
      // 不跨分支传播未提交的结果。每份存档仍独立执行验证、实体解析和审计。
      commitExtraction(lease, result)
      return source
    } catch (cause) {
      // 原文已经提交。即使本次抽取取消、超时或回滚，也不能让宿主误以为要重发本轮。
      journal.warn(atSeq, '压缩或抽取失败，本轮跳过', {
        code: cause instanceof InkWorldError ? cause.code : 'EXTRACTION_FAILURE',
      })
      return null
    } finally {
      if (lease && !lease.hit) lease.release()
    }
  }
}
