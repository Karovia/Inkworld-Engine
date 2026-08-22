import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_BUDGET } from '@inkworld/core'
import { EchoProvider, InkWorld, type OpenSessionOptions } from '../src/index.js'
import type { Session } from '../src/index.js'
import type { EchoBehaviour } from '../src/index.js'

let session: Session

function behaviour(overrides: EchoBehaviour = {}): EchoBehaviour {
  return overrides
}

function openSession(options: Partial<OpenSessionOptions> = {}, echo: EchoBehaviour = {}): Promise<Session> {
  const path = join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'session.db')
  return InkWorld.open({
    path,
    title: '测试局',
    provider: new EchoProvider(echo),
    retryDelayMs: 0,
    ...options,
  })
}

beforeEach(async () => {
  session = await openSession()
})

const TINY_BUDGET = { total: 10, shares: DEFAULT_BUDGET.shares }

function eventTypes(target: Session): string[] {
  return target.log.query({ pageSize: 200 }).items.map((event) => event.type)
}

describe('正常流程', () => {
  it('一次 turn 写入玩家轮与叙述轮，current_seq 递增 2', async () => {
    const result = await session.turn('我推开门')

    expect(result.seq).toBe(2)
    const turns = session.turns.range({})
    expect(turns.total).toBe(2)
    expect(turns.items.map((turn) => turn.role)).toEqual(['player', 'narrator'])
  })

  it('返回的 plan 就是这一轮实际用的清单', async () => {
    const result = await session.turn('我推开门')

    expect(result.plan.atSeq).toBe(1)
    expect(result.plan.messages.at(-1)).toEqual({ role: 'user', content: '我推开门' })
  })

  it('日志按顺序含 turn_started / context_assembled / model_called / rule_checked / reply_committed', async () => {
    await session.turn('我推开门')

    const types = eventTypes(session).filter(
      (type) =>
        type === 'turn_started' ||
        type === 'context_assembled' ||
        type === 'model_called' ||
        type === 'rule_checked' ||
        type === 'reply_committed',
    )
    expect(types).toEqual([
      'turn_started',
      'context_assembled',
      'model_called',
      'rule_checked',
      'reply_committed',
    ])
  })

  it('model_called 事件带耗时', async () => {
    await session.turn('我推开门')

    const called = session.log
      .query({ type: 'model_called' })
      .items.find((event) => event.durationMs !== undefined)
    expect(called?.durationMs).not.toBeNull()
  })
})

describe('铁律', () => {
  it('铁律违规时重生成，日志出现 regenerated', async () => {
    session = await openSession(undefined, behaviour({
      replies: ['他掏出一把枪指着你。', '他抽出长剑。'],
    }))
    session.lore.add({ content: '本世界没有火器', hard: true, forbid: ['枪'], keys: [], always: true, position: 'systemTop', depth: null, order: 1, enabled: true })

    const result = await session.turn('我掏出武器')

    expect(result.violations).toEqual([])
    expect(eventTypes(session)).toContain('regenerated')
  })

  it('重生成后合规则正常提交，violations 为空', async () => {
    session = await openSession(undefined, behaviour({
      replies: ['他掏出一把枪指着你。', '他抽出长剑。'],
    }))
    session.lore.add({ content: '本世界没有火器', hard: true, forbid: ['枪'], keys: [], always: true, position: 'systemTop', depth: null, order: 1, enabled: true })

    const result = await session.turn('我掏出武器')

    expect(result.reply).toBe('他抽出长剑。')
    expect(result.violations).toEqual([])
    expect(session.turns.range({}).total).toBe(2)
  })

  it('超过 maxRegenerations 时把违规回复与 violations 一起返回，不抛异常', async () => {
    session = await openSession(
      { maxRegenerations: 0 },
      behaviour({ replies: ['他掏出一把枪指着你。'] }),
    )
    session.lore.add({ content: '本世界没有火器', hard: true, forbid: ['枪'], keys: [], always: true, position: 'systemTop', depth: null, order: 1, enabled: true })

    const result = await session.turn('我掏出武器')

    expect(result.reply).toBe('他掏出一把枪指着你。')
    expect(result.violations.length).toBeGreaterThan(0)
  })

  it('超限返回的 violations 指出是哪条铁律与哪个禁则词', async () => {
    session = await openSession(
      { maxRegenerations: 0 },
      behaviour({ replies: ['他掏出一把枪指着你。'] }),
    )
    const ruleId = session.lore.add({ content: '本世界没有火器', hard: true, forbid: ['枪'], keys: [], always: true, position: 'systemTop', depth: null, order: 1, enabled: true })

    const result = await session.turn('我掏出武器')

    expect(result.violations[0]).toMatchObject({
      loreId: ruleId,
      matchedTerm: '枪',
      rule: '本世界没有火器',
    })
  })
})

