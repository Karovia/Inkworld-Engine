import { afterEach, describe, expect, it, vi } from 'vitest'
import { countTokens, DEFAULT_BUDGET } from '@inkworld/core'
import { EchoProvider, ExtractionCache, InkWorld, ReplayCache, type Session } from '../src/index.js'

const sessions: Session[] = []
const gates: Array<() => void> = []
function gate() {
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  gates.push(release)
  return { ready, release }
}

async function branch(provider: EchoProvider, total = 1, summariesPerLevel = 4) {
  const session = await InkWorld.open({
    path: ':memory:', provider, maxRegenerations: 0, maxAttempts: 1, timeoutMs: 3000,
    budget: { ...DEFAULT_BUDGET, total }, summariesPerLevel,
  })
  sessions.push(session)
  return session
}

function delayed() {
  const provider = new EchoProvider()
  const original = provider.summarizeAndExtract.bind(provider)
  const pause = gate()
  const started = gate()
  const extract = vi.spyOn(provider, 'summarizeAndExtract').mockImplementationOnce(async request => {
    started.release()
    await pause.ready
    return original(request)
  })
  return { provider, pause, started, extract }
}

afterEach(async () => {
  for (const release of gates.splice(0)) release()
  await Promise.all(sessions.splice(0).map(session => session.closeWhenIdle()))
  vi.restoreAllMocks()
})

describe('显式复用已经写入的历史抽取', () => {
  it('两个新选择各自生成，仅共享相同旧文的抽取，每份存档有自己的落库与来源记录', async () => {
    const base = '港口的守卫举起了蓝色的灯。'.repeat(4)
    const reply = '天亮了。'
    const provider = new EchoProvider({ replies: [reply, reply, '登船。', '离港。'] })
    const extract = vi.spyOn(provider, 'summarizeAndExtract')
    const complete = vi.spyOn(provider, 'complete')
    const extractionCache = new ExtractionCache(provider)
    const total = 2 * (countTokens(base) + countTokens(reply))
    const a = await branch(provider, total)
    const b = await branch(provider, total)
    for (const s of [a, b]) expect((await s.turn(base, { extractionCache })).extractionSource).toBeNull()
    const left = await a.turn('上船', { extractionCache })
    const right = await b.turn('回家', { extractionCache })
    expect([left.reply, right.reply]).toEqual(['登船。', '离港。'])
    expect([left.extractionSource, right.extractionSource]).toEqual(['provider', 'cache'])
    expect(left.replySource).toBe('provider')
    expect(right.usage.modelCalls).toBe(1)
    expect(complete).toHaveBeenCalledTimes(4)
    expect(extract).toHaveBeenCalledOnce()
    expect(extract.mock.calls[0]![0].turns.map(t => t.content)).toEqual([base])
    expect(extractionCache.stats()).toMatchObject({ hits: 1, misses: 1, size: 1 })
    for (const s of [a, b]) {
      expect(s.facts.query({}).total).toBe(1)
      expect(s.log.query({ type: 'warning' }).total).toBe(0)
      expect(s.database.prepare('SELECT count(*) AS n FROM summaries').get()?.n).toBe(1)
    }
    expect(b.log.query({ type: 'extraction_completed' }).items[0]?.payload).toMatchObject({ source: 'cache' })
    expect(JSON.stringify(extractionCache)).toBe('{}')
  })

  it('同时等待相同摘要，不阻塞第二份原文的 committed，新的对话保持独立', async () => {
    const { provider, pause, started, extract } = delayed()
    const extractionCache = new ExtractionCache(provider, { coalesce: true })
    const copies = await Promise.all(Array.from({ length: 6 }, () => branch(provider)))
    const handles = copies.map(s => s.startTurn('雨停了', { extractionCache }))
    await started.ready
    const commits = await Promise.all(handles.map(h => h.committed))
    expect(commits.every(c => c.replySource === 'provider')).toBe(true)
    expect(extractionCache.stats()).toMatchObject({ pending: 1, waits: 5, size: 0 })
    pause.release()
    const results = await Promise.all(handles.map(h => h.finished))
    expect(extract).toHaveBeenCalledOnce()
    expect(results.filter(r => r.extractionSource === 'cache')).toHaveLength(5)
    expect(results.every(r => r.usage.modelCalls === 1)).toBe(true)
    expect(extractionCache.stats()).toMatchObject({ hits: 5, pending: 0, size: 1 })
  })

  it('同一回合的两类缓存可以独立使用和清空', async () => {
    const provider = new EchoProvider()
    const replayCache = new ReplayCache(provider)
    const extractionCache = new ExtractionCache(provider)
    const run = async () => (await branch(provider)).turn('路标', { replayCache, extractionCache })
    expect(await run()).toMatchObject({ replySource: 'provider', extractionSource: 'provider' })
    expect(await run()).toMatchObject({ replySource: 'replay', extractionSource: 'cache' })
    replayCache.clear()
    expect(await run()).toMatchObject({ replySource: 'provider', extractionSource: 'cache' })
    extractionCache.clear()
    expect(await run()).toMatchObject({ replySource: 'replay', extractionSource: 'provider' })
    expect(extractionCache.stats().bytes).toBeGreaterThan(0)
  })

  it('检查原文、已知实体、视角和 provider 实例，不能因数据库 id 相同而误用', async () => {
    const provider = new EchoProvider()
    const extractionCache = new ExtractionCache(provider)
    await (await branch(provider)).turn('蓝灯', { extractionCache })
    await (await branch(provider)).turn('黄灯', { extractionCache })
    for (const actor of [true, false]) {
      const s = await branch(provider)
      const id = s.entities.add({ name: '守卫', kind: 'person' })
      await s.turn('黄灯', { extractionCache, ...(actor ? { viewpointEntityId: id } : {}) })
    }
    expect(extractionCache.stats()).toMatchObject({ hits: 0, misses: 4, size: 4 })
    const other = await branch(new EchoProvider())
    await expect(other.turn('黄灯', { extractionCache })).rejects.toMatchObject({
      code: 'EXTRACTION_CACHE_PROVIDER_MISMATCH',
    })
    expect(other.turns.range().total).toBe(0)
  })

  it('分层合章必须比较源摘要的内容，即使两份存档的摘要 id 相同', async () => {
    const provider = new EchoProvider()
    const extractionCache = new ExtractionCache(provider)
    const run = async (first: string) => {
      const s = await branch(provider, 1, 1)
      await s.turn(first)
      return (await s.turn('继续', { extractionCache })).extractionSource
    }
    expect(await run('灯光是蓝色')).toBe('provider')
    expect(await run('灯光是红色')).toBe('provider')
    expect(await run('灯光是蓝色')).toBe('cache')
  })
})

