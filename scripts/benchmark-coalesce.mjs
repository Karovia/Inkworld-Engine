// --live sends one fictional, nonce-tagged question to an anonymous public model.
// Fail closed if a second request would be sent. Each session has its own SQLite file.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { ChatCompletionsProvider, InkWorld, ReplayCache } from '@inkworld/runtime'

const { values } = parseArgs({ options: { live: { type: 'boolean' } } })
const live = values.live === true
const model = 'openai-fast'
const endpoint = 'https://text.pollinations.ai/openai'
if (live) {
  const catalog = await fetch('https://text.pollinations.ai/models', {
    redirect: 'error', signal: AbortSignal.timeout(15_000),
  })
  assert.ok(catalog.ok && (await catalog.json()).some(m => m.name === model && m.tier === 'anonymous'),
    'No anonymous model available. No prompt sent.')
}
const edition = live ? randomUUID().slice(0, 8) : 'dry-run'
const size = 8
const prompt = '记录中灯的颜色是什么？只写颜色的两个汉字，不加标点。'
const expected = '蓝色'
const scene = `雨港夜巡 · ${edition}。旅人离开时把一盏蓝色的灯交给了守卫。`
let attempts = 0
let request
const provider = new ChatCompletionsProvider({
  endpoint, model, temperature: 0, maxTokens: 40,
  fetch: async (url, options) => {
    assert.equal(++attempts, 1)
    const start = performance.now()
    const res = live ? await fetch(url, options) : Response.json({
      choices: [{ message: { content: expected } }],
    })
    const raw = res.ok ? await res.clone().json() : {}
    request = {
      status: res.status, ms: performance.now() - start, servedBy: raw.model ?? null,
      tier: raw.user_tier ?? null, promptTokens: raw.usage?.prompt_tokens ?? null,
      cachedPromptTokens: raw.usage?.prompt_tokens_details?.cached_tokens ?? null,
    }
    return res
  },
})

const replayCache = new ReplayCache(provider, {
  coalesce: true,
  accept: reply => reply.trim() === expected,
})
const folder = mkdtempSync(join(tmpdir(), 'inkworld-coalesce-'))
const sessions = []
try {
  for (let i = 0; i <= size; i++) {
    const session = await InkWorld.open({
      path: join(folder, i + '.sqlite'), provider, maxAttempts: 1, maxRegenerations: 0, timeoutMs: 90_000,
    })
    sessions.push(session)
    session.lore.add({ content: scene, always: true })
    session.preview(prompt)
  }
  const run = async session => {
    const started = performance.now()
    const result = await session.turn(prompt, { replayCache })
    const ms = performance.now() - started
    const rows = session.turns.range().items
    assert.deepEqual(rows.map(row => row.content), [prompt, result.reply])
    assert.equal(session.log.query({ type: 'reply_committed' }).total, 1)
    assert.equal(result.violations.length, 0)
    assert.equal(result.reply.trim(), expected)
    return {
      source: result.replySource, reply: result.reply, ms, rows: rows.length, calls: result.usage.modelCalls,
    }
  }
  const started = performance.now()
  const batch = await Promise.all(sessions.slice(0, size).map(run))
  const batchMs = performance.now() - started
  const during = replayCache.stats()
  assert.equal(during.waits, size - 1)
  assert.equal(during.hits, size - 1)
  assert.equal(during.pending, 0)
  assert.equal(batch.filter(r => r.source === 'provider').length, 1)
  assert.equal(batch.reduce((sum, row) => sum + row.calls, 0), 1)
  const warm = await run(sessions[size])
  assert.equal(attempts, 1)
  assert.equal(warm.source, 'replay')
  assert.equal(warm.calls, 0)
  console.log(JSON.stringify({
    live, model, endpoint, edition, scene, prompt, expected, attempts, request,
    concurrent: { size, batchMs, batch, stats: during }, warm,
  }, null, 2))
} finally {
  replayCache.clear()
  await Promise.all(sessions.map(s => s.closeWhenIdle()))
  rmSync(folder, { recursive: true, force: true })
}
