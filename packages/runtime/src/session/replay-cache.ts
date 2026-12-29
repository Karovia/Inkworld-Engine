import { createHash } from 'node:crypto'
import { checkHardRules, InkWorldError, type ContextPlan, type Message, type SessionState } from '@inkworld/core'
import type { ModelProvider } from '../provider/types.js'

export interface ReplayCacheOptions {
  /** 同一角色、同一轮、相同消息的回复保留时长。默认 5 分钟，命中不续期。 */
  ttlMs?: number
  /** 最多保留 32 条回复，可配置。 */
  capacity?: number
  /** 回复正文的 UTF-8 字节上限，默认 1 MiB。 */
  maxBytes?: number
  /** 纯同步校验。只接受显式 true，返回 false 或抛错都放弃复用。不会改写模型原文。 */
  accept?: (reply: string, messages: readonly Readonly<Message>[]) => boolean
}

interface RecordEntry {
  content: string
  expires: number
  bytes: number
}

function positive(n: number, name: string): number {
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new InkWorldError(`ReplayCache 的 ${name} 必须是正整数。`, 'INVALID_REPLAY_CACHE')
  }
  return n
}

// 不向调用方暴露写入记录的接口。仅在 TurnRunner 已经提交合格的原文后填充。
const probe = Symbol('openReplay')

/**
 * 同一提供方、同一信任域内的确定性分支重放。只有显式传给 turn 才会读写。
 * 调用方应为每个用户和故事创建独立实例，更换模型设置或结束使用时 clear()。
 */
export class ReplayCache {
  readonly #entries = new Map<string, RecordEntry>()
  readonly #provider: ModelProvider
  readonly #accept: ReplayCacheOptions['accept']
  readonly #ttl: number
  readonly #capacity: number
  readonly #maxBytes: number
  #bytes = 0
  #generation = 0
  #hits = 0
  #misses = 0
  #evictions = 0
  #expired = 0
  #rejected = 0

  constructor(provider: ModelProvider, options: ReplayCacheOptions = {}) {
    this.#provider = provider
    this.#accept = options.accept
    this.#ttl = positive(options.ttlMs ?? 300_000, 'ttlMs')
    this.#capacity = positive(options.capacity ?? 32, 'capacity')
    this.#maxBytes = positive(options.maxBytes ?? 1_048_576, 'maxBytes')
  }

  /** 释放正文，同时阻止尚未完成的旧请求回填。计数器保留。 */
  clear() {
    this.#entries.clear()
    this.#bytes = 0
    this.#generation++
  }

  stats() {
    this.#prune(performance.now())
    return {
      size: this.#entries.size, bytes: this.#bytes, capacity: this.#capacity, maxBytes: this.#maxBytes,
      ttlMs: this.#ttl, hits: this.#hits, misses: this.#misses, evictions: this.#evictions,
      expired: this.#expired, rejected: this.#rejected,
    }
  }

  #approved(content: string, plan: ContextPlan) {
    if (!this.#accept) return true
    try {
      return this.#accept(content, plan.messages.map(message => ({ ...message }))) === true
    } catch {
      return false
    }
  }

  #remove(key: string) {
    const old = this.#entries.get(key)
    if (!old) return
    this.#entries.delete(key)
    this.#bytes -= old.bytes
  }

  #prune(now: number) {
    for (const [key, entry] of this.#entries) {
      if (entry.expires <= now) {
        this.#remove(key)
        this.#expired++
      }
    }
  }

  [probe](provider: ModelProvider, state: SessionState, plan: ContextPlan, actor: number | null) {
    if (this.#provider !== provider) {
      throw new InkWorldError('重放缓存必须绑定到当前模型提供方。', 'REPLAY_PROVIDER_MISMATCH')
    }
    // 键只保留摘要，不在缓存中多留一份会话原文。顺序、角色和空白均参与比较。
    const key = createHash('sha256')
      .update(JSON.stringify([plan.atSeq, actor, plan.messages])).digest('hex')
    const generation = this.#generation
    this.#prune(performance.now())
    const entry = this.#entries.get(key)
    if (entry) {
      this.#remove(key)
      // 规则中的 forbid 列表可能变化，即使面向模型的文字完全一样。
      if (!checkHardRules(entry.content, state.lore).length &&
          this.#approved(entry.content, plan) && generation === this.#generation) {
        this.#entries.set(key, entry)
        this.#bytes += entry.bytes
        this.#hits++
        return { hit: true as const, content: entry.content }
      }
      this.#rejected++
    }
    this.#misses++
    return {
      hit: false as const,
      commit: (content: string) => {
        if (generation !== this.#generation || !content.trim()) return
        const bytes = Buffer.byteLength(content)
        if (bytes > this.#maxBytes) return
        if (!this.#approved(content, plan) || generation !== this.#generation) {
          this.#rejected++
          return
        }
        const now = performance.now()
        this.#prune(now)
        this.#remove(key)
        while (this.#entries.size >= this.#capacity || this.#bytes + bytes > this.#maxBytes) {
          this.#remove(this.#entries.keys().next().value!)
          this.#evictions++
        }
        this.#entries.set(key, { content, bytes, expires: now + this.#ttl })
        this.#bytes += bytes
      },
    }
  }
}

export function openReplay(
  cache: ReplayCache, provider: ModelProvider, state: SessionState, plan: ContextPlan, actor: number | null,
) {
  return cache[probe](provider, state, plan, actor)
}
