import { describe, expect, it } from 'vitest'
import { assemble, assembleMany, DEFAULT_BUDGET, HISTORY_MODES } from '../src/index.js'
import { makeEntity, makeFact, makeLore, makeRelation, makeState, makeTurn } from './fixtures.js'

const config = {
  atSeq: 5, scanDepth: 3, mode: 'solo' as const, viewpointEntityId: 1, budget: DEFAULT_BUDGET,
}

describe('多选项预览', () => {
  it.each(HISTORY_MODES)('%s 和逐条组装完全一致，包含交叠、跨行、重复键、相同源 id 和表情', historyMode => {
    const state = makeState({
      entities: [makeEntity({ id: 1, name: '旅人', aliases: ['🧭', '小舟', '小'] })],
      lore: [makeLore({ id: 1, keys: ['海', '海风', '海风', ''], always: false })],
      facts: [
        makeFact({ id: 1, keys: ['来\n灯', '小', '🧵'], believedBy: 1 }),
        makeFact({ id: 2, always: true, believedBy: 2 }),
        makeFact({ id: 3, keys: ['灯'], validFrom: 7 }),
      ],
      relations: [makeRelation({ id: 1, keys: ['甲,乙', '乙', '灯'] })],
      turns: [makeTurn({ seq: 3, content: '雾来了' }), makeTurn({ seq: 4, content: '钟声传来' })],
    })
    const parts = ['海', '🧭', '🧵', '海风', '灯', '小舟', '灯笼', '旅人', '甲,乙', '乙', '', '小']
    const inputs = parts.flatMap(a => parts.map(b => a + b))
    for (const total of [1, 14, 8000]) {
      const opts = { ...config, historyMode, budget: { ...DEFAULT_BUDGET, total } }
      const results = assembleMany(state, inputs, opts)
      expect(results).toEqual(inputs.map(input => assemble(state, input, opts)))
    }
  })

  it('共享命中列表时仍可独立修改所有可写字段', () => {
    const state = makeState({
      entities: [makeEntity({ id: 1 })],
      facts: [makeFact({ keys: ['雨'] })],
      turns: [makeTurn({ tokenCount: 9001, seq: 1 })],
    })
    const all = assembleMany(state, Array.from({ length: 10 }, (_, i) => '雨' + i), config)
    const first = all[0]!
    const second = all[1]!
    first.selected[0]!.matchedKeys.push('污染')
    first.selected[0]!.content = '不能共享'
    first.dropped[0]!.tokenCount = 0
    first.usage.memory.used = 123
    first.messages[0]!.content = '不要共享'
    expect(second).toEqual(assemble(state, '雨1', config))
    second.messages.at(-1)!.content = '不要共享'
    expect(all[2]).toEqual(assemble(state, '雨2', config))
  })
})