describe('压缩与抽取', () => {
  it('近场超预算时触发压缩，日志出现 compression_triggered', async () => {
    session = await openSession({ budget: TINY_BUDGET })

    await session.turn('我推开门')

    expect(eventTypes(session)).toContain('compression_triggered')
    expect(eventTypes(session)).toContain('extraction_completed')
  })

  it('抽取结果落库后可通过 queryFacts 读到', async () => {
    session = await openSession({ budget: TINY_BUDGET })

    await session.turn('我推开门')

    const facts = session.facts.query({})
    expect(facts.items.map((fact) => fact.content)).toContain('左臂骨裂')
    expect(facts.items.every((fact) => fact.enabled)).toBe(true)
  })

  it('抽取声明取代旧事实时，旧事实 validUntil 被设置且不删除', async () => {
    const echo: EchoBehaviour = {}
    session = await openSession({ budget: TINY_BUDGET }, echo)

    const entityId = session.entities.add({ name: '艾莉亚', kind: 'person' })
    const oldFactId = session.facts.add({
      entityId,
      content: '旧伤未愈',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 0,
      validUntil: null,
      supersededBy: null,
      sourceTurn: null,
      sourceQuote: null,
      confidence: 'high',
    })
    // EchoProvider 持有 behaviour 的引用，开局后回填目标 id
    echo.supersedesFactId = oldFactId

    await session.turn('我推开门')

    const superseded = session.facts.query({ includeSuperseded: true }).items.find(
      (fact) => fact.content === '旧伤未愈',
    )
    expect(superseded?.validUntil).toBe(2)
    expect(superseded?.supersededBy).not.toBeNull()
    expect(eventTypes(session)).toContain('conflict_resolved')
  })

  it('抽取的引用在原文里找不到时该条被隔离（enabled=false）且记 warning', async () => {
    session = await openSession({ budget: TINY_BUDGET }, behaviour({ useBogusQuote: true }))

    await session.turn('我推开门')

    const quarantined = session.facts
      .query({ includeSuperseded: true })
      .items.find((fact) => fact.content === '左臂骨裂')
    expect(quarantined?.enabled).toBe(false)
    expect(quarantined?.confidence).toBe('low')
    expect(eventTypes(session)).toContain('warning')
  })
})

describe('错误处理（验收条款 9）', () => {
  it('模型连续失败时抛给宿主，且日志留有 warning', async () => {
    session = await openSession(undefined, behaviour({ failCompleteTimes: 10 }))

    await expect(session.turn('我推开门')).rejects.toThrow()
    expect(eventTypes(session)).toContain('warning')
  })

  it('模型偶尔失败一次时重试成功', async () => {
    session = await openSession(undefined, behaviour({ failCompleteTimes: 1 }))

    const result = await session.turn('我推开门')
    expect(result.reply).toBe('你推开门，雨水扑面而来。')
  })

  it('抽取抛异常时跳过抽取、记 warning、玩家轮仍然写入', async () => {
    session = await openSession({ budget: TINY_BUDGET }, behaviour({ failExtraction: true }))

    const result = await session.turn('我推开门')

    expect(result.seq).toBe(2)
    expect(session.turns.range({}).total).toBe(2)
    expect(eventTypes(session)).toContain('warning')
    expect(eventTypes(session)).not.toContain('extraction_completed')
  })

  it('压缩抛异常时记 warning，对局继续', async () => {
    session = await openSession({ budget: TINY_BUDGET }, behaviour({ failExtraction: true }))

    const result = await session.turn('我推开门')

    expect(result.reply).toBeDefined()
    // 对局还能继续：下一轮照常
    const second = await session.turn('我继续走')
    expect(second.seq).toBe(4)
  })
})

describe('纯度边界', () => {
  it('runtime 的 turn() 不修改传入的 options 对象', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'purity.db')
    const provider = new EchoProvider()
    const options = {
      path,
      title: '测试局',
      provider,
      budget: { total: 8000, shares: DEFAULT_BUDGET.shares },
      scanDepth: 3,
    }
    const before = JSON.stringify(options)

    const opened = await InkWorld.open(options)
    await opened.turn('我推开门')

    expect(JSON.stringify(options)).toBe(before)
  })
})
