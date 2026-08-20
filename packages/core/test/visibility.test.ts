import { beforeEach, describe, expect, it } from 'vitest'
import { filterVisible } from '../src/visibility.js'
import {
  makeFact,
  makeLore,
  makeRelation,
  makeState,
  makeSummary,
  makeTurn,
  resetIds,
} from './fixtures.js'

beforeEach(resetIds)

const ensemble = { atSeq: 50, mode: 'ensemble' as const, viewpointEntityId: null }

describe('filterVisible 砍掉不该出现的条目', () => {
  it('砍掉已失效的事实（validUntil 已过）', () => {
    const expired = makeFact({ validUntil: 40 })
    const live = makeFact({ validUntil: null })
    const state = makeState({ facts: [expired, live] })

    const visible = filterVisible(state, ensemble)

    expect(visible.facts.map((fact) => fact.id)).toEqual([live.id])
  })

  it('validUntil 恰好等于 atSeq 时视为已失效', () => {
    const state = makeState({ facts: [makeFact({ validUntil: 50 })] })

    expect(filterVisible(state, ensemble).facts).toEqual([])
  })

  it('砍掉还没成立的事实（validFrom 在未来）—— 支撑按时间点回看', () => {
    const future = makeFact({ validFrom: 80 })
    const state = makeState({ facts: [future] })

    expect(filterVisible(state, ensemble).facts).toEqual([])
  })

  it('砍掉被停用的事实', () => {
    const state = makeState({ facts: [makeFact({ enabled: false })] })

    expect(filterVisible(state, ensemble).facts).toEqual([])
  })

  it('砍掉晚于 atSeq 的原文与摘要', () => {
    const state = makeState({
      turns: [makeTurn({ seq: 30 }), makeTurn({ seq: 70 })],
      summaries: [makeSummary({ coversToSeq: 20 }), makeSummary({ coversToSeq: 90 })],
    })

    const visible = filterVisible(state, ensemble)

    expect(visible.turns.map((turn) => turn.seq)).toEqual([30])
    expect(visible.summaries.map((summary) => summary.coversToSeq)).toEqual([20])
  })

  it('边界不对称：validUntil 等于 atSeq 算已失效，而 turn.seq 等于 atSeq 算在场', () => {
    const expiredExactly = makeFact({ validUntil: 50 })
    const liveFact = makeFact({ validUntil: null })
    const turnAtBoundary = makeTurn({ seq: 50 })
    const summaryAtBoundary = makeSummary({ coversToSeq: 50 })
    const state = makeState({
      facts: [expiredExactly, liveFact],
      turns: [turnAtBoundary],
      summaries: [summaryAtBoundary],
    })

    const visible = filterVisible(state, ensemble)

    // validUntil 是开区间右端：到第 50 句就不再成立
    expect(visible.facts.map((fact) => fact.id)).toEqual([liveFact.id])
    // 而轮次与摘要是「截至第 50 句为止的历史」，第 50 句本身在内
    expect(visible.turns.map((turn) => turn.seq)).toEqual([50])
    expect(visible.summaries.map((summary) => summary.coversToSeq)).toEqual([50])
  })

  it('lore 只按 enabled 过滤', () => {
    // 时序无关性由类型保证：LoreEntry 不含 validFrom / validUntil 字段，不是这条测试在管
    const enabledEntry = makeLore({ enabled: true })
    const disabledEntry = makeLore({ enabled: false })
    const state = makeState({ lore: [enabledEntry, disabledEntry] })

    const visible = filterVisible(state, ensemble)

    expect(visible.lore.map((entry) => entry.id)).toEqual([enabledEntry.id])
  })
})

describe('filterVisible 的 believedBy 语义', () => {
  it('ensemble 模式保留角色的主观认知（一个 AI 要演所有角色）', () => {
    const subjective = makeFact({ believedBy: 7, content: '玩家是铁匠' })
    const objective = makeFact({ believedBy: null, content: '玩家是王子' })
    const state = makeState({ facts: [subjective, objective] })

    const visible = filterVisible(state, ensemble)

    expect(visible.facts).toHaveLength(2)
  })

  it('solo 模式只给客观事实与本人的认知', () => {
    const mine = makeFact({ believedBy: 7 })
    const others = makeFact({ believedBy: 9 })
    const objective = makeFact({ believedBy: null })
    const state = makeState({ facts: [mine, others, objective] })

    const visible = filterVisible(state, {
      atSeq: 50,
      mode: 'solo',
      viewpointEntityId: 7,
    })

    expect(visible.facts.map((fact) => fact.id)).toEqual([mine.id, objective.id])
  })

  it('solo 模式同样过滤关系', () => {
    const others = makeRelation({ believedBy: 9 })
    const objective = makeRelation({ believedBy: null })
    const state = makeState({ relations: [others, objective] })

    const visible = filterVisible(state, { atSeq: 50, mode: 'solo', viewpointEntityId: 7 })

    expect(visible.relations.map((relation) => relation.id)).toEqual([objective.id])
  })
})
