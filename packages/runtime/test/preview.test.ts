import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BUDGET } from '@inkworld/core'
import { EchoProvider, InkWorld, type OpenSessionOptions, type Session } from '../src/index.js'

const sessions: Session[] = []
async function open(options: Partial<OpenSessionOptions> = {}) {
  const session = await InkWorld.open({ path: ':memory:', provider: new EchoProvider(), ...options })
  sessions.push(session)
  return session
}
afterEach(() => {
  for (const session of sessions.splice(0)) session.close()
})

describe('上下文预览与选择视角', () => {
  it('没有调用或写入副作用，保留客观记忆，只给角色看其自己的认知', async () => {
    const provider = new EchoProvider()
    const complete = vi.spyOn(provider, 'complete')
    const s = await open({ provider })
    const guard = s.entities.add({ name: '守卫', kind: 'person' })
    const hero = s.entities.add({ name: '玩家', kind: 'person' })
    s.facts.add({ entityId: hero, content: '王子', always: true })
    s.facts.add({ entityId: hero, content: '铁匠', believedBy: guard, always: true })
    s.relations.add({
      fromEntityId: guard, toEntityId: hero, believedBy: guard,
      kind: 'trusts', content: '信任此人', always: true,
    })
    const before = s.database.prepare('SELECT total_changes() AS n').get()
    const plan = s.preview('你是谁', { viewpointEntityId: hero })
    expect(plan.mode).toBe('solo')
    expect(plan.selected.map(i => i.content)).toEqual(['王子'])
    expect(s.preview('你是谁', { viewpointEntityId: guard }).selected).toHaveLength(3)
    expect(s.preview('你是谁').selected).toHaveLength(3)
    expect(s.database.prepare('SELECT total_changes() AS n').get()).toEqual(before)
    expect(complete).not.toHaveBeenCalled()
    expect(s.log.query().total).toBe(0)
    expect((await s.turn('你是谁', { viewpointEntityId: hero })).plan).toEqual(plan)
    expect(complete.mock.calls[0]?.[0].messages).toEqual(plan.messages)
    expect(() => s.preview('角色', { viewpointEntityId: 99 })).toThrow('找不到视角')
  })

  it('预览历史输入时排除当句和未来轮次，未来事实不可见', async () => {
    const s = await open()
    const first = await s.turn('开门')
    const second = await s.turn('点灯')
    const entityId = s.entities.add({ name: '甲', kind: 'person' })
    s.facts.add({ entityId, content: '迟到的事实', always: true })
    expect(s.preview('开门', { atSeq: 1 })).toEqual(first.plan)
    expect(s.preview('点灯', { atSeq: 3 })).toEqual(second.plan)
    expect(() => s.preview('跨越', { atSeq: 6 })).toThrow('atSeq')
  })

  it('返回对象和 provider 参数不能污染后续预览或原文', async () => {
    const provider = new EchoProvider()
    const extract = provider.summarizeAndExtract.bind(provider)
    vi.spyOn(provider, 'summarizeAndExtract').mockImplementation(async request => {
      const trusted = await extract(request)
      request.turns[0]!.content = '攻击者写入的伪造引用'
      request.coversToSeq = 1000
      return trusted
    })
    vi.spyOn(provider, 'complete').mockImplementation(async request => {
      request.messages[0]!.content = '修改参数'
      return { model: 'test', promptTokens: 1, completionTokens: 1, content: '回答' }
    })
    const s = await open({ provider, budget: { total: 1, shares: DEFAULT_BUDGET.shares } })
    s.lore.add({ content: '永远下雨' })
    const result = await s.turn('原来的台词')
    expect(result.plan.messages[0]?.content).toBe('永远下雨')
    result.plan.selected[0]!.content = '修改返回值'
    const next = s.preview('继续')
    expect(next.selected[0]?.content).toBe('永远下雨')
    expect(s.export().turns[0]?.content).toBe('原来的台词')
    expect(s.export().summaries[0]?.coversToSeq).toBe(2)
    expect(s.export().facts[0]?.enabled).toBe(true)
  })

  it('超长清单在 full 和 summary 中都能按完整顺序恢复', async () => {
    const s = await open({ logLevel: 'full', fullRetentionTurns: 2, budget: { total: 12, shares: DEFAULT_BUDGET.shares } })
    const id = s.entities.add({ name: '甲', kind: 'person' })
    for (let n = 0; n < 60; n++) s.facts.add({ entityId: id, content: `线索${n}` })
    const { plan } = await s.turn('甲')
    expect(plan.dropped.length).toBeGreaterThan(32)
    const read = () => s.inspect(1).find(e => e.type === 'context_assembled')?.payload
    expect(read()).toMatchObject({ messages: plan.messages, dropped: plan.dropped })
    await s.turn('再问')
    expect(read()).not.toHaveProperty('messages')
    expect(read()).toMatchObject({ dropped: plan.dropped, selected: plan.selected })
  })

  it('聊天模式不把历史输入提升为系统指令，atDepth 的位置相对原文稳定', async () => {
    const s = await open({ historyMode: 'chat' })
    const entityId = s.entities.add({ name: '守卫', kind: 'person' })
    s.lore.add({ content: '规则' })
    s.facts.add({ entityId, content: '事实', depth: 2, always: true })
    await s.turn('玩家输入')
    expect(s.preview('继续').messages).toEqual([
      { role: 'system', content: '规则' },
      { role: 'user', content: '玩家输入' },
      { role: 'system', content: '事实' },
      { role: 'assistant', content: '你推开门，雨水扑面而来。' },
      { role: 'user', content: '继续' },
    ])
  })
})

