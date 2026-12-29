import { beforeEach, describe, expect, it } from 'vitest'
import { assemble } from '../src/assemble.js'
import { renderChatMessages } from '../src/messages.js'
import { DEFAULT_BUDGET } from '../src/types/index.js'
import {
  makeEntity,
  makeFact,
  makeLore,
  makeState,
  makeSummary,
  makeTurn,
  resetIds,
} from './fixtures.js'

beforeEach(resetIds)

const options = {
  atSeq: 10,
  mode: 'ensemble' as const,
  viewpointEntityId: null,
  budget: DEFAULT_BUDGET,
  scanDepth: 3,
}

describe('assemble 的必选池', () => {
  it('铁律必定入选且落在 hardRules 桶', () => {
    const rule = makeLore({ hard: true, forbid: ['枪'], content: '本世界没有火器' })
    const state = makeState({ lore: [rule] })

    const plan = assemble(state, '我掏出武器', options)

    const chosen = plan.selected.find((item) => item.source === 'lore' && item.id === rule.id)
    expect(chosen?.bucket).toBe('hardRules')
    expect(chosen?.reason).toBe('hardRule')
  })

  it('always 的事实必定入选，理由记为 always', () => {
    const fact = makeFact({ always: true, keys: [] })
    const state = makeState({ facts: [fact] })

    const plan = assemble(state, '随便说点什么', options)

    expect(plan.selected.find((item) => item.id === fact.id)?.reason).toBe('always')
  })

  it('钉住的实体注入其 description', () => {
    const entity = makeEntity({ pinned: true, description: '红发，左手有旧伤' })
    const state = makeState({ entities: [entity] })

    const plan = assemble(state, '走', options)

    const chosen = plan.selected.find((item) => item.source === 'entity')
    expect(chosen?.content).toContain('红发')
  })

  it('未钉住且无 description 的实体不注入', () => {
    const state = makeState({ entities: [makeEntity({ pinned: false })] })

    const plan = assemble(state, '走', options)

    expect(plan.selected.filter((item) => item.source === 'entity')).toEqual([])
  })
})

describe('assemble 的触发与近场', () => {
  it('关键词命中的事实入选，并记录命中的词', () => {
    const fact = makeFact({ keys: ['手臂'] })
    const state = makeState({ facts: [fact] })

    const plan = assemble(state, '她的手臂怎么了', options)

    const chosen = plan.selected.find((item) => item.id === fact.id)
    expect(chosen?.reason).toBe('keyword')
    expect(chosen?.matchedKeys).toEqual(['手臂'])
  })

  it('未命中的事实既不入选也不出现在 dropped（从未进入候选池）', () => {
    const fact = makeFact({ keys: ['手臂'] })
    const state = makeState({ facts: [fact] })

    const plan = assemble(state, '天气不错', options)

    expect(plan.selected.some((item) => item.id === fact.id)).toBe(false)
    expect(plan.dropped.some((item) => item.id === fact.id)).toBe(false)
  })

  it('近场原文按 seq 倒序取，落在 recent 桶', () => {
    const state = makeState({
      turns: [makeTurn({ seq: 9, content: '门开了' }), makeTurn({ seq: 10, content: '好黑' })],
    })

    const plan = assemble(state, '继续', options)

    const recent = plan.selected.filter((item) => item.bucket === 'recent')
    expect(recent).toHaveLength(2)
  })

  it('近场原文按 seq 倒序：最新一轮紧贴玩家输入', () => {
    const state = makeState({
      turns: [makeTurn({ seq: 9, content: '门开了' }), makeTurn({ seq: 10, content: '好黑' })],
    })

    const plan = assemble(state, '继续', options)

    const recent = plan.selected.filter((item) => item.bucket === 'recent')
    expect(recent.map((item) => item.content)).toEqual(['好黑', '门开了'])
    const contents = plan.messages.map((message) => message.content)
    expect(contents.at(-2)).toBe('好黑')
    expect(contents.at(-3)).toBe('门开了')
  })

  it('摘要落在 summary 桶', () => {
    const state = makeState({ summaries: [makeSummary({ coversToSeq: 5 })] })

    const plan = assemble(state, '继续', options)

    expect(plan.selected.filter((item) => item.bucket === 'summary')).toHaveLength(1)
  })
})

