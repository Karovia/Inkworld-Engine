// Authoring workflow. Revisit three choices, then play one of them.
// We count provider calls independently to detect accidental replay of completions.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values: { batch, reference } } = parseArgs({ options: {
  batch: { type: 'boolean' }, reference: { type: 'string' },
} })
const current = await import('@inkworld/runtime')
const previous = reference
  ? await import(pathToFileURL(resolve(reference, 'packages/runtime/dist/index.js')).href)
  : null
const selections = batch
  ? [[0, 1, 2, 3], [3, 0, 1, 2], [1, 4, 2, 0], [0, 4, 3, 2]]
  : [[0], [1], [2], [0], [1], [0]]

async function scenario(name) {
  const { EchoProvider, InkWorld } = name === 'previous' ? previous : current
  const capacity = name === 'disabled' ? 0 : 8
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
      const choices = [0, 1, 2, 3, 4].map(i => `在第${step}站询问渡客${(step + i) % 40}号。`)
      for (const group of selections) {
        const inputs = group.map(i => choices[i])
        const t = performance.now()
        const result = batch ? session.previewMany(inputs) : session.preview(inputs[0])
        elapsed += performance.now() - t
        previews += inputs.length
        for (const plan of batch ? result : [result]) hash.update(JSON.stringify(plan))
      }
      const result = await session.turn(choices[0])
      hash.update(JSON.stringify(result.plan))
    }
    assert.equal(calls, 60)
    const cache = session.previewCacheStats()
    assert.equal(cache.reusedForTurns, capacity ? 60 : 0)
    const previewHits = cache.hits - cache.reusedForTurns
    if (name === 'enabled') {
      assert.equal(previewHits, batch ? 660 : 180)
      assert.equal(cache.misses, previews - previewHits)
    }
    return { previews, previewHits, previewMs: elapsed, calls, cache, sha256: hash.digest('hex') }
  } finally {
    await session.closeWhenIdle()
  }
}

// Warm each path and balance order across runs. Hashing, writes and generation are outside the timer.
const names = previous ? ['disabled', 'enabled', 'previous'] : ['disabled', 'enabled']
for (const name of names) await scenario(name)
const trials = Object.fromEntries(names.map(n => [n, []]))
for (let run = 0; run < 6; run++) {
  const offset = run % names.length
  const order = names.slice(offset).concat(names.slice(0, offset))
  if (names.length === 3 && run >= 3) order.reverse()
  for (const name of order) {
    const result = await scenario(name)
    trials[name].push(result)
    assert.equal(result.sha256, trials.disabled[0].sha256)
  }
}
const median = group => {
  const ms = group.map(s => s.previewMs).sort((a, b) => a - b)
  return (ms[2] + ms[3]) / 2
}
console.log(JSON.stringify({
  node: process.version, mode: batch ? 'previewMany' : 'preview', selections,
  disabledMs: median(trials.disabled), enabledMs: median(trials.enabled),
  ...(previous && { previousMs: median(trials.previous) }), trials,
}, null, 2))
