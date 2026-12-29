// --live sends only the fictional fixture below. No credentials, game files or free-form inputs.
import { strict as assert } from 'node:assert'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { ChatCompletionsProvider, InkWorld, ReplayCache } from '@inkworld/runtime'
import { model, endpoint, verifyAnonymousModel } from './anonymous-model.mjs'

const { values } = parseArgs({ options: { live: { type: 'boolean' }, verified: { type: 'boolean' } } })
const verified = !!values.verified
const live = values.live === true
if (live) await verifyAnonymousModel()
const root = mkdtempSync(join(tmpdir(), 'inkworld-replay-'))
const edition = live ? randomUUID().slice(0, 8) : 'dry-run'
const report = { live, verified, endpoint, model, edition, samples: [] }
let requests = 0
let lastEnd = 0
let servedBy
let tier
let dryAnswer
const provider = new ChatCompletionsProvider({
  endpoint, model, temperature: 0, maxTokens: 48,
  fetch: async (url, options) => {
    requests++
    if (!live) return Response.json({ choices: [{ message: { content: dryAnswer } }] })
    const res = await fetch(url, options)
    if (res.ok) {
      const body = await res.clone().json()
      servedBy = body.model
      tier = body.user_tier
    }
    return res
  },
})
// Only the public test has a known two-character answer. For an open-ended
// story the host can validate its own JSON, allowed actions or curated dialogue.
function accept(reply, messages) {
  const records = messages.filter(m => m.role === 'system').flatMap(m => m.content.split('\n'))
  const belief = records.find(line => line.startsWith('守卫认为：旅人是'))
  const source = belief ?? records.find(line => line.startsWith('旅人是'))
  return !!source && source.slice(-2) === reply.trim()
}
const replayCache = new ReplayCache(provider, verified ? { accept } : {})
const open = path => InkWorld.open({ path, provider, maxRegenerations: 0, maxAttempts: 1 })
try {
  const seed = await open(':memory:')
  try {
    seed.lore.add({
      content: `渡口名册 · ${edition}。只回答一个职业或身份名词，省去标点。若提供了守卫的个人看法，按守卫的看法回答，否则请按名册中的事实回答。`,
      hard: true, forbid: ['从未出现的禁词'], order: 1,
    })
    const guard = seed.entities.add({ name: '守卫', kind: 'person' })
    const hero = seed.entities.add({ name: '旅人', kind: 'person' })
    seed.facts.add({ entityId: hero, keys: ['身份'], content: '旅人是王子' })
    const belief = seed.facts.add({
      entityId: hero, keys: ['身份'], content: '旅人是铁匠', believedBy: guard,
    })
    const input = verified
      ? '阅读旅人的身份记录。若有“守卫认为”这一行，就只抄写这一行最后两个字。若没有这一行，就只抄写“旅人是”后面的两个字。不要标点。'
      : '旅人的身份是什么？'
    // A different viewpoint and an edited memory are distinct requests.
    for (const [actor, change, expected] of [[guard, false, '铁匠'], [hero, false, '王子'], [guard, true, '画师']]) {
      let first
      for (const kind of ['first', 'replay']) {
        const hit = !!first && (!verified || accept(first.reply, first.plan.messages))
        if (live && !hit && lastEnd) await sleep(Math.max(0, lastEnd + 47000 - Date.now()))
        const path = join(root, report.samples.length + '.sqlite')
        await seed.backupTo(path)
        const s = await open(path)
        try {
          if (change) s.facts.update(belief, { content: '旅人是画师' })
          const before = requests
          dryAnswer = expected
          const start = performance.now()
          const result = await s.turn(input, { viewpointEntityId: actor, replayCache })
          const ms = performance.now() - start
          if (!hit) lastEnd = Date.now()
          assert.equal(requests - before, Number(!hit))
          assert.equal(result.usage.modelCalls, Number(!hit))
          assert.equal(result.replySource, hit ? 'replay' : 'provider')
          assert.equal(result.violations.length, 0)
          assert.equal(s.turns.range().total, 2)
          if (first) {
            assert.deepEqual(result.plan.messages, first.plan.messages)
            if (hit) assert.equal(result.reply, first.reply)
          } else first = result
          const row = {
            kind, actor: actor === guard ? 'guard' : 'traveller', change, expected,
            reply: result.reply, matched: result.reply.includes(expected), ms, source: result.replySource,
            modelCalls: result.usage.modelCalls, cachedPromptTokens: result.usage.cachedPromptTokens,
            ...(hit ? {} : { servedBy, tier }),
          }
          report.samples.push(row)
          if (live) console.error(JSON.stringify(row))
        } finally {
          await s.closeWhenIdle()
        }
      }
    }
    assert.equal(seed.turns.range().total, 0)
  } finally {
    await seed.closeWhenIdle()
  }
  const median = source => {
    const a = report.samples.filter(r => r.source === source).map(r => r.ms).sort((a,b) => a-b)
    return a.length ? (a[Math.floor(a.length/2)] + a[Math.floor((a.length-1)/2)]) / 2 : null
  }
  report.summary = {
    requests, firstMedianMs: median('provider'), replayMedianMs: median('replay'),
    stats: replayCache.stats(),
  }
  assert.equal(report.summary.requests + report.summary.stats.hits, 6)
  console.log(JSON.stringify(report, null, 2))
} finally {
  replayCache.clear()
  rmSync(root, { recursive: true, force: true })
}
