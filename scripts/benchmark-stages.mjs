// Exercise the two-phase reply API with a fictional exchange. No local model, key or existing save.
import { strict as assert } from 'node:assert'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { DEFAULT_BUDGET } from '@inkworld/core'
import { ChatCompletionsProvider, InkWorld } from '@inkworld/runtime'

const { values } = parseArgs({ options: { live: { type: 'boolean' } } })
const live = values.live === true
const endpoint = 'https://text.pollinations.ai/openai'
const model = 'openai-fast'
if (live) {
  const catalog = await fetch('https://text.pollinations.ai/models', {
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  assert.ok(catalog.ok && (await catalog.json()).some(m => m.name === model && m.tier === 'anonymous'),
    'The anonymous model is not available. Stopping before any request.')
}
const requests = []
let cooldownMs = 0
const provider = new ChatCompletionsProvider({
  endpoint, model, temperature: 0, maxTokens: 40,
  fetch: async (url, options) => {
    const summary = !!JSON.parse(options.body).response_format
    if (live && summary) {
      // Respect the anonymous service's limit. Keep this wait separate from request timing.
      const start = performance.now()
      await delay(47_000, undefined, { signal: options.signal })
      cooldownMs = performance.now() - start
    }
    const text = summary ? JSON.stringify({
      summary: '旅人把蓝灯交给守卫。', facts: [], relations: [],
    }) : '蓝色'
    const start = performance.now()
    const response = live ? await fetch(url, options) : Response.json({
      choices: [{ message: { content: text } }],
    })
    const raw = response.ok ? await response.clone().json() : {}
    requests.push({
      operation: summary ? 'extract' : 'reply', status: response.status,
      ms: performance.now() - start, servedBy: raw.model ?? null, tier: raw.user_tier ?? null,
      cachedPromptTokens: raw.usage?.prompt_tokens_details?.cached_tokens ?? null,
    })
    return response
  },
})
const s = await InkWorld.open({
  provider, path: ':memory:', compressionTargetRatio: 0.7, maxAttempts: 1, maxRegenerations: 0,
  budget: { ...DEFAULT_BUDGET, total: 1 }, timeoutMs: 120_000,
})
try {
  s.entities.add({ name: '守卫', kind: 'person' })
  s.entities.add({ name: '旅人', kind: 'person' })
  const start = performance.now()
  const pending = s.startTurn('旅人把一盏蓝色的灯交给守卫。灯是什么颜色？只答颜色两个字，不要标点。')
  const accepted = await pending.committed
  const commitMs = performance.now() - start
  const rowsAtCommit = s.turns.range().total
  const summariesAtCommit = s.export().summaries.length
  const done = await pending.finished
  const finishedMs = performance.now() - start
  const { summaries, facts } = s.export()
  assert.equal(accepted.reply, done.reply)
  assert.equal(rowsAtCommit, 2)
  assert.equal(summariesAtCommit, 0)
  assert.equal(done.usage.modelCalls, 1)
  const result = {
    live, endpoint, model, requests, cooldownMs, commitMs, finishedMs, rowsAtCommit, summariesAtCommit,
    reply: done.reply, correct: done.reply.trim() === '蓝色', summary: summaries[0]?.content ?? null,
    covered: summaries.map(row => [row.coversFromSeq, row.coversToSeq]),
    facts: facts.length, warnings: s.log.query({ type: 'warning' }).total,
  }
  console.log(JSON.stringify(result, null, 2))
  assert.equal(requests.length, 2)
  assert.deepEqual(result.covered, [[1, 2]])
} finally {
  await s.closeWhenIdle()
}