describe('assemble 的输出契约', () => {
  it('回填 atSeq / mode / viewpointEntityId', () => {
    const plan = assemble(makeState(), '走', options)

    expect(plan.atSeq).toBe(10)
    expect(plan.mode).toBe('ensemble')
    expect(plan.viewpointEntityId).toBeNull()
  })

  it('usage 覆盖全部五个桶', () => {
    const plan = assemble(makeState(), '走', options)

    expect(Object.keys(plan.usage).sort()).toEqual(
      ['hardRules', 'lore', 'memory', 'recent', 'summary'].sort(),
    )
  })

  it('messages 最后一条是玩家输入', () => {
    const plan = assemble(makeState(), '我推开那扇门', options)

    expect(plan.messages.at(-1)).toEqual({ role: 'user', content: '我推开那扇门' })
  })

  it('预算耗尽时被砍条目进 dropped，绝不静默丢弃', () => {
    const long = 'x'.repeat(200)
    const facts = Array.from({ length: 60 }, () =>
      makeFact({ keys: ['手臂'], content: long, order: 500 }),
    )
    const state = makeState({ facts })

    const plan = assemble(state, '她的手臂', {
      ...options,
      budget: { total: 300, shares: DEFAULT_BUDGET.shares },
    })

    expect(plan.dropped.length).toBeGreaterThan(0)
  })

  it('ensemble 模式下带 believedBy 的事实入选并带上归属名', () => {
    const guard = makeEntity({ name: '守卫' })
    const fact = makeFact({ believedBy: guard.id, content: '玩家是铁匠', always: true })
    const state = makeState({ entities: [guard], facts: [fact] })

    const plan = assemble(state, '你好', options)

    expect(plan.selected.find((item) => item.id === fact.id)?.believedByName).toBe('守卫')
  })

  it('相同输入产出相同结果（纯函数）', () => {
    const state = makeState({ facts: [makeFact({ keys: ['手臂'] })] })

    const first = assemble(state, '她的手臂', options)
    const second = assemble(state, '她的手臂', options)

    expect(first).toEqual(second)
  })
})

describe('世界书按词召回', () => {
  it('非常驻设定只在命中时参选，记录命中词，并与同 id 事实隔离', () => {
    const lore = makeLore({ id: 1, keys: ['钟楼'], always: false })
    const state = makeState({ lore: [lore], facts: [makeFact({ id: 1, keys: ['钟摆'] })] })
    expect(assemble(state, '下雨了', options).selected).toEqual([])
    expect(assemble(state, '去钟楼', options).selected).toMatchObject([
      { source: 'lore', id: 1, reason: 'keyword', matchedKeys: ['钟楼'] },
    ])
    expect(assemble(state, '看钟摆', options).selected).toMatchObject([{ source: 'fact', id: 1 }])
  })

  it('铁律即使误配 always=false 仍然强制入选', () => {
    const lore = makeLore({ hard: true, always: false, keys: ['不存在'] })
    expect(assemble(makeState({ lore: [lore] }), '走', options).selected[0]?.reason).toBe('hardRule')
  })
})

describe('聊天历史只索引入选原文', () => {
  it.each(['chat', 'prefix'] as const)('%s 支持乱序输入、稀疏 id 和跳过中间的超长消息', historyMode => {
    const turns = [
      makeTurn({ id: 103, seq: 7, role: 'narrator', content: '长篇', tokenCount: 500 }),
      makeTurn({ id: 72, seq: 8, role: 'narrator', content: '桥已封', tokenCount: 3 }),
      makeTurn({ id: 42, seq: 20, role: 'player', content: '未来', tokenCount: 1 }),
      makeTurn({ id: 9, seq: 2, role: 'player', content: '过桥', tokenCount: 2 }),
    ]
    const plan = assemble(makeState({ turns }), '绕路', {
      ...options, historyMode, budget: { ...DEFAULT_BUDGET, total: 9 },
    })
    expect(plan.messages).toEqual([
      { role: 'user', content: '过桥' },
      { role: 'assistant', content: '桥已封' },
      { role: 'user', content: '绕路' },
    ])
    expect(plan.messages).toEqual(renderChatMessages(plan.selected, '绕路', turns, historyMode === 'prefix'))
    expect(plan.dropped.map(item => item.id)).toEqual([103])
  })
})
