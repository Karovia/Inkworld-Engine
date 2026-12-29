// Authoring workflow. Revisit three choices, then play one of them.
// We count provider calls independently to detect accidental replay of completions.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { EchoProvider, InkWorld } from '@inkworld/runtime'

async function scenario(capacity) {
  let calls = 0
  const provider = new EchoProvider()
  const complete = provider.complete.bind(provider)
  provider.complete = request => {
    calls++
    return complete(request)
  }
  const session = await InkWorld.open({
    path: ':memory:', provider, historyMode: 'prefix', previewCacheSize: capacity, scanDepth: 1,
  })
  const hash = createHash('sha256')
  let elapsed = 0
  let previews = 0
  try {
    for (let i = 0; i < 40; i++) {
      const entityId = session.entities.add({ name: `渡客${i}号`, kind: 'person' })
      for (let j = 0; j < 12; j++) session.facts.add({
        entityId, content: `旅人${i}的第${j}条线索。渡船停在北岸。`, keys: [`标记${i}-${j}号`],
      })
    }
    for (let step = 0; step < 60; step++) {
      const choices = [0, 1, 2].map(i => `在第${step}站询问渡客${(step + i) % 40}号。`)
      for (const i of [0, 1, 2, 0, 1, 0]) {
        const t = performance.now()
        const plan = session.preview(choices[i])
        elapsed += performance.now() - t
        previews++
        hash.update(JSON.stringify(plan))
      }
      const result = await session.turn(choices[0])
      hash.update(JSON.stringify(result.plan))
    }
    assert.equal(calls, 60)
    const cache = session.previewCacheStats()
    assert.equal(cache.reusedForTurns, capacity ? 60 : 0)
    return { previews, previewMs: elapsed, calls, cache, sha256: hash.digest('hex') }
  } finally {
    await session.closeWhenIdle()
  }
}

// Warm both paths, then alternate their order. Do not time hashing, writes or model execution.
for (const capacity of [0, 8]) await scenario(capacity)
const trials = { disabled: [], enabled: [] }
for (let run = 0; run < 6; run++) {
  for (const capacity of run % 2 ? [8, 0] : [0, 8]) {
    const result = await scenario(capacity)
    trials[capacity ? 'enabled' : 'disabled'].push(result)
    assert.equal(result.sha256, trials.disabled[0].sha256)
  }
}
const median = group => {
  const ms = group.map(s => s.previewMs).sort((a, b) => a - b)
  return (ms[2] + ms[3]) / 2
}
console.log(JSON.stringify({
  disabledMs: median(trials.disabled), enabledMs: median(trials.enabled), trials,
}, null, 2))
