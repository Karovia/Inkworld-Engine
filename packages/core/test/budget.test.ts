import { beforeEach, describe, expect, it } from 'vitest'
import { allocateBudget, type Candidate } from '../src/budget.js'
import type { BudgetConfig } from '../src/types/index.js'
import { makeSummary, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

const budget: BudgetConfig = {
  total: 1000,
  shares: { recent: 0.5, memory: 0.25, summary: 0.15, lore: 0.1 },
}

/**
 * 不留全局剩余的紧预算。用于观测「桶内截断」与「必选池挤占」本身 ——
 * 用上面那个 budget 的话，溢出条目会被额度让渡补回来，就测不到截断了。
 * （preflight 裁决 C1）
 */
const tight: BudgetConfig = {
  total: 250,
  shares: { recent: 0, memory: 1, summary: 0, lore: 0 },
}

let candidateId = 0
function candidate(overrides: Partial<Candidate> = {}): Candidate {
  candidateId += 1
  return {
    source: 'fact',
    id: candidateId,
    content: '内容',
    tokenCount: 100,
    bucket: 'memory',
    reason: 'keyword',
    matchedKeys: [],
    position: 'atDepth',
    depth: 2,
    order: 100,
    believedByName: null,
    ...overrides,
  }
}

describe('allocateBudget 的额度控制', () => {
  it('memory 桶额度为 250，第三条 100token 的条目被砍', () => {
    const items = [candidate(), candidate(), candidate()]

    const result = allocateBudget(items, tight)

    expect(result.selected).toHaveLength(2)
    expect(result.dropped).toHaveLength(1)
    expect(result.usage.memory).toEqual({ limit: 250, used: 200 })
  })

  it('桶内按 order 升序保留，被砍的是 order 大的', () => {
    const keep = candidate({ order: 1, tokenCount: 200 })
    const cut = candidate({ order: 999, tokenCount: 200 })

    const result = allocateBudget([cut, keep], tight)

    expect(result.selected.map((item) => item.id)).toEqual([keep.id])
    expect(result.dropped.map((item) => item.id)).toEqual([cut.id])
  })

  it('恰好装满本桶额度的条目入选（边界为闭区间，桶内序不变）', () => {
    const twoBuckets: BudgetConfig = {
      total: 300,
      shares: { recent: 0.5, memory: 0.5, summary: 0, lore: 0 },
    }
    const first = candidate({ tokenCount: 75, order: 1 })
    const fill = candidate({ tokenCount: 75, order: 2 })
    const recent = candidate({ tokenCount: 100, order: 3, bucket: 'recent' })

    // 75 + 75 恰好装满 memory 的 150。若边界误写成开区间，fill 会先溢出、
    // 再靠让渡补回 —— 条目虽然还在，但排到了 recent 之后，顺序立刻显形
    const result = allocateBudget([first, fill, recent], twoBuckets)

    expect(result.selected.map((item) => item.id)).toEqual([first.id, fill.id, recent.id])
    expect(result.dropped).toEqual([])
    expect(result.usage.memory).toEqual({ limit: 150, used: 150 })
  })

  it('被砍条目记录桶名与原因，不静默丢弃', () => {
    const result = allocateBudget([candidate({ tokenCount: 9999 })], tight)

    expect(result.dropped[0]).toMatchObject({
      bucket: 'memory',
      reason: 'budgetExceeded',
    })
  })
})

describe('allocateBudget 的必选池（验收条款 6）', () => {
  it('铁律永不被砍，即使远超总预算', () => {
    const rule = candidate({ bucket: 'hardRules', reason: 'hardRule', tokenCount: 99999 })

    const result = allocateBudget([rule], tight)

    expect(result.selected.map((item) => item.id)).toEqual([rule.id])
    expect(result.dropped).toEqual([])
  })

  it('always 条目永不被砍，即使超出本桶额度', () => {
    const pinned = [
      candidate({ reason: 'always', tokenCount: 200 }),
      candidate({ reason: 'always', tokenCount: 200 }),
    ]

    const result = allocateBudget(pinned, tight)

    expect(result.dropped).toEqual([])
    expect(result.usage.memory.used).toBe(400)
  })

  it('必选池挤满后，同桶的关键词条目被砍', () => {
    const pinned = candidate({ reason: 'always', tokenCount: 250 })
    const triggered = candidate({ reason: 'keyword', tokenCount: 100 })

    const result = allocateBudget([pinned, triggered], tight)

    expect(result.selected.map((item) => item.id)).toEqual([pinned.id])
    expect(result.dropped.map((item) => item.id)).toEqual([triggered.id])
  })
})

describe('allocateBudget 的额度让渡', () => {
  it('其他桶没用满时，剩余额度补给被丢弃的条目', () => {
    // memory 额度 250，三条各 100 会砍掉一条；
    // recent/summary/lore 全空，剩余 750，足够补回
    const items = [candidate(), candidate(), candidate()]

    const result = allocateBudget(items, budget)

    expect(result.selected).toHaveLength(3)
    expect(result.dropped).toEqual([])
  })

  it('让渡也不够时仍有条目被砍，且总量不超 total', () => {
    const items = Array.from({ length: 20 }, () => candidate({ tokenCount: 100 }))

    const result = allocateBudget(items, budget)

    const used = result.selected.reduce((sum, item) => sum + item.tokenCount, 0)
    expect(used).toBeLessThanOrEqual(budget.total)
    expect(result.dropped.length).toBeGreaterThan(0)
  })

  it('让渡补到恰好等于剩余额度也收入（闭区间边界）', () => {
    const items = Array.from({ length: 20 }, () => candidate({ tokenCount: 100 }))

    const result = allocateBudget(items, budget)

    // 桶内装下 2 条（200），剩余 800 恰好再补 8 条：第 10 条判定时 100 === 100
    const used = result.selected.reduce((sum, item) => sum + item.tokenCount, 0)
    expect(used).toBe(1000)
    expect(result.dropped).toHaveLength(10)
  })

  it('让渡按 order 升序补，优先级高的先回来', () => {
    const items = [
      candidate({ order: 1, tokenCount: 200, bucket: 'summary' }),
      candidate({ order: 2, tokenCount: 200, bucket: 'summary' }),
      candidate({ order: 3, tokenCount: 200, bucket: 'summary' }),
    ]

    // summary 额度 150，三条全部超额；让渡后按 order 补
    const result = allocateBudget(items, budget)

    expect(result.selected.map((item) => item.order)).toEqual([1, 2, 3])
  })

  it('铁律的消耗不占其他桶的额度', () => {
    const rule = candidate({ bucket: 'hardRules', reason: 'hardRule', tokenCount: 900 })
    const facts = [candidate({ tokenCount: 100 }), candidate({ tokenCount: 100 })]

    const result = allocateBudget([rule, ...facts], budget)

    expect(result.dropped).toEqual([])
    expect(result.usage.hardRules.used).toBe(900)
  })
})

it('常驻条目超出分桶时，其他桶内的可选项不能再突破总额', () => {
  const mandatory = candidate({ reason: 'always', tokenCount: 900 })
  const turn = candidate({ bucket: 'recent', reason: 'recent', tokenCount: 200 })
  const plan = allocateBudget([mandatory, turn], budget)
  expect(plan.selected).toEqual([mandatory])
  expect(plan.dropped[0]?.id).toBe(turn.id)
})

describe('按需构造原文与摘要', () => {
  it('交错同序候选、零成本条目和借用额度时，与完整构造逐项一致', () => {
    const turns = [5, 13, 2, 0, 7].map((tokenCount, i) => makeTurn({
      seq: 10 - i, speaker: i % 2 === 0 ? '守卫' : null, tokenCount,
    }))
    const summaries = [4, 6, 0, 1].map((tokenCount, i) => makeSummary({ coversToSeq: 10 - i, tokenCount }))
    const optional = [
      candidate({ order: 0, tokenCount: 2 }),
      candidate({ order: -1, reason: 'always', tokenCount: 1 }),
      candidate({ order: 0.5, tokenCount: 3 }),
      candidate({ order: 1, tokenCount: 2 }),
      candidate({ order: 99, tokenCount: 1 }),
    ]
    const explicit = [
      ...optional,
      ...turns.map((t, i) => candidate({
        id: t.id, source: 'turn', reason: 'recent', bucket: 'recent',
        content: t.speaker === null ? t.content : t.speaker + '：' + t.content, tokenCount: t.tokenCount,
        position: 'atDepth', depth: i + 1, order: i, matchedKeys: [], believedByName: null,
      })),
      ...summaries.map((s, i) => candidate({
        id: s.id, source: 'summary', reason: 'summary', bucket: 'summary',
        content: s.content, tokenCount: s.tokenCount, position: 'beforeSummary',
        depth: null, order: i, matchedKeys: [], believedByName: null,
      })),
    ]
    for (const shares of [budget.shares, { recent: 0, memory: 0, lore: 0, summary: 0 }]) {
      for (let total = 1; total <= 55; total++) {
        const options = { total, shares }
        expect(allocateBudget(optional, options, { turns, summaries })).toEqual(allocateBudget(explicit, options))
      }
    }
  })

  it('落选历史不读取正文，仍报告来源、标识、成本和顺序', () => {
    const turn = { ...makeTurn({ tokenCount: 10 }), get content(): string { throw new Error('读取了原文') } }
    const summary = { ...makeSummary({ tokenCount: 8 }), get content(): string { throw new Error('读取了摘要') } }
    const plan = allocateBudget([], { ...budget, total: 1 }, { turns: [turn], summaries: [summary] })
    expect(plan.selected).toEqual([])
    expect(plan.dropped).toEqual([
      { source: 'turn', id: turn.id, tokenCount: 10, bucket: 'recent', reason: 'budgetExceeded' },
      { source: 'summary', id: summary.id, tokenCount: 8, bucket: 'summary', reason: 'budgetExceeded' },
    ])
  })
})
