import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_BUDGET } from '@inkworld/core'
import { EchoProvider, InkWorld, ReplayCache, type Session } from '../src/index.js'

const sessions: Session[] = []
const gates: Array<() => void> = []
function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  gates.push(release)
  return { ready, release }
}

async function branch(provider: EchoProvider, compress = false) {
  const session = await InkWorld.open({
    path: ':memory:', provider, maxRegenerations: 0, maxAttempts: 1, timeoutMs: 3000,
    ...(compress ? { budget: { ...DEFAULT_BUDGET, total: 1 } } : {}),
  })
  sessions.push(session)
  return session
}

function delayed() {
  const provider = new EchoProvider({ replies: ['蓝色', '红色'] })
  const original = provider.complete.bind(provider)
  const pause = gate()
  const complete = vi.spyOn(provider, 'complete').mockImplementationOnce(async request => {
    await pause.ready
    return original(request)
  })
  return { provider, complete, pause }
}

afterEach(async () => {
  for (const release of gates.splice(0)) release()
  await Promise.all(sessions.splice(0).map(session => session.closeWhenIdle()))
  vi.restoreAllMocks()
})

describe('显式合并同时到达的相同剧情请求', () => {
  it('八个独立存档只生成一次，逐份校验、提交、记录，等待者不计模型用量', async () => {
    const { provider, complete, pause } = delayed()
    const accept = vi.fn((text: string) => text === '蓝色')
    const replayCache = new ReplayCache(provider, { coalesce: true, accept })
    const copies = await Promise.all(Array.from({ length: 8 }, () => branch(provider)))
    const all = Promise.all(copies.map(s => s.turn('灯是什么颜色？', { replayCache })))
    await Promise.resolve()
    expect(replayCache.stats()).toMatchObject({ pending: 1, waits: 7, hits: 0, misses: 1 })
    expect(copies.every(s => s.turns.range().total === 0)).toBe(true)
    pause.release()
    const results = await all
    expect(complete).toHaveBeenCalledOnce()
    expect(accept).toHaveBeenCalledTimes(8)
    expect(results.filter(r => r.replySource === 'provider')).toHaveLength(1)
    expect(results.every(r => r.reply === '蓝色')).toBe(true)
    expect(results.slice(1).every(r => r.usage.modelCalls === 0 && r.usage.cacheHitRate === null)).toBe(true)
    expect(copies.every(s => s.turns.range().total === 2 && s.log.query({ type: 'reply_committed' }).total === 1)).toBe(true)
    expect(copies.slice(1).every(s => s.log.query({ type: 'model_called' }).total === 0)).toBe(true)
    expect(replayCache.stats()).toMatchObject({ pending: 0, waits: 7, hits: 7, misses: 1, size: 1 })
  })

  it('默认保持独立生成，同时使用不同视角也不合并', async () => {
    for (const coalesce of [false, true]) {
      const provider = new EchoProvider({ replies: ['一', '二'] })
      const replayCache = new ReplayCache(provider, coalesce ? { coalesce } : {})
      const [a, b] = await Promise.all([branch(provider), branch(provider)])
      const actor = b.entities.add({ name: '守卫', kind: 'person' })
      const [left, right] = await Promise.all([
        a.turn('故事', { replayCache }),
        b.turn('故事', { replayCache, ...(coalesce ? { viewpointEntityId: actor } : {}) }),
      ])
      expect(left.plan.messages).toEqual(right.plan.messages)
      expect(left.reply).not.toBe(right.reply)
      expect(replayCache.stats()).toMatchObject({ waits: 0, hits: 0, misses: 2 })
    }
  })

  it('不等首个分支的摘要，首个原文提交后其他分支即可继续', async () => {
    const provider = new EchoProvider()
    const replayCache = new ReplayCache(provider, { coalesce: true })
    const pause = gate()
    const original = provider.summarizeAndExtract.bind(provider)
    const extract = vi.spyOn(provider, 'summarizeAndExtract').mockImplementationOnce(async request => {
      await pause.ready
      return original(request)
    })
    const [a, b] = await Promise.all([branch(provider, true), branch(provider, true)])
    const left = a.startTurn('过桥', { replayCache })
    const right = b.turn('过桥', { replayCache })
    await left.committed
    expect((await right).replySource).toBe('replay')
    expect(a.export().summaries).toHaveLength(0)
    expect(b.export().summaries).toHaveLength(1)
    expect(extract).toHaveBeenCalledTimes(2)
    pause.release()
    await left.finished
    expect(a.export().summaries).toHaveLength(1)
  })

  it.each(['provider', 'commit', 'accept', 'bytes', 'leader canceled'] as const)(
    '%s 失败不传播草稿或自动补发，等待者拿到明确信号', async kind => {
      const { provider, complete, pause } = delayed()
      const replayCache = new ReplayCache(provider, {
        coalesce: true, maxBytes: kind === 'bytes' ? 1 : 100, accept: () => kind !== 'accept',
      })
      if (kind === 'provider') complete.mockReset().mockRejectedValue(new Error('模型异常'))
      const [a, b] = await Promise.all([branch(provider), branch(provider)])
      if (kind === 'commit') {
        a.database.exec("CREATE TRIGGER fail BEFORE INSERT ON turns BEGIN SELECT RAISE(ABORT, '失败'); END")
      }
      const cancel = new AbortController()
      const requests = Promise.allSettled([
        a.turn('问', { replayCache, signal: cancel.signal }), b.turn('问', { replayCache }),
      ])
      await Promise.resolve()
      if (kind === 'leader canceled') cancel.abort()
      pause.release()
      const [first, second] = await requests
      expect(first.status).toBe(kind === 'bytes' || kind === 'accept' ? 'fulfilled' : 'rejected')
      expect(second).toMatchObject({ status: 'rejected', reason: { code: 'REPLAY_UNAVAILABLE' } })
      expect(complete).toHaveBeenCalledOnce()
      expect(b.turns.range().total).toBe(0)
      expect(b.log.query({ type: 'warning' }).total).toBe(1)
      expect(replayCache.stats()).toMatchObject({ size: 0, pending: 0, waits: 1, hits: 0 })
    },
  )

  it('取消和超时只影响各自的等待者，容量不足也不发送额外请求', async () => {
    const { provider, complete, pause } = delayed()
    const replayCache = new ReplayCache(provider, { coalesce: true, capacity: 1 })
    const [a, b, c, d, e] = await Promise.all([
      branch(provider), branch(provider), branch(provider), branch(provider), branch(provider),
    ])
    const cancel = new AbortController()
    const first = a.turn('问', { replayCache })
    const abort = b.turn('问', { replayCache, signal: cancel.signal })
    const timed = c.turn('问', { replayCache, timeoutMs: 15 })
    const full = d.turn('另一问', { replayCache })
    const last = e.turn('问', { replayCache })
    const failed = Promise.allSettled([abort, timed, full])
    await Promise.resolve()
    cancel.abort()
    const results = await failed
    expect(results.map(r => r.status === 'rejected' && r.reason.code)).toEqual([
      'TURN_ABORTED', 'PROVIDER_TIMEOUT', 'REPLAY_CAPACITY',
    ])
    expect(complete).toHaveBeenCalledOnce()
    expect(replayCache.stats()).toMatchObject({ pending: 1, waits: 3 })
    pause.release()
    expect((await first).reply).toBe((await last).reply)
    expect(replayCache.stats()).toMatchObject({ pending: 0, hits: 1 })
  })

  it('清空会唤醒等待者，旧请求不能填入缓存或唤醒新一组等待者', async () => {
    const { provider, complete, pause } = delayed()
    const replayCache = new ReplayCache(provider, { coalesce: true })
    const next = gate()
    complete.mockImplementationOnce(async () => {
      await next.ready
      return { content: '新回答', promptTokens: 1, completionTokens: 1, model: 'test' }
    })
    const [a, b, c, d] = await Promise.all([branch(provider), branch(provider), branch(provider), branch(provider)])
    const old = a.turn('问', { replayCache })
    const stopped = b.turn('问', { replayCache })
    await Promise.resolve()
    replayCache.clear()
    await expect(stopped).rejects.toMatchObject({ code: 'REPLAY_CLEARED' })
    const current = Promise.all([c.turn('问', { replayCache }), d.turn('问', { replayCache })])
    pause.release()
    expect((await old).reply).toBe('蓝色')
    expect(replayCache.stats()).toMatchObject({ pending: 1, size: 0, hits: 0 })
    next.release()
    expect((await current).map(r => r.reply)).toEqual(['新回答', '新回答'])
    expect(replayCache.stats()).toMatchObject({ pending: 0, size: 1, hits: 1 })
  })

  it('每个等待者重新检查自己的铁律和存档版本', async () => {
    const { provider, complete, pause } = delayed()
    const replayCache = new ReplayCache(provider, { coalesce: true })
    const [a, b, c, d] = await Promise.all([branch(provider), branch(provider), branch(provider), branch(provider)])
    for (const session of [a, b, c, d]) {
      session.lore.add({ hard: true, content: '守则', forbid: [session === c ? '蓝色' : '红色'] })
    }
    const results = Promise.allSettled([a, c, b, d].map(s => s.turn('问', { replayCache })))
    await Promise.resolve()
    b.lore.add({ content: '后续变更' })
    pause.release()
    const [first, forbidden, edited, accepted] = await results
    expect(first).toMatchObject({ status: 'fulfilled' })
    expect(accepted).toMatchObject({ status: 'fulfilled', value: { replySource: 'replay', reply: '蓝色' } })
    expect(edited).toMatchObject({ status: 'rejected', reason: { code: 'SESSION_CONFLICT' } })
    expect(forbidden).toMatchObject({ status: 'rejected', reason: { code: 'REPLAY_UNAVAILABLE' } })
    expect(complete).toHaveBeenCalledOnce()
    expect(b.turns.range().total + c.turns.range().total).toBe(0)
  })

  it('不能用字符串意外开启并发合并', () => {
    expect(() => new ReplayCache(new EchoProvider(), { coalesce: 'false' as never })).toThrow('coalesce')
  })
})