describe('抽取缓存的事务边界与失败处理', () => {
  it.each(['reject', 'invalid', 'rollback', 'abort'] as const)(
    '%s 未完成的首个写入不能被其他分支采用，已提交的正文不受影响', async mode => {
      const { provider, pause, started, extract } = delayed()
      const original = EchoProvider.prototype.summarizeAndExtract.bind(provider)
      extract.mockReset().mockImplementationOnce(async request => {
        started.release()
        await pause.ready
        if (mode === 'reject') throw new Error('first branch failed')
        const result = await original(request)
        if (mode === 'invalid') result.summary!.coversToSeq++
        return result
      }).mockImplementation(original)
      const extractionCache = new ExtractionCache(provider, { coalesce: true })
      const a = await branch(provider)
      const b = await branch(provider)
      if (mode === 'rollback') {
        a.database.exec("CREATE TRIGGER fail BEFORE INSERT ON summaries BEGIN SELECT RAISE(ROLLBACK, 'failed'); END")
      }
      const cancel = new AbortController()
      const first = a.turn('旧城', { extractionCache, signal: cancel.signal })
      await started.ready
      const next = b.startTurn('旧城', { extractionCache })
      await next.committed
      expect(extractionCache.stats().waits).toBe(1)
      if (mode === 'abort') cancel.abort()
      pause.release()
      expect((await first).extractionSource).toBeNull()
      expect((await next.finished).extractionSource).toBeNull()
      expect(extract).toHaveBeenCalledOnce()
      for (const s of [a, b]) {
        expect(s.turns.range().total).toBe(2)
        expect(s.facts.query({}).total).toBe(0)
        expect(s.log.query({ type: 'warning' }).total).toBe(1)
        expect(s.log.query({ type: 'memory_written' }).total).toBe(0)
      }
      expect(extractionCache.stats()).toMatchObject({ size: 0, pending: 0, hits: 0 })
      expect((await (await branch(provider)).turn('旧城', { extractionCache })).extractionSource).toBe('provider')
      expect(extract).toHaveBeenCalledTimes(2)
    },
  )

  it('隔离的事实、丢弃的关系和与数据库 id 相关的取代项都不跨分支发布', async () => {
    for (const mode of ['fact', 'relation', 'supersede']) {
      const provider = new EchoProvider({
        useBogusQuote: mode === 'fact', supersedesFactId: mode === 'supersede' ? 234 : null,
      })
      const original = provider.summarizeAndExtract.bind(provider)
      const extract = vi.spyOn(provider, 'summarizeAndExtract').mockImplementation(async request => {
        const result = await original(request)
        if (mode === 'relation') result.relations.push({
          fromEntityName: '店主', toEntityName: '旅人', content: '旧相识', keys: [], believedByName: null,
          kind: '朋友', sourceTurn: 1, sourceQuote: '未在原文里出现', supersedesRelationId: null,
        })
        return result
      })
      const extractionCache = new ExtractionCache(provider)
      for (let i = 0; i < 2; i++) {
        const s = await branch(provider)
        await s.turn('雨天', { extractionCache })
      }
      expect(extract).toHaveBeenCalledTimes(2)
      expect(extractionCache.stats()).toMatchObject({ size: 0, rejected: 2, hits: 0 })
    }
  })

  it('对副本执行宿主校验，拒绝或抛错不改写数据库，读取时重新校验', async () => {
    const provider = new EchoProvider()
    let allow = true
    const extractionCache = new ExtractionCache(provider, { accept(result, request) {
      result.summary!.content = '篡改'
      request.turns[0]!.content = '篡改'
      if (!allow) throw new Error('重新审核')
      return true
    } })
    for (const expected of ['provider', 'cache', 'provider']) {
      const s = await branch(provider)
      const result = await s.turn('原文', { extractionCache })
      expect(result.extractionSource).toBe(expected)
      expect(s.database.prepare('SELECT content FROM summaries').get()?.content).toBe('【摘要】原文')
      expect(s.facts.query({}).total).toBe(1)
      if (expected === 'cache') allow = false
    }
    expect(extractionCache.stats()).toMatchObject({ size: 0, hits: 1, rejected: 2 })
  })

  it('等待者独立处理取消与超时，容量满时不额外发起摘要请求', async () => {
    const { provider, pause, started, extract } = delayed()
    const extractionCache = new ExtractionCache(provider, { coalesce: true, capacity: 1 })
    const [a, b, c, d, e] = await Promise.all([
      branch(provider), branch(provider), branch(provider), branch(provider), branch(provider),
    ])
    const first = a.turn('问', { extractionCache })
    await started.ready
    const controller = new AbortController()
    const aborted = b.startTurn('问', { extractionCache, signal: controller.signal })
    const timed = c.turn('问', { extractionCache, timeoutMs: 25 })
    const full = d.turn('另问', { extractionCache })
    const last = e.turn('问', { extractionCache })
    await aborted.committed
    controller.abort()
    const skipped = await Promise.all([aborted.finished, timed, full])
    expect(skipped.every(r => r.extractionSource === null && r.reply)).toBe(true)
    for (const s of [b, c, d]) expect(s.log.query({ type: 'warning' }).total).toBe(1)
    expect(extractionCache.stats()).toMatchObject({ pending: 1, waits: 3 })
    pause.release()
    expect((await first).extractionSource).toBe('provider')
    expect((await last).extractionSource).toBe('cache')
    expect(extract).toHaveBeenCalledOnce()
  })

  it('清空可立即释放等待者，晚到的抽取不能回填', async () => {
    const { provider, pause, started } = delayed()
    const extractionCache = new ExtractionCache(provider, { coalesce: true })
    const a = await branch(provider)
    const b = await branch(provider)
    const first = a.turn('相同', { extractionCache })
    await started.ready
    const pending = b.startTurn('相同', { extractionCache })
    await pending.committed
    extractionCache.clear()
    expect((await pending.finished).extractionSource).toBeNull()
    pause.release()
    expect((await first).extractionSource).toBe('provider')
    expect(extractionCache.stats()).toMatchObject({ size: 0, pending: 0 })
  })

  it('开始生成正文后若已清空，不再读写后来创建的条目', async () => {
    const provider = new EchoProvider()
    const pause = gate()
    const entered = gate()
    const original = provider.complete.bind(provider)
    vi.spyOn(provider, 'complete').mockImplementationOnce(async request => {
      entered.release()
      await pause.ready
      return original(request)
    })
    const extractionCache = new ExtractionCache(provider)
    const a = await branch(provider)
    const first = a.turn('旧的', { extractionCache })
    await entered.ready
    extractionCache.clear()
    await (await branch(provider)).turn('旧的', { extractionCache })
    pause.release()
    expect((await first).extractionSource).toBe('provider')
    expect(extractionCache.stats()).toMatchObject({ hits: 0, misses: 1, size: 1 })
  })

  it('分支在等待过程中变更时回滚该分支的抽取，其他副本仍可写入', async () => {
    const { provider, pause, started, extract } = delayed()
    const extractionCache = new ExtractionCache(provider, { coalesce: true })
    const a = await branch(provider)
    const b = await branch(provider)
    const first = a.turn('相同', { extractionCache })
    await started.ready
    const pending = b.startTurn('相同', { extractionCache })
    await pending.committed
    b.database.exec("UPDATE sessions SET title = '编辑后的标题'")
    pause.release()
    expect((await first).extractionSource).toBe('provider')
    expect((await pending.finished).extractionSource).toBeNull()
    expect(b.facts.query({}).total).toBe(0)
    expect(b.log.query({ type: 'warning' }).total).toBe(1)
    const fresh = await branch(provider)
    expect((await fresh.turn('相同', { extractionCache })).extractionSource).toBe('cache')
    expect(fresh.facts.query({}).total).toBe(1)
    expect(extract).toHaveBeenCalledOnce()
  })

  it('容量、过期时间、大小和开关都需要有效配置，超限结果不写缓存', async () => {
    const provider = new EchoProvider()
    for (const options of [{ capacity: 0 }, { ttlMs: -1 }, { maxBytes: NaN }, { coalesce: 'yes' as never }]) {
      expect(() => new ExtractionCache(provider, options)).toThrow(/ExtractionCache/)
    }
    const extractionCache = new ExtractionCache(provider, { maxBytes: 1 })
    for (let i = 0; i < 2; i++) {
      const s = await branch(provider)
      expect((await s.turn('测试', { extractionCache })).extractionSource).toBe('provider')
    }
    expect(extractionCache.stats()).toMatchObject({ misses: 2, hits: 0, size: 0 })
  })
})