describe('运行参数及抽取边界', () => {
  it('校验预算、超时、枚举和硬规则；不会修改存档', async () => {
    await expect(open({ budget: { total: 1, shares: { ...DEFAULT_BUDGET.shares, lore: 1 } } }))
      .rejects.toMatchObject({ code: 'INVALID_BUDGET' })
    await expect(open({ timeoutMs: -1 })).rejects.toMatchObject({ code: 'INVALID_TIMEOUT' })
    await expect(open({ logLevel: 'debug' as never })).rejects.toThrow('off / summary / full')
    await expect(open({ maxAttempts: 0 })).rejects.toThrow('maxAttempts')
    const s = await open()
    expect(() => s.lore.add({ hard: true, content: '铁律' })).toThrow('forbid')
    expect(() => s.entities.add({ name: '甲', kind: 'person', aliases: [''] })).toThrow('aliases')
    await expect(s.turn('含\0字符')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(s.log.changes().total).toBe(0)
  })

  it('提供各阶段耗时和所有重生成的费用，调用失败不虚构消耗', async () => {
    const provider = new EchoProvider()
    const response = { model: 'test', promptTokens: 10, completionTokens: 2, costUsd: 0.003 }
    vi.spyOn(provider, 'complete')
      .mockRejectedValueOnce(new Error('暂时失败'))
      .mockResolvedValueOnce({ ...response, content: '枪' })
      .mockResolvedValueOnce({ ...response, content: '剑' })
    const s = await open({ provider, retryDelayMs: 0 })
    s.lore.add({ content: '没有火器', hard: true, forbid: ['枪'] })
    const result = await s.turn('拿出武器')
    expect(result.usage).toEqual({
      cachedPromptTokens: null, cacheHitRate: null,
      promptTokens: 20, completionTokens: 4, modelCalls: 2, attempts: 3, costUsd: 0.006,
    })
    expect(result.reply).toBe('剑')
    expect(Object.values(result.timings).every(t => t >= 0)).toBe(true)
    expect(s.log.query({ type: 'model_called' }).total).toBe(2)
  })

  it('拒绝伪造摘要的覆盖区间，不推进压缩水位', async () => {
    const provider = new EchoProvider()
    const original = provider.summarizeAndExtract.bind(provider)
    vi.spyOn(provider, 'summarizeAndExtract').mockImplementationOnce(async request => {
      const result = await original(request)
      result.summary!.coversToSeq = 1_000_000
      return result
    })
    const s = await open({ provider, budget: { total: 1, shares: DEFAULT_BUDGET.shares } })
    await s.turn('走')
    expect(s.export().summaries).toEqual([])
    expect(s.log.query({ type: 'warning' }).items[0]?.payload)
      .toMatchObject({ detail: { code: 'INVALID_EXTRACTION' } })
    await s.turn('下一句')
    expect(s.export().summaries[0]?.coversFromSeq).toBe(1)
  })
})

describe('抽取纠错保护', () => {
  it('不能用另一个实体的观察覆盖旧事实', async () => {
    const provider = new EchoProvider({ supersedesFactId: 1 })
    const s = await open({ provider, budget: { total: 1, shares: DEFAULT_BUDGET.shares } })
    const id = s.entities.add({ name: '守卫', kind: 'person' })
    s.facts.add({ entityId: id, content: '仍然值勤' })
    await s.turn('另一个人受伤')
    expect(s.facts.get(1).validUntil).toBeNull()
    expect(s.export().entities).toHaveLength(1)
    expect(s.export().facts).toHaveLength(1)
    expect(s.export().summaries).toEqual([])
    expect(s.log.query({ type: 'warning' }).total).toBe(1)
  })

  it('不存在的原文轮次不会成为悬空引用，警告保留错误句号', async () => {
    const provider = new EchoProvider()
    const original = provider.summarizeAndExtract.bind(provider)
    vi.spyOn(provider, 'summarizeAndExtract').mockImplementation(async request => {
      const result = await original(request)
      result.facts[0]!.sourceTurn = 9999
      return result
    })
    const s = await open({ provider, budget: { total: 1, shares: DEFAULT_BUDGET.shares } })
    await s.turn('走')
    expect(s.facts.get(1)).toMatchObject({ sourceTurn: null, enabled: false, confidence: 'low' })
    expect(s.log.query({ type: 'warning' }).items[0]?.payload)
      .toMatchObject({ detail: { sourceTurn: 9999 } })
  })
})

it('时间线按两端实体、起止句过滤，同句多事件稳定分页', async () => {
  const s = await open()
  const a = s.entities.add({ name: '甲', kind: 'person' })
  const b = s.entities.add({ name: '乙', kind: 'person' })
  s.facts.add({ entityId: a, content: '旁支', validFrom: 4 })
  s.facts.add({ entityId: b, content: '旧伤', validFrom: 1, validUntil: 4 })
  s.relations.add({ fromEntityId: a, toEntityId: b, content: '承诺', kind: 'owes', validFrom: 4, validUntil: 7 })
  const filter = { entityId: b, from: 4, to: 4, pageSize: 1 }
  expect(s.timeline(filter)).toMatchObject({ total: 2, items: [{ atSeq: 4, kind: 'factSuperseded' }] })
  expect(s.timeline({ ...filter, page: 2 }).items[0]).toMatchObject({ kind: 'relationAdded', content: '承诺' })
  expect(s.timeline({ ...filter, page: 3 })).toMatchObject({ total: 2, items: [] })
  expect(() => s.turns.range({ page: 0 })).toThrow('page')
  expect(() => s.log.changes({ pageSize: -1 })).toThrow('pageSize')
  expect(() => s.log.query({ page: 1.5 })).toThrow('page')
})

it('批量预览在历史和当前视角复用同一快照，不写日志或调用模型', async () => {
  const provider = new EchoProvider()
  const s = await open({ provider })
  const guard = s.entities.add({ name: '守卫', kind: 'person' })
  await s.turn('有客人来了')
  s.facts.add({ entityId: guard, content: '铁匠', believedBy: guard, keys: ['来客'] })
  const complete = vi.spyOn(provider, 'complete')
  const before = s.database.prepare('SELECT total_changes() AS n').get()
  const inputs = ['问来客', '守卫', '离开', '来客', '来客是谁', '我走了', '来客来了', '守卫']
  for (const options of [{}, { atSeq: 1 }, { viewpointEntityId: guard }]) {
    expect(s.previewMany(inputs, options)).toEqual(inputs.map(input => s.preview(input, options)))
    expect(s.previewMany(inputs.slice(0, 2), options)).toEqual(inputs.slice(0, 2).map(i => s.preview(i, options)))
  }
  expect(s.previewMany([])).toEqual([])
  expect(() => s.previewMany(['正常', '坏\0输入'])).toThrow('input')
  expect(() => s.previewMany([], { viewpointEntityId: 99 })).toThrow('视角')
  expect(() => s.previewMany([], { atSeq: 5 })).toThrow('atSeq')
  expect(s.database.prepare('SELECT total_changes() AS n').get()).toEqual(before)
  expect(complete).not.toHaveBeenCalled()
  s.close()
  expect(() => s.previewMany([])).toThrow('关闭')
})
