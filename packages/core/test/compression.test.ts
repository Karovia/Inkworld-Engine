import { beforeEach, describe, expect, it } from 'vitest'
import { planCompression } from '../src/compression.js'
import { DEFAULT_BUDGET } from '../src/types/index.js'
import { makeState, makeSummary, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

// 近场额度 = 1000 × 0.5 = 500
const config = {
  budget: { total: 1000, shares: DEFAULT_BUDGET.shares },
  summariesPerLevel: 4,
}

describe('planCompression 的触发条件', () => {
  it('未压缩原文在额度内则不压缩', () => {
    const state = makeState({
      currentSeq: 3,
      turns: [
        makeTurn({ seq: 1, tokenCount: 100 }),
        makeTurn({ seq: 2, tokenCount: 100 }),
        makeTurn({ seq: 3, tokenCount: 100 }),
      ],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
    expect(plan.reason).toBe('none')
    expect(plan.turnSeqs).toEqual([])
  })

  it('恰好等于近场额度不触发（闭区间边界）', () => {
    const state = makeState({
      currentSeq: 3,
      turns: [
        makeTurn({ seq: 1, tokenCount: 200 }),
        makeTurn({ seq: 2, tokenCount: 150 }),
        makeTurn({ seq: 3, tokenCount: 150 }),
      ],
    })

    // 200 + 150 + 150 = 500，恰好等于近场额度：在额度内，不压
    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
    expect(plan.reason).toBe('none')
  })

  it('coversToSeq 覆盖边界为闭区间：恰好被压到的那轮不算未压缩', () => {
    const state = makeState({
      currentSeq: 3,
      summaries: [makeSummary({ level: 1, coversFromSeq: 1, coversToSeq: 2 })],
      turns: [
        makeTurn({ seq: 1, tokenCount: 300 }),
        makeTurn({ seq: 2, tokenCount: 300 }),
        makeTurn({ seq: 3, tokenCount: 300 }),
      ],
    })

    // 摘要压到第 2 句为止，第 2 句已覆盖；未压缩的只剩第 3 句（300 ≤ 500）
    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
  })

  it('超过近场额度时压缩最老的若干轮', () => {
    const state = makeState({
      currentSeq: 4,
      turns: [
        makeTurn({ seq: 1, tokenCount: 200 }),
        makeTurn({ seq: 2, tokenCount: 200 }),
        makeTurn({ seq: 3, tokenCount: 200 }),
        makeTurn({ seq: 4, tokenCount: 200 }),
      ],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(true)
    expect(plan.reason).toBe('recentOverBudget')
    // 压掉最老两轮后剩 400 已落回 500 额度内，第三轮不必压 ——
    // 多压一轮等于无谓地把原文降级成摘要，还多花一次调用。（preflight 裁决 C2）
    expect(plan.turnSeqs).toEqual([1, 2])
    expect(plan.targetLevel).toBe(1)
  })

  it('已被摘要覆盖的轮次不再参与计算', () => {
    const state = makeState({
      currentSeq: 4,
      summaries: [makeSummary({ level: 1, coversFromSeq: 1, coversToSeq: 3 })],
      turns: [
        makeTurn({ seq: 1, tokenCount: 200 }),
        makeTurn({ seq: 2, tokenCount: 200 }),
        makeTurn({ seq: 3, tokenCount: 200 }),
        makeTurn({ seq: 4, tokenCount: 200 }),
      ],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
  })

  it('按 token 触发而非轮数：一条超长独白也会触发', () => {
    const state = makeState({
      currentSeq: 1,
      turns: [makeTurn({ seq: 1, tokenCount: 900 })],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(true)
  })
})

describe('planCompression 的分层', () => {
  it('level 1 摘要达到阈值时合并成 level 2', () => {
    const summaries = [1, 2, 3, 4].map((index) =>
      makeSummary({
        level: 1,
        coversFromSeq: index * 10 - 9,
        coversToSeq: index * 10,
      }),
    )
    const state = makeState({ currentSeq: 40, summaries })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(true)
    expect(plan.reason).toBe('summariesOverThreshold')
    expect(plan.targetLevel).toBe(2)
    expect(plan.turnSeqs).toEqual([])
    expect(plan.sourceSummaryIds).toEqual(summaries.map((summary) => summary.id))
  })

  it('已合并成 level 2 的 level 1 摘要不再重复合并', () => {
    const merged = [1, 2, 3, 4].map((index) =>
      makeSummary({ level: 1, coversFromSeq: index * 10 - 9, coversToSeq: index * 10 }),
    )
    const parent = makeSummary({
      level: 2,
      coversFromSeq: 1,
      coversToSeq: 40,
      sourceSummaryIds: merged.map((summary) => summary.id),
    })
    const state = makeState({ currentSeq: 40, summaries: [...merged, parent] })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
  })
})

it('调用方修改空计划中的数组不会污染下一轮', () => {
  const state = makeState()
  planCompression(state, config).turnSeqs.push(123)
  expect(planCompression(state, config).turnSeqs).toEqual([])
})
