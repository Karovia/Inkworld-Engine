import { createServer } from 'node:http'
import { once } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_BUDGET, type Message } from '@inkworld/core'
import { ChatCompletionsProvider, InkWorld } from '../src/index.js'

const endpoint = 'https://example.invalid/v1/chat/completions'
const config = { endpoint, model: 'narrator', apiKey: 'dummy-not-a-real-token' }
const tiny = { total: 1, shares: DEFAULT_BUDGET.shares }

function response(content: string): Response {
  return Response.json({
    model: 'model-id', choices: [{ message: { content } }],
    usage: { prompt_tokens: 25, completion_tokens: 5 },
  })
}

describe('ChatCompletionsProvider', () => {
  it('实测本机 HTTP 请求、凭据与角色顺序，preview、日志和实际请求一致', async () => {
    const requests: { path?: string; auth?: string; messages: Message[] }[] = []
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      requests.push({ ...body, path: req.url, auth: req.headers.authorization })
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: '门开了' } }] }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('需要本地 TCP 端口')
    const provider = new ChatCompletionsProvider({
      ...config, endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`,
    })
    const session = await InkWorld.open({ provider, path: ':memory:', logLevel: 'full' })
    try {
      session.lore.add({ content: '雨季港城' })
      await session.turn('我敲门')
      await session.turn('问好')
      const preview = session.preview('告别')
      const result = await session.turn('告别')
      expect(requests[2]).toMatchObject({
        path: '/v1/chat/completions', auth: 'Bearer dummy-not-a-real-token', model: 'narrator',
        messages: [
          { role: 'system', content: '雨季港城' },
          { role: 'user', content: '我敲门' }, { role: 'assistant', content: '门开了' },
          { role: 'user', content: '问好' }, { role: 'assistant', content: '门开了' },
          { role: 'user', content: '告别' },
        ],
      })
      expect(result.plan).toEqual(preview)
      expect(requests[2]?.messages).toEqual(preview.messages)
      expect(session.inspect(5).find(e => e.type === 'model_called')?.payload)
        .toMatchObject({ prompt: preview.messages })
      expect(JSON.stringify([provider, session.log.query(), session.export()])).not.toContain(config.apiKey)
      expect(result.usage.completionTokens).toBeGreaterThan(0)
    } finally {
      session.close()
      server.close()
      server.closeAllConnections()
    }
  })

  it('请求抽取模型时传真实原文和源摘要，固定边界，校验引用并隔离虚构事实', async () => {
    const calls: { model: string; response_format?: unknown; messages: Message[] }[] = []
    const fetch = vi.fn<typeof globalThis.fetch>(async (_, init) => {
      const body = JSON.parse(String(init?.body))
      calls.push(body)
      if (body.model === 'narrator') return response('雨水扑面')
      const facts = calls.length === 2 ? [{
        entityName: '守卫', keys: ['口令'], content: '口令已改', believedByName: null,
        sourceTurn: 1, sourceQuote: '新口令', supersedesFactId: 1,
      }, {
        entityName: '守卫', keys: ['未发生'], content: '没有依据', believedByName: null,
        sourceTurn: 2, sourceQuote: '不存在的引用',
      }] : []
      return response(JSON.stringify({ summary: '已在雨中交换口令', facts, relations: [] }))
    })
    const provider = new ChatCompletionsProvider({ ...config, fetch, extractionModel: 'editor' })
    const session = await InkWorld.open({ path: ':memory:', budget: tiny, provider, summariesPerLevel: 2 })
    try {
      await session.turn('新口令')
      await session.turn('明天')
      await session.turn('再会')
      expect(calls[1]).toMatchObject({ model: 'editor', response_format: { type: 'json_object' } })
      expect(calls[1]?.messages[1]?.content).toContain('新口令')
      const merge = JSON.parse(calls[5]!.messages[1]!.content)
      expect(merge.turns).toEqual([])
      expect(merge.sourceSummaries).toEqual(['已在雨中交换口令', '已在雨中交换口令'])
      expect(session.export().summaries[2]).toMatchObject({
        level: 2, coversFromSeq: 1, coversToSeq: 4, sourceSummaryIds: [1, 2],
      })
      expect(session.facts.get(1)).toMatchObject({ enabled: true, supersededBy: null })
      expect(session.facts.get(2)).toMatchObject({ enabled: false, confidence: 'low' })
    } finally { session.close() }
  })

  it('429 退避重试；401 不重试也不泄露响应正文或请求凭证', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('wait', { status: 429 }))
      .mockResolvedValueOnce(response('成功'))
      .mockResolvedValueOnce(new Response('包含敏感信息', { status: 401 }))
    const session = await InkWorld.open({
      path: ':memory:', provider: new ChatCompletionsProvider({ ...config, fetch }), retryDelayMs: 0,
    })
    try {
      const result = await session.turn('你好')
      expect(result.usage).toEqual({
      cachedPromptTokens: null, cacheHitRate: null,
        promptTokens: 25, completionTokens: 5, attempts: 2, modelCalls: 1, costUsd: null,
      })
      await expect(session.turn('拒绝')).rejects.toMatchObject({
        status: 401, retryable: false, message: '模型服务返回 HTTP 401。',
      })
      expect(fetch).toHaveBeenCalledTimes(3)
      expect(session.turns.range().total).toBe(2)
      expect(JSON.stringify(session.log.query())).not.toContain('敏感信息')
    } finally { session.close() }
  })

  it('非法抽取 JSON 只留 warning，不丢原文也不推进覆盖范围', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(response('雨水扑面'))
      .mockResolvedValueOnce(response('随意文本'))
    const session = await InkWorld.open({
      path: ':memory:', budget: tiny, provider: new ChatCompletionsProvider({ ...config, fetch }),
    })
    try {
      await session.turn('开门')
      expect(session.export().summaries).toEqual([])
      expect(session.turns.range().total).toBe(2)
      expect(session.log.query({ type: 'warning' }).total).toBe(1)
    } finally { session.close() }
  })

  it.each(['http://remote.invalid/chat', 'https://user:key@example.invalid/chat'])(
    '默认拒绝含凭证或远端明文的地址 %s', endpoint => {
      expect(() => new ChatCompletionsProvider({ model: 'test', endpoint })).toThrow('HTTPS')
    },
  )
})
