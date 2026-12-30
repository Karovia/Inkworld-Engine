import { createHash } from 'node:crypto'
import { checkHardRules, InkWorldError, type ContextPlan, type Message, type SessionState } from '@inkworld/core'
import type { ModelProvider } from '../provider/types.js'
import { CommittedCache, type CacheLimits } from './committed-cache.js'

export interface ReplayCacheOptions extends CacheLimits {
  /** 纯同步校验。只接受显式 true，返回 false 或抛错都放弃复用。不会改写模型原文。 */
  accept?: (reply: string, messages: readonly Readonly<Message>[]) => boolean
}

// 不向调用方暴露写入记录的接口。仅在 TurnRunner 已经提交合格的原文后填充。
const probe = Symbol('openReplay')

/**
 * 同一提供方、同一信任域内的确定性分支重放。只有显式传给 turn 才会读写。
 * 调用方应为每个用户和故事创建独立实例，更换模型设置或结束使用时 clear()。
 */
export class ReplayCache {
  readonly #cache: CommittedCache
  readonly #provider: ModelProvider
  readonly #accept: ReplayCacheOptions['accept']

  constructor(provider: ModelProvider, options: ReplayCacheOptions = {}) {
    this.#provider = provider
    this.#accept = options.accept
    this.#cache = new CommittedCache('REPLAY', options)
  }

  clear() { this.#cache.clear() }
  stats() { return this.#cache.stats() }

  [probe](
    provider: ModelProvider, state: SessionState, plan: ContextPlan, actor: number | null,
    timeoutMs: number, signal?: AbortSignal,
  ) {
    if (this.#provider !== provider) {
      throw new InkWorldError('重放缓存必须绑定到当前模型提供方。', 'REPLAY_PROVIDER_MISMATCH')
    }
    // 键只保留摘要，不在缓存中多留一份会话原文。顺序、角色和空白均参与比较。
    const key = createHash('sha256')
      .update(JSON.stringify([plan.atSeq, actor, plan.messages])).digest('hex')
    return this.#cache.reserve(key, content => {
      // 铁律可能在给模型的文字不变时改变，读取时再查一次。
      if (checkHardRules(content, state.lore).length) return false
      return !this.#accept || this.#accept(content, plan.messages.map(m => ({ ...m }))) === true
    }, timeoutMs, signal)
  }
}

export function openReplay(
  cache: ReplayCache, provider: ModelProvider, state: SessionState, plan: ContextPlan, actor: number | null,
  timeoutMs: number, signal?: AbortSignal,
) {
  return cache[probe](provider, state, plan, actor, timeoutMs, signal)
}
