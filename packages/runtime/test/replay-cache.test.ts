import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EchoProvider, InkWorld, ReplayCache, type ModelProvider, type Session,
} from '../src/index.js'

const sessions: Session[] = []
async function branch(provider: ModelProvider) {
  const s = await InkWorld.open({ path: ':memory:', provider, maxRegenerations: 0, maxAttempts: 1 })
  sessions.push(s)
  return s
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(sessions.splice(0).map(s => s.closeWhenIdle()))
})

describe('按需重放同一剧情分支', () => {
  it('默认生成新回复。重放独立提交、保留审计且不虚报服务端计数', async () => {
    const provider = new EchoProvider({ replies: ['原稿', '校样', '新稿'] })
    const complete = vi.spyOn(provider, 'complete')
    const replayCache = new ReplayCache(provider)
    const a = await branch(provider)
    expect((await a.turn('开门')).reply).toBe('原稿')
    const b = await branch(provider)
    const fresh = await b.turn('开门', { replayCache })
    expect(fresh).toMatchObject({ reply: '校样', replySource: 'provider' })
    fresh.reply = '被调用方改过'
    const c = await branch(provider)
    const replay = await c.turn('开门', { replayCache })
    expect(replay).toMatchObject({
      seq: 2, replySource: 'replay', reply: '校样',
      usage: {
        cachedPromptTokens: null, cacheHitRate: null, promptTokens: 0, completionTokens: 0,
        attempts: 0, modelCalls: 0, costUsd: 0,
      },
    })
    expect(complete).toHaveBeenCalledTimes(2)
    expect(c.turns.range().total).toBe(2)
    expect(c.log.query({ type: 'model_called' }).total).toBe(0)
    expect(c.log.query({ type: 'reply_committed' }).items[0]?.payload).toMatchObject({ source: 'replay' })
    expect((await (await branch(provider)).turn('开门')).reply).toBe('新稿')
    expect(replayCache.stats()).toMatchObject({ hits: 1, misses: 1, size: 1 })
    expect(JSON.stringify(replayCache)).toBe('{}')
  })

  it('空间、角色、消息、模型提供方和序号各自隔离', async () => {
    const provider = new EchoProvider()
    const replayCache = new ReplayCache(provider)
    const a = await branch(provider)
    const guard = a.entities.add({ name: '守卫', kind: 'person' })
    const q = '相同文本'
    const first = await a.turn(q, { replayCache, viewpointEntityId: guard })
    const b = await branch(provider)
    const plans = b.preview(q)
    expect(plans.messages).toEqual(first.plan.messages)
    expect((await b.turn(q, { replayCache })).replySource).toBe('provider')
    expect((await b.turn(q, { replayCache })).replySource).toBe('provider')
    const c = await branch(provider)
    c.lore.add({ content: '细雨' })
    expect((await c.turn(q, { replayCache })).replySource).toBe('provider')
    const d = await branch(provider)
    expect((await d.turn(q, { replayCache: new ReplayCache(provider) })).replySource).toBe('provider')
    const e = await branch(new EchoProvider())
    await expect(e.turn(q, { replayCache })).rejects.toMatchObject({ code: 'REPLAY_PROVIDER_MISMATCH' })
    expect(e.turns.range().total).toBe(0)
    expect(replayCache.stats().hits).toBe(0)
  })

  it('即使发送的消息相同，也重新检查更新后的铁律，违规回复不填充', async () => {
    const provider = new EchoProvider({ replies: ['允许', '禁止', '改写'] })
    const replayCache = new ReplayCache(provider)
    async function tryRule(forbid: string) {
      const s = await branch(provider)
      s.lore.add({ content: '守则', hard: true, forbid: [forbid] })
      return s.turn('故事', { replayCache })
    }
    const old = await tryRule('另一个禁词')
    const refused = await tryRule('允')
    expect(old.plan.messages).toEqual(refused.plan.messages)
    expect(refused).toMatchObject({ replySource: 'provider', reply: '禁止' })
    const rejected = await tryRule('禁止')
    expect(rejected.reply).toBe('改写')
    expect(replayCache.stats()).toMatchObject({ hits: 0, rejected: 2 })
    const bad = await branch(provider)
    bad.lore.add({ content: '另一个守则', hard: true, forbid: ['雨水'] })
    expect((await bad.turn('故事', { replayCache })).violations.length).toBe(1)
    expect(replayCache.stats().size).toBe(1)
  })

  it('校验谓词在写入和读取均生效，抛错或无效结果不会污染存档', async () => {
    const provider = new EchoProvider({ replies: ['错误', '正确', '修订', '校验失败'] })
    let accept = '正确'
    const replayCache = new ReplayCache(provider, {
      accept(reply, messages) {
        expect(messages.at(-1)?.content).toBe('谁？')
        if (!accept) throw new Error('外部校验失败')
        return reply === accept
      },
    })
    const run = async () => (await branch(provider)).turn('谁？', { replayCache })
    expect((await run()).reply).toBe('错误')
    expect(replayCache.stats().size).toBe(0)
    expect((await run()).reply).toBe('正确')
    expect((await run()).replySource).toBe('replay')
    accept = '修订'
    expect((await run()).reply).toBe('修订')
    accept = ''
    expect((await run()).reply).toBe('校验失败')
    expect(replayCache.stats()).toMatchObject({ size: 0, hits: 1, rejected: 4 })
  })

  it('过期不会续期，LRU 淘汰，同时限制 UTF-8 字节和条目数量', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const provider = new EchoProvider({ replies: ['甲', '乙', '丙', '丁', '太长了'] })
    const replayCache = new ReplayCache(provider, { ttlMs: 10, capacity: 2, maxBytes: 6 })
    const run = async (input: string) => (await branch(provider)).turn(input, { replayCache })
    await run('A')
    now = 2
    await run('B')
    expect((await run('A')).replySource).toBe('replay')
    await run('C')
    expect(replayCache.stats()).toMatchObject({ size: 2, evictions: 1, bytes: 6 })
    now = 10
    expect(replayCache.stats()).toMatchObject({ size: 1, expired: 1, bytes: 3 })
    expect((await run('B')).reply).toBe('丁')
    expect((await run('D')).reply).toBe('太长了')
    expect(replayCache.stats().bytes).toBe(6)
    replayCache.clear()
    expect(replayCache.stats()).toMatchObject({ size: 0, bytes: 0 })
  })

  it('超时、取消和写入失败都不回填，清空也会拦截旧请求的迟到响应', async () => {
    const provider = new EchoProvider({ failCompleteTimes: 1 })
    const s = await branch(provider)
    const replayCache = new ReplayCache(provider)
    await expect(s.turn('甲', { replayCache })).rejects.toThrow()
    await expect(s.turn('乙', { replayCache, signal: AbortSignal.abort() }))
      .rejects.toMatchObject({ code: 'TURN_ABORTED' })
    s.database.exec("CREATE TRIGGER fail BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, 'rollback'); END")
    await expect(s.turn('丙', { replayCache })).rejects.toThrow('rollback')
    s.database.exec('DROP TRIGGER fail')
    const original = provider.complete.bind(provider)
    vi.spyOn(provider, 'complete').mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(async request => {
        replayCache.clear()
        return original(request)
      })
    await expect(s.turn('丁', { replayCache, timeoutMs: 5 })).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' })
    await s.turn('戊', { replayCache })
    expect(s.turns.range().total).toBe(2)
    expect(replayCache.stats().size).toBe(0)
  })

  it('拒绝无限制和非正数配置', () => {
    const provider = new EchoProvider()
    for (const [name, n] of [['maxBytes', 0], ['capacity', Infinity], ['ttlMs', -1.2]] as const) {
      expect(() => new ReplayCache(provider, { [name]: n })).toThrow(name)
    }
  })
})
