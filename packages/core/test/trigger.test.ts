import { beforeEach, describe, expect, it } from 'vitest'
import { scanTriggers } from '../src/trigger.js'
import type { VisibleState } from '../src/visibility.js'
import { makeEntity, makeFact, makeRelation, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

function visible(overrides: Partial<VisibleState> = {}): VisibleState {
  return {
    entities: [],
    facts: [],
    relations: [],
    lore: [],
    turns: [],
    summaries: [],
    ...overrides,
  }
}

const options = { atSeq: 10, scanDepth: 3, currentInput: '' }

describe('scanTriggers', () => {
  it('条目自己的 keys 命中当前输入', () => {
    const fact = makeFact({ keys: ['手臂', '伤'] })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '她的手臂怎么了',
    })

    expect(hits).toEqual([{ source: 'fact', id: fact.id, matchedKeys: ['手臂'] }])
  })

  it('多个 keys 同时命中时全部记录，便于排查召回', () => {
    const fact = makeFact({ keys: ['手臂', '伤'] })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '她手臂上的伤好了吗',
    })

    expect(hits[0]?.matchedKeys).toEqual(['手臂', '伤'])
  })

  it('提到实体别名时召回关于该实体的事实', () => {
    const aliria = makeEntity({ name: '艾莉亚', aliases: ['红发女人'] })
    const fact = makeFact({ entityId: aliria.id, keys: [] })

    const hits = scanTriggers(visible({ entities: [aliria], facts: [fact] }), {
      ...options,
      currentInput: '那个红发女人去哪了',
    })

    expect(hits.map((hit) => hit.id)).toEqual([fact.id])
    expect(hits[0]?.matchedKeys).toEqual(['红发女人'])
  })

  it('关系的任一端实体被提及即命中', () => {
    const aliria = makeEntity({ name: '艾莉亚' })
    const player = makeEntity({ name: '你' })
    const relation = makeRelation({
      fromEntityId: aliria.id,
      toEntityId: player.id,
      keys: [],
    })

    const hits = scanTriggers(visible({ entities: [aliria, player], relations: [relation] }), {
      ...options,
      currentInput: '艾莉亚还信我吗',
    })

    expect(hits).toEqual([{ source: 'relation', id: relation.id, matchedKeys: ['艾莉亚'] }])
  })

  it('扫描最近 scanDepth 轮的原文，不只看当前输入', () => {
    const fact = makeFact({ keys: ['地窖'] })
    const turns = [makeTurn({ seq: 9, content: '我们下到地窖' }), makeTurn({ seq: 10, content: '好黑' })]

    const hits = scanTriggers(visible({ facts: [fact], turns }), options)

    expect(hits).toHaveLength(1)
  })

  it('扫描窗口边界：恰好在窗内的第 scanDepth 轮要扫，恰好在窗外的一轮不扫', () => {
    const cellar = makeFact({ keys: ['地窖'] })
    const torch = makeFact({ keys: ['火把'] })
    const turns = [
      makeTurn({ seq: 7, content: '墙上有火把' }), // earliest-1 = 7，出窗
      makeTurn({ seq: 8, content: '我们下到地窖' }), // 恰好 earliest = atSeq - scanDepth + 1，在内
    ]

    const hits = scanTriggers(visible({ facts: [cellar, torch], turns }), options)

    expect(hits.map((hit) => hit.id)).toEqual([cellar.id])
  })

  it('恰好等于 atSeq 的当轮原文也在扫描范围内', () => {
    const fact = makeFact({ keys: ['地窖'] })
    const turns = [makeTurn({ seq: 10, content: '我们回到了地窖' })]

    const hits = scanTriggers(visible({ facts: [fact], turns }), options)

    expect(hits.map((hit) => hit.id)).toEqual([fact.id])
  })

  it('关系另一端实体被提及时也命中（to 端）', () => {
    const aliria = makeEntity({ name: '艾莉亚' })
    const player = makeEntity({ name: '旅人' })
    const relation = makeRelation({
      fromEntityId: aliria.id,
      toEntityId: player.id,
      keys: [],
    })

    const hits = scanTriggers(visible({ entities: [aliria, player], relations: [relation] }), {
      ...options,
      currentInput: '旅人往前一步',
    })

    expect(hits).toEqual([{ source: 'relation', id: relation.id, matchedKeys: ['旅人'] }])
  })

  it('scanDepth 之外的轮次不扫（防止越玩越慢）', () => {
    const fact = makeFact({ keys: ['地窖'] })
    const turns = [makeTurn({ seq: 2, content: '我们下到地窖' }), makeTurn({ seq: 10, content: '好黑' })]

    const hits = scanTriggers(visible({ facts: [fact], turns }), options)

    expect(hits).toEqual([])
  })

  it('always 条目不返回（属于必选池，避免重复计费）', () => {
    const fact = makeFact({ keys: ['手臂'], always: true })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '她的手臂',
    })

    expect(hits).toEqual([])
  })

  it('既无 keys 命中也未提及实体则不命中', () => {
    const fact = makeFact({ keys: ['手臂'] })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '天气不错',
    })

    expect(hits).toEqual([])
  })
})

it('多个匹配共用同一个实体别名时，命中清单互相独立', () => {
  const entity = makeEntity({ aliases: ['她'] })
  const a = makeFact({ entityId: entity.id })
  const b = makeFact({ entityId: entity.id })
  const result = scanTriggers(visible({ entities: [entity], facts: [a, b] }), {
    ...options, currentInput: '她',
  })
  result[0]!.matchedKeys.push('新增')
  expect(result[1]?.matchedKeys).toEqual(['她'])
})
