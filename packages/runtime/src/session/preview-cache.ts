import { cloneContextPlan, type ContextPlan } from '@inkworld/core'

export interface PreviewCacheStats {
  capacity: number
  size: number
  hits: number
  misses: number
  evictions: number
  reusedForTurns: number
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

  constructor(private readonly capacity: number) {}

  clear(): void {
    this.version = undefined
    this.plans.clear()
  }

  stats(): PreviewCacheStats {
    return {
      capacity: this.capacity, size: this.plans.size, hits: this.hits, misses: this.misses,
      evictions: this.evictions, reusedForTurns: this.reusedForTurns,
    }
  }

  key(version: object | undefined, atSeq: number, actor: number | null, input: string) {
    if (this.version !== version) {
      this.plans.clear()
      this.version = version
    }
    if (!version || !this.capacity || input.length > 4096) return undefined
    return `${atSeq}|${actor ?? ''}|${input}`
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
    this.plans.delete(key)
    this.plans.set(key, plan)
    return cloneContextPlan(plan)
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
