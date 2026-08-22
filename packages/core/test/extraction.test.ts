import { beforeEach, describe, expect, it } from 'vitest'
import { applyExtraction, type Extraction } from '../src/extraction.js'
import { makeEntity, makeFact, makeState, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

function extraction(overrides: Partial<Extraction> = {}): Extraction {
  return { summary: null, facts: [], relations: [], ...overrides }
}

const quotedTurn = makeTurn({
  seq: 81,
  content: '她活动了一下手臂，痛得皱起眉。',
})

describe('applyExtraction 的引用校验（PRD §9.5）', () => {
  it('引用能在指定轮次找到时正常入库', () => {
    resetIds()
    const turn = makeTurn({ seq: 81, content: '她活动了一下手臂，痛得皱起眉。' })
    const entity = makeEntity({ name: '艾莉亚' })
    const state = makeState({ turns: [turn], entities: [entity] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂骨裂',
            keys: ['手臂'],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const inserted = changes.filter((change) => change.op === 'insertFact')
    expect(inserted).toHaveLength(1)
    expect(changes.some((change) => change.op === 'quarantineFact')).toBe(false)
  })

  it('引用在原文里找不到时隔离，不作为正常事实入库', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '她其实是龙',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '她展开了翅膀',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'insertFact')).toBe(false)
    const quarantined = changes.find((change) => change.op === 'quarantineFact')
    expect(quarantined).toBeDefined()
  })

  it('被隔离的事实 enabled=false 且 confidence=low，永不被注入', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '她其实是龙',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '凭空编造的引用',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const quarantined = changes.find((change) => change.op === 'quarantineFact')
    if (quarantined?.op !== 'quarantineFact') throw new Error('应产出 quarantineFact')
    expect(quarantined.fact.enabled).toBe(false)
    expect(quarantined.fact.confidence).toBe('low')
    expect(quarantined.reason).toBe('quoteNotFound')
  })

  it('空字符串引用视为校验失败（includes 对空串恒真，必须显式拒绝）', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '随便',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'quarantineFact')).toBe(true)
  })

  it('sourceTurn 指向不存在的轮次同样视为校验失败', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '随便',
            keys: [],
            believedByName: null,
            sourceTurn: 999,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'quarantineFact')).toBe(true)
  })
})

describe('applyExtraction 的矛盾消解（PRD §5.3）', () => {
  it('取代旧事实时旧的不删除，只设 validUntil 与 supersededBy', () => {
    const entity = makeEntity({ name: '艾莉亚' })
    const old = makeFact({ entityId: entity.id, content: '左臂骨裂' })
    const state = makeState({ turns: [quotedTurn], entities: [entity], facts: [old] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂已痊愈',
            keys: ['手臂'],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: old.id,
          },
        ],
      }),
      82,
    )

    const supersede = changes.find((change) => change.op === 'supersedeFact')
    if (supersede?.op !== 'supersedeFact') throw new Error('应产出 supersedeFact')
    expect(supersede.factId).toBe(old.id)
    expect(supersede.validUntil).toBe(82)

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(supersede.supersededByTempId).toBe(insert.tempId)
    // 「旧的不删除」由类型保证：StateChange 联合里没有 deleteFact 变体（TS2367 会拦住
    // 任何此类比较）。这里钉死本批变更的完整 op 清单——将来若有人往联合里加删除路径，
    // 这条立即红，比逐个断言「不存在某种 op」更强。
    expect(changes.map((change) => change.op)).toEqual(['insertFact', 'supersedeFact'])
  })

  it('新事实的 validFrom 为当前句号，validUntil 为 null', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂已痊愈',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(insert.fact.validFrom).toBe(82)
    expect(insert.fact.validUntil).toBeNull()
  })

  it('supersedesFactId 指向不存在的事实时忽略取代，内容照常保留', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂已痊愈',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: 9999,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'supersedeFact')).toBe(false)
    expect(changes.some((change) => change.op === 'insertFact')).toBe(true)
  })
})

describe('applyExtraction 的实体解析', () => {
  it('已有实体用 existing 引用', () => {
    const entity = makeEntity({ name: '艾莉亚' })
    const state = makeState({ turns: [quotedTurn], entities: [entity] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂骨裂',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(insert.fact.entity).toEqual({ kind: 'existing', id: entity.id })
  })

  it('未知实体先建再引用，同名只建一次', () => {
    const state = makeState({ turns: [quotedTurn] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '守卫',
            content: '守在城门',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
          {
            entityName: '守卫',
            content: '佩一把长矛',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.filter((change) => change.op === 'insertEntity')).toHaveLength(1)
    const inserts = changes.filter((change) => change.op === 'insertFact')
    expect(inserts).toHaveLength(2)
  })

  it('believedByName 解析成 EntityRef，实现「守卫认为玩家是铁匠」', () => {
    const guard = makeEntity({ name: '守卫' })
    const player = makeEntity({ name: '玩家' })
    const state = makeState({ turns: [quotedTurn], entities: [guard, player] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '玩家',
            content: '身份是铁匠',
            keys: [],
            believedByName: '守卫',
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(insert.fact.believedBy).toEqual({ kind: 'existing', id: guard.id })
  })
})

describe('applyExtraction 的摘要与纯度', () => {
  it('摘要产出 insertSummary', () => {
    const state = makeState({ turns: [quotedTurn] })

    const changes = applyExtraction(
      state,
      extraction({
        summary: {
          level: 1,
          coversFromSeq: 1,
          coversToSeq: 20,
          content: '他们进了地窖。',
          sourceSummaryIds: [],
          tokenCount: 12,
        },
      }),
      82,
    )

    expect(changes.filter((change) => change.op === 'insertSummary')).toHaveLength(1)
  })

  it('关系的引用校验失败时静默丢弃，不产出 insertRelation', () => {
    const state = makeState({
      turns: [quotedTurn],
      entities: [makeEntity({ name: '艾莉亚' }), makeEntity({ name: '玩家' })],
    })

    const changes = applyExtraction(
      state,
      extraction({
        relations: [
          {
            fromEntityName: '艾莉亚',
            toEntityName: '玩家',
            kind: 'trusts',
            content: '把你当唯一可信的人',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '并不存在的引用',
            supersedesRelationId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'insertRelation')).toBe(false)
  })

  it('实体创建变更排在引用它的事实之前（存储层按序应用）', () => {
    const state = makeState({ turns: [quotedTurn] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '守卫',
            content: '守在城门',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.map((change) => change.op)).toEqual(['insertEntity', 'insertFact'])
  })

  it('相同输入产出完全相同的变更列表（tempId 必须确定性生成）', () => {
    const state = makeState({ turns: [quotedTurn] })
    const input = extraction({
      facts: [
        {
          entityName: '守卫',
          content: '守在城门',
          keys: [],
          believedByName: null,
          sourceTurn: 81,
          sourceQuote: '痛得皱起眉',
          supersedesFactId: null,
        },
      ],
    })

    expect(applyExtraction(state, input, 82)).toEqual(applyExtraction(state, input, 82))
  })
})
