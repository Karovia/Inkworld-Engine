import { createHash } from 'node:crypto'
import { InkWorldError, type Extraction } from '@inkworld/core'
import type { ExtractionRequest, ModelProvider } from '../provider/types.js'
import { CommittedCache, type CacheLimits } from './committed-cache.js'
import { validateExtraction } from './extraction.js'

export interface ExtractionCacheOptions extends CacheLimits {
  /** 可选的同步复用条件。参数是副本。抛错和返回非 true 都拒绝缓存，不影响正常写入。 */
  accept?: (result: Extraction, request: ExtractionRequest) => boolean
}

// 只允许复用完全有据可查的抽取。取代目标的数字 id 只在原存档内有效。
// 关系的无效引用会被过滤，事实的无效引用会被隔离，两种情况均不能对外发布。
function shareable(result: Extraction, request: ExtractionRequest) {
  validateExtraction(result, request)
  if (result.facts.some(f => f.supersedesFactId !== null) ||
      result.relations.some(r => r.supersedesRelationId !== null)) return false
  const sources = new Map(request.turns.map(t => [t.seq, t.content]))
  return [...result.facts, ...result.relations].every(item =>
    item.sourceQuote.trim() && sources.get(item.sourceTurn)?.includes(item.sourceQuote))
}

// 内存中新写入的对象与重开存档读出的字段顺序可能不同，数组的顺序必须保留。
function requestKey(actor: number | null, request: ExtractionRequest) {
  const text = JSON.stringify([actor, request], (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))
      : value)
  return createHash('sha256').update(text).digest('hex')
}

const prepare = Symbol('prepareExtraction')

/**
 * 只缓存成功提交的旧文摘要和抽取结果，不复用新回复。每个用户、故事、provider
 * 实例单独创建。抽取器需要仅依赖请求参数，若模型或设置变化应清空实例。
 */
export class ExtractionCache {
  readonly #provider: ModelProvider
  readonly #cache: CommittedCache
  readonly #accept: ExtractionCacheOptions['accept']

  constructor(provider: ModelProvider, options: ExtractionCacheOptions = {}) {
    this.#provider = provider
    this.#cache = new CommittedCache('EXTRACTION_CACHE', options)
    this.#accept = options.accept
  }

  clear() { this.#cache.clear() }
  stats() { return this.#cache.stats() }

  [prepare](provider: ModelProvider, actor: number | null, timeoutMs: number, signal?: AbortSignal) {
    if (provider !== this.#provider) {
      throw new InkWorldError('抽取缓存必须绑定到当前模型提供方。', 'EXTRACTION_CACHE_PROVIDER_MISMATCH')
    }
    const generation = this.#cache.generation
    return (request: ExtractionRequest) => {
      // 生成正文期间若缓存被清空，本轮既不读取新缓存，也不能把旧请求填回去。
      if (generation !== this.#cache.generation) return
      const key = requestKey(actor, request)
      return this.#cache.reserve(key, text => {
        const result: Extraction = JSON.parse(text)
        return shareable(result, request) &&
          (!this.#accept || this.#accept(result, structuredClone(request)) === true)
      }, timeoutMs, signal)
    }
  }
}

export function prepareExtraction(
  cache: ExtractionCache, provider: ModelProvider, actor: number | null, timeoutMs: number, signal?: AbortSignal,
) {
  return cache[prepare](provider, actor, timeoutMs, signal)
}

export type ExtractionLookup = ReturnType<typeof prepareExtraction>
export type ExtractionLease = Awaited<ReturnType<ExtractionLookup>>

// provider 可能附加无法序列化的调试信息。仅收录抽取协议字段，缓存失败不能影响已提交的事务。
const fields = [
  'summary', 'facts', 'relations', 'level', 'coversFromSeq', 'coversToSeq', 'content', 'tokenCount',
  'sourceSummaryIds', 'entityName', 'keys', 'believedByName', 'sourceTurn', 'sourceQuote', 'supersedesFactId',
  'fromEntityName', 'toEntityName', 'kind', 'supersedesRelationId',
]
export function commitExtraction(lease: ExtractionLease, result: Extraction) {
  if (!lease || lease.hit) return
  let text: string
  try {
    text = JSON.stringify(result, fields)
  } catch {
    return
  }
  lease.commit(text)
}
