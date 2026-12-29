import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChatCompletionsProvider, EchoProvider, InkWorld, type Session } from '../src/index.js'

const sessions: Session[] = []
const temp: string[] = []
afterEach(() => {
  for (const session of sessions.splice(0)) session.close()
  for (const directory of temp.splice(0)) rmSync(directory, { recursive: true })
})
async function open(previewCacheSize = 2, path = ':memory:', provider = new EchoProvider()) {
  const session = await InkWorld.open({ path, provider, previewCacheSize })
  sessions.push(session)
  return session
}

describe('会话预览缓存', () => {
  it('LRU 淘汰、隔离结果、带入正式轮次，但每次正式生成都调用 provider', async () => {
    const provider = new EchoProvider()
    const complete = vi.spyOn(provider, 'complete')
    const s = await open(2, ':memory:', provider)
    s.lore.add({ content: '海港' })
    const a = s.preview('甲')
    a.messages[0]!.content = '不应共享'
    a.selected[0]!.matchedKeys.push('不应共享')
    a.usage.lore.used = 0
    s.preview('乙')
    expect(s.preview('甲').messages[0]!.content).toBe('海港')
    s.preview('丙')
    expect(s.previewCacheStats()).toMatchObject({ capacity: 2, size: 2, hits: 1, misses: 3, evictions: 1 })
    const r = await s.turn('甲')
    expect(r.plan.selected[0]!.matchedKeys).toEqual([])
    expect(r.plan.usage.lore.used).toBeGreaterThan(0)
    expect(s.previewCacheStats()).toMatchObject({ size: 0, hits: 2, reusedForTurns: 1 })
    await s.turn('甲')
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it('独立区分视角与历史，只复用同一个版本', async () => {
    const s = await open(8)
    const guard = s.entities.add({ name: '守卫', kind: 'person' })
    const traveler = s.entities.add({ name: '旅人', kind: 'person' })
    s.facts.add({ entityId: traveler, believedBy: guard, content: '铁匠', always: true })
    await s.turn('入城')
    const opts = { viewpointEntityId: guard }
    const plans = s.previewMany(['问', '走'], opts)
    plans[0]!.selected.length = 0
    expect(s.preview('问', opts).selected.some(item => item.content === '铁匠')).toBe(true)
    expect(s.preview('问', { viewpointEntityId: traveler }).selected.some(item => item.content === '铁匠')).toBe(false)
    expect(s.preview('问', { ...opts, atSeq: 1 }).selected.some(item => item.source === 'turn')).toBe(false)
    expect(s.previewCacheStats().hits).toBe(1)
    s.clearPreviewCache()
    expect(s.previewCacheStats().size).toBe(0)
  })

  it('同轮直接 SQL、回滚、另一连接写入都使之前的计划失效', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inkworld-cache-'))
    temp.push(dir)
    const path = join(dir, 'save.db')
    const s = await open(4, path)
    const other = await open(4, path)
    const entityId = s.entities.add({ name: '守卫', kind: 'person' })
    const id = s.facts.add({ entityId, content: '一', always: true })
    const current = () => s.preview('问').selected[0]!.content
    expect(current()).toBe('一')
    s.database.exec("BEGIN; UPDATE facts SET content = '临时'")
    expect(current()).toBe('临时')
    s.database.exec('ROLLBACK')
    expect(current()).toBe('一')
    s.database.exec("UPDATE facts SET content = '二'")
    expect(current()).toBe('二')
    other.facts.update(id, { content: '三' })
    expect((await s.turn('问')).plan.selected[0]!.content).toBe('三')
    expect(s.previewCacheStats().hits).toBe(0)
  })

  it('禁用缓存、异常配置和大输入', async () => {
    const s = await open(0)
    s.preview('甲')
    s.preview('甲')
    expect(s.previewCacheStats()).toMatchObject({ capacity: 0, size: 0, hits: 0 })
    await expect(open(-1)).rejects.toThrow('previewCacheSize')
    const t = await open()
    t.preview('x'.repeat(4097))
    expect(t.previewCacheStats().size).toBe(0)
  })
})

const config = { endpoint: 'https://example.invalid/v1/chat/completions', model: 'offline' }
function answer(content: string, usage: object) {
  return Response.json({ choices: [{ message: { content } }], usage })
}

describe('服务端 token 命中', () => {
  it('自动稳定常驻前缀，保留聊天角色、引用和最新输入，按 token 加权统计重生成', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(answer('禁止', {
        prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 40 },
      }))
      .mockResolvedValueOnce(answer('可以', {
        prompt_tokens: 300, completion_tokens: 5, prompt_cache_hit_tokens: 300,
      }))
    const provider = new ChatCompletionsProvider({
      ...config, fetch, maxTokens: 32, temperature: 0, promptCacheKey: 'demo-v1',
    })
    const s = await InkWorld.open({ path: ':memory:', provider })
    sessions.push(s)
    s.lore.add({ content: '常驻世界书', order: 90 })
    s.lore.add({ content: '仅本轮', keys: ['雨'], order: 2 })
    s.lore.add({ content: '铁律', hard: true, forbid: ['禁止'] })
    const result = await s.turn('雨')
    expect(result.plan.messages.map(m => m.content)).toEqual(['铁律\n常驻世界书', '仅本轮', '雨'])
    expect(result.usage).toMatchObject({ modelCalls: 2, promptTokens: 400, cachedPromptTokens: 340, cacheHitRate: 0.85 })
    expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toMatchObject({
      max_tokens: 32, temperature: 0, prompt_cache_key: 'demo-v1',
    })
    expect(s.inspect(1).filter(e => e.type === 'model_called').map(e => e.payload))
      .toMatchObject([{ cachedPromptTokens: 40 }, { cachedPromptTokens: 300 }])
    expect(s.preview('晴').messages.slice(-3).map(m => m.role)).toEqual(['user', 'assistant', 'user'])
  })

  it.each([0, undefined, -1, 1.1, 230])('不将缺失或非法计数视为 0，实报 %s', async cached => {
    const provider = new ChatCompletionsProvider({
      ...config,
      fetch: async () => answer('可以', {
        prompt_tokens: 125, completion_tokens: 2, prompt_tokens_details: { cached_tokens: cached },
      }),
    })
    const s = await InkWorld.open({ path: ':memory:', provider })
    sessions.push(s)
    const { usage } = await s.turn('问')
    expect(usage.cachedPromptTokens).toBe(cached === 0 ? 0 : null)
    expect(usage.cacheHitRate).toBe(cached === 0 ? 0 : null)
  })

  it('校验显式的服务配置', () => {
    expect(() => new ChatCompletionsProvider({ ...config, maxTokens: 0 })).toThrow('maxTokens')
    expect(() => new ChatCompletionsProvider({ ...config, temperature: -1 })).toThrow('temperature')
    expect(() => new ChatCompletionsProvider({ ...config, promptCacheKey: '  ' })).toThrow('promptCacheKey')
  })
})
