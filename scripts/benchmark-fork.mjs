// Compare two genuinely different choices after the same save, then repeat the first choice.
// Dry by default. Live mode permits one seed, two new replies and one shared extraction.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { DEFAULT_BUDGET, countTokens } from '@inkworld/core'
import { ChatCompletionsProvider, ExtractionCache, InkWorld, ReplayCache } from '@inkworld/runtime'
import { model, endpoint, verifyAnonymousModel, verifyAnonymousTier } from './anonymous-model.mjs'

const { values } = parseArgs({ options: { live: { type: 'boolean' } } })
const live = values.live === true
if (live) await verifyAnonymousModel()
const edition = live ? randomUUID().slice(0, 8) : 'dry-run'
const scene = `雨港记事 ${edition}。夜班守卫收到了一盏蓝色的灯。灯光照亮港口石桥，岸边的船已经靠稳。天亮前守卫仍会保管那盏蓝色的灯。守卫手里的灯是什么颜色？只写颜色的两个汉字，不加标点。`
const question = side => `路牌上写着「左路到东港，右路到西城」。旅人走了${side}路。目的地是哪座城？只写目的地的两个汉字，不加标点。`
const choices = [question('左'), question('右')]
const answers = ['东港', '西城']
const script = ['蓝色', '东港', JSON.stringify({ summary: '守卫在港口保管一盏蓝色的灯。', facts: [], relations: [] }), '西城']
const requests = []
const expected = ['seed', 'left', 'extract', 'right']
let attempts = 0
let phase = 'seed'
const provider = new ChatCompletionsProvider({
  endpoint, model, temperature: 0, maxTokens: 48,
  fetch: async (url, options) => {
    const body = JSON.parse(options.body)
    const operation = body.response_format ? 'extract' : phase
    const index = attempts++
    assert.ok(index < expected.length, 'No additional requests allowed')
    assert.equal(operation, expected[index])
    assert.equal(url, endpoint)
    assert.equal(body.model, model)
    assert.equal(new Headers(options.headers).has('authorization'), false)
    if (operation === 'extract') {
      const history = JSON.parse(body.messages.at(-1).content)
      assert.deepEqual(history.turns.map(t => t.content), [scene])
    }
    const before = performance.now()
    if (live && index > 0) await delay(65_000, undefined, { signal: options.signal })
    const start = performance.now()
    const res = live ? await fetch(url, options) : Response.json({
      choices: [{ message: { content: script[index] } }],
    })
    const raw = res.ok ? await res.clone().json() : {}
    requests.push({
      operation, status: res.status, cooldownMs: live && index ? start - before : 0,
      ms: performance.now() - start, servedBy: raw.model ?? null, tier: raw.user_tier ?? null,
      promptTokens: raw.usage?.prompt_tokens ?? null,
      cachedPromptTokens: raw.usage?.prompt_tokens_details?.cached_tokens ?? null,
    })
    if (live) {
      console.error(operation, res.status, raw.user_tier ?? 'n/a', Math.round(requests.at(-1).ms), 'ms')
      if (res.ok) verifyAnonymousTier(raw)
      else {
        const reason = await res.clone().json().catch(() => null)
        const code = reason?.error?.code ?? reason?.code
        console.error('Anonymous route unavailable.', typeof code === 'string' ? code.slice(0, 64) : '',
          'Retry-After', res.headers.get('retry-after'))
      }
    }
    return res
  },
})

const replayCache = new ReplayCache(provider, { accept: (reply, messages) => {
  const index = choices.indexOf(messages.at(-1)?.content)
  return index >= 0 && reply.trim() === answers[index]
} })
const extractionCache = new ExtractionCache(provider, { accept: (result, request) =>
  request.turns.length === 1 && request.turns[0].content === scene &&
  result.summary.content.includes('灯') && result.summary.content.includes('蓝'),
})
const dir = mkdtempSync(join(tmpdir(), 'inkworld-fork-'))
const sessions = []
async function open(name) {
  const s = await InkWorld.open({
    path: join(dir, name + '.db'), provider, maxAttempts: 1, maxRegenerations: 0,
    timeoutMs: 155_000, budget: { ...DEFAULT_BUDGET, total: 2 * (countTokens(scene) + 10) },
  })
  sessions.push(s)
  return s
}
try {
  const seed = await open('seed')
  const initial = await seed.turn(scene)
  if (initial.reply.trim() !== '蓝色') {
    throw new Error('Incorrect opening answer. Stopped before creating branches or saving cache entries.')
  }
  assert.equal(initial.extractionSource, null)
  const names = ['left', 'right', 'repeat']
  for (const name of names) await seed.backupTo(join(dir, name + '.db'))
  const samples = []
  let original
  for (const name of names) {
    phase = name
    const branch = await open(name)
    const index = name === 'right' ? 1 : 0
    const count = requests.length
    const started = performance.now()
    const result = await branch.turn(choices[index], { replayCache, extractionCache })
    const elapsedMs = performance.now() - started
    const cooldownMs = requests.slice(count).reduce((sum, r) => sum + r.cooldownMs, 0)
    if (result.reply.trim() !== answers[index]) throw new Error(`Incorrect destination on ${name}. Trial stopped.`)
    if (result.extractionSource !== (name === 'left' ? 'provider' : 'cache') ||
        extractionCache.stats().size !== 1) {
      throw new Error(`Expected a validated history extraction on ${name}. Trial stopped.`)
    }
    const { summaries, facts, relations } = branch.export()
    const state = { summaries, facts, relations }
    if (original) assert.deepEqual(state, original)
    else original = state
    assert.deepEqual(summaries.map(s => [s.coversFromSeq, s.coversToSeq]), [[1, 1]])
    assert.equal(branch.log.query({ type: 'warning' }).total, 0)
    assert.equal(branch.turns.range().total, 4)
    assert.equal(branch.log.query({ type: 'extraction_completed' }).total, 1)
    samples.push({
      name, reply: result.reply, replySource: result.replySource, extractionSource: result.extractionSource,
      requests: requests.length - count, elapsedMs, cooldownMs, excludingCooldownMs: elapsedMs - cooldownMs,
    })
  }
  const report = {
    live, model, endpoint, edition, scene, choices, seedReply: initial.reply, requests,
    samples, summary: original.summaries[0].content, facts: original.facts.length, relations: original.relations.length,
    replay: replayCache.stats(), extraction: extractionCache.stats(),
  }
  assert.equal(attempts, 4)
  assert.deepEqual(samples.map(s => [s.replySource, s.extractionSource, s.requests]), [
    ['provider', 'provider', 2], ['provider', 'cache', 1], ['replay', 'cache', 0],
  ])
  assert.equal(report.extraction.hits, 2)
  assert.equal(report.replay.hits, 1)
  console.log(JSON.stringify(report, null, 2))
} finally {
  replayCache.clear()
  extractionCache.clear()
  await Promise.all(sessions.map(s => s.closeWhenIdle()))
  rmSync(dir, { recursive: true, force: true })
}
