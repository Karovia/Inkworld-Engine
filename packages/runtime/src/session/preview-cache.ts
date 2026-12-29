import { cloneContextPlan, type ContextPlan } from '@inkworld/core'

export interface PreviewCacheStats {
  capacity: number
  size: number
  hits: number
  misses: number
  evictions: number
  reusedForTurns: number
  /** 同一批次中重复的输入。单独计数，不算作从既有缓存中读取。 */
  batchCoalesced: number
}

/**
 * 只存单个会话的预览计划。版本来自上一次经过 SQLite 校验的快照，
 * 即使同一个 seq 下有新的抽取、纠错或库外写入，也会整体失效。
 */
export class PreviewCache {
  private version: object | undefined
  private readonly plans = new Map<string, ContextPlan>()
  private hits = 0
  private misses = 0
  private evictions = 0
  private reusedForTurns = 0
  private batchCoalesced = 0

  constructor(private readonly capacity: number) {}

  clear(): void {
    this.version = undefined
    this.plans.clear()
  }

  stats(): PreviewCacheStats {
    return {
      capacity: this.capacity, size: this.plans.size, hits: this.hits, misses: this.misses,
      evictions: this.evictions, reusedForTurns: this.reusedForTurns, batchCoalesced: this.batchCoalesced,
    }
  }

  private sync(version: object | undefined) {
    if (this.version !== version) {
      this.plans.clear()
      this.version = version
    }
  }

  key(version: object | undefined, atSeq: number, actor: number | null, input: string) {
    this.sync(version)
    if (!version || !this.capacity || input.length > 4096) return undefined
    return `${atSeq}|${actor ?? ''}|${input}`
  }

  private touch(key: string, plan: ContextPlan) {
    this.plans.delete(key)
    this.plans.set(key, plan)
  }

  lookup(key: string | undefined, forTurn = false): ContextPlan | undefined {
    if (key === undefined) return
    const plan = this.plans.get(key)
    if (!plan) {
      if (!forTurn) this.misses++
      return
    }
    this.hits++
    if (forTurn) this.reusedForTurns++
    this.touch(key, plan)
    return cloneContextPlan(plan)
  }

  /** 先按批次开始时的快照查找，避免前面的新选项把后面的已缓存选项挤掉。 */
  batch(
    version: object | undefined, atSeq: number, actor: number | null, inputs: readonly string[],
    assemble: (missing: readonly string[]) => ContextPlan[],
  ): ContextPlan[] {
    this.sync(version)
    if (!version || !this.capacity || !inputs.length) return assemble(inputs)

    const plans = new Array<ContextPlan>(inputs.length)
    const first = new Map<string, number>()
    const pending: number[] = []
    const repeats: [number, number][] = []
    let hits = 0
    for (const [i, input] of inputs.entries()) {
      const key = this.key(version, atSeq, actor, input)
      if (key !== undefined) {
        const index = first.get(key)
        if (index !== undefined) {
          repeats.push([i, index])
          // 按最后一次访问顺序保留，索引仍指向首次生成的独立结果。
          first.delete(key)
          first.set(key, index)
          continue
        }
        first.set(key, i)
        const cached = this.plans.get(key)
        if (cached) {
          plans[i] = cloneContextPlan(cached)
          hits++
          continue
        }
      }
      pending.push(i)
    }

    if (pending.length) {
      const missing = pending.length === inputs.length ? inputs : pending.map(i => inputs[i]!)
      const fresh = assemble(missing)
      for (const [j, i] of pending.entries()) plans[i] = fresh[j]!
    }
    for (const [i, index] of repeats) plans[i] = cloneContextPlan(plans[index]!)
    this.hits += hits
    this.misses += first.size - hits
    this.batchCoalesced += repeats.length

    // 只复制本批能保留的计划。已有计划和返回给应用的可变副本始终分离。
    let skip = first.size - this.capacity
    for (const [key, i] of first) {
      if (skip-- > 0) continue
      const cached = this.plans.get(key)
      if (cached) this.touch(key, cached)
      else this.remember(key, plans[i]!)
    }
    return plans
  }

  remember(key: string | undefined, plan: ContextPlan) {
    if (key === undefined || plan.selected.length + plan.dropped.length > 4096) return
    let chars = 0
    for (const message of plan.messages) {
      chars += message.content.length
      if (chars > 131072) return
    }
    this.plans.delete(key)
    if (this.plans.size >= this.capacity) {
      this.plans.delete(this.plans.keys().next().value!)
      this.evictions++
    }
    this.plans.set(key, cloneContextPlan(plan))
  }
}
