import { InkWorldError } from '@inkworld/core'
import { checkCancellation, requestWithTimeout } from '../provider/request.js'

/** 进程内缓存。每条记录独立过期，LRU 淘汰。在调用方的事务完成前不发布任何内容。 */
export interface CacheLimits {
  /** 默认五分钟，命中不延长寿命。 */
  ttlMs?: number
  /** 最多保留 32 条记录，可配置。开启合并时也限制并发键数。 */
  capacity?: number
  /** 有效载荷的 UTF-8 字节上限，默认 1 MiB。 */
  maxBytes?: number
  /** 等待相同请求的首个分支，默认关闭。等待失败不会自动重发。 */
  coalesce?: boolean
}

type Scope = 'REPLAY' | 'EXTRACTION_CACHE'
type Accept = (content: string) => boolean

// 只广播「可以再次查缓存」。等待者不能直接拿到未提交的回复或其他分支的异常。
type Waiters = Set<() => void>

function waitForCommit(waiters: Waiters, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      waiters.delete(finish)
      signal.removeEventListener('abort', finish)
      if (signal.aborted) reject(signal.reason)
      else resolve()
    }
    waiters.add(finish)
    signal.addEventListener('abort', finish, { once: true })
  })
}

interface RecordEntry {
  content: string
  expires: number
  bytes: number
}

/** 内部使用。外部只能传入有类型的缓存，无法自己发布结果。 */
export class CommittedCache {
  readonly #entries = new Map<string, RecordEntry>()
  readonly #pending = new Map<string, Waiters>()
  readonly #coalesce: boolean
  readonly #ttl: number
  readonly #capacity: number
  readonly #maxBytes: number
  #bytes = 0
  #generation = 0
  #waits = 0
  #hits = 0
  #misses = 0
  #evictions = 0
  #expired = 0
  #rejected = 0

  constructor(private readonly scope: Scope, options: CacheLimits) {
    const name = scope === 'REPLAY' ? 'ReplayCache' : 'ExtractionCache'
    const code = scope === 'REPLAY' ? 'INVALID_REPLAY_CACHE' : 'INVALID_EXTRACTION_CACHE'
    function positive(n: number, field: string) {
      if (!Number.isSafeInteger(n) || n < 1) {
        throw new InkWorldError(`${name} 的 ${field} 必须是正整数。`, code)
      }
      return n
    }
    if (options.coalesce !== undefined && typeof options.coalesce !== 'boolean') {
      throw new InkWorldError(`${name} 的 coalesce 必须是布尔值。`, code)
    }
    this.#coalesce = options.coalesce === true
    this.#ttl = positive(options.ttlMs ?? 300_000, 'ttlMs')
    this.#capacity = positive(options.capacity ?? 32, 'capacity')
    this.#maxBytes = positive(options.maxBytes ?? 1_048_576, 'maxBytes')
  }

  /** 释放正文，同时阻止尚未完成的旧请求回填。计数器保留。 */
  clear() {
    this.#entries.clear()
    this.#bytes = 0
    this.#generation++
    for (const waiters of this.#pending.values()) {
      for (const finish of waiters) finish()
    }
    this.#pending.clear()
  }

  stats() {
    this.#prune(performance.now())
    return {
      size: this.#entries.size, bytes: this.#bytes, capacity: this.#capacity, maxBytes: this.#maxBytes,
      ttlMs: this.#ttl, hits: this.#hits, misses: this.#misses, evictions: this.#evictions,
      expired: this.#expired, rejected: this.#rejected,
      pending: this.#pending.size, waits: this.#waits,
    }
  }

  get generation() { return this.#generation }

  #approved(accept: Accept, content: string) {
    try {
      return accept(content) === true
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

  #lookup(key: string, accept: Accept, generation: number) {
    this.#prune(performance.now())
    const entry = this.#entries.get(key)
    if (entry) {
      if (this.#approved(accept, entry.content) && generation === this.#generation) {
        this.#entries.delete(key)
        this.#entries.set(key, entry)
        this.#hits++
        return { hit: true as const, content: entry.content }
      }
      this.#rejected++
    }
    return undefined
  }

  reserve(key: string, accept: Accept, timeoutMs: number, signal?: AbortSignal) {
    const generation = this.#generation
    const pending = this.#pending.get(key)
    if (pending) {
      this.#waits++
      return requestWithTimeout(s => waitForCommit(pending, s), timeoutMs, signal).then(() => {
        checkCancellation(signal)
        if (generation !== this.#generation) {
          throw new InkWorldError('缓存已清空，等待中的分支已取消。', `${this.scope}_CLEARED`)
        }
        const hit = this.#lookup(key, accept, generation)
        if (!hit) {
          throw new InkWorldError('没有可复用的已提交结果。请检查首个分支及当前规则。', `${this.scope}_UNAVAILABLE`)
        }
        return hit
      })
    }
    const hit = this.#lookup(key, accept, generation)
    if (hit) return hit
    // 只有准备重新生成的请求可以替换旧条目。等待者的私有规则不影响同组其他分支。
    this.#remove(key)
    if (this.#coalesce && this.#pending.size >= this.#capacity) {
      throw new InkWorldError('缓存的并发请求已满，请等待已有分支完成。', `${this.scope}_CAPACITY`)
    }
    const waiters = this.#coalesce && generation === this.#generation ? new Set<() => void>() : undefined
    if (waiters) this.#pending.set(key, waiters)
    this.#misses++
    return {
      hit: false as const,
      release: () => {
        // clear 后创建的同名新请求不属于上一轮，不能由旧请求唤醒。
        if (!waiters || this.#pending.get(key) !== waiters) return
        this.#pending.delete(key)
        for (const finish of waiters) finish()
      },
      commit: (content: string) => {
        if (generation !== this.#generation || !content.trim()) return
        const bytes = Buffer.byteLength(content)
        if (bytes > this.#maxBytes) return
        if (!this.#approved(accept, content) || generation !== this.#generation) {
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
