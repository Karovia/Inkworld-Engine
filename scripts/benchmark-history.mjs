// Compare built checkouts with identical inputs and budgets. No network, save, or response replay.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, candidate: { type: 'string', default: '.' }, pairs: { type: 'string', default: '5' },
  worker: { type: 'string' }, turns: { type: 'string' }, mode: { type: 'string' },
} })
const modes = ['legacy', 'chat', 'prefix']
const sizes = [1000, 4000]
const load = dir => import(pathToFileURL(resolve(dir, 'packages/core/dist/index.js')))
const seq = (length, make) => Array.from({ length }, (_, i) => make(i))
let seed = 890667
function next(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed % n
}

function shuffle(items) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = next(i + 1)
    const tmp = items[i]
    items[i] = items[j]
    items[j] = tmp
  }
}

function scene(n, random = false) {
  const turns = seq(n, i => ({
    id: i + 1, seq: i + 1, role: i % 2 ? 'narrator' : 'player', speaker: i % 3 ? null : '船长',
    content: '第' + (i + 1) + '句，船离开了雨港。', tokenCount: random ? next(51) : 14,
  }))
  const summaries = seq(Math.floor(n / 2), i => ({
    id: i + 1, level: 1, coversFromSeq: i + 1, coversToSeq: random ? 1 + next(n) : i * 2 + 1,
    content: '第' + i + '次到访钟楼。', tokenCount: random ? next(36) : 16, sourceSummaryIds: [],
  }))
  const entities = seq(8, i => ({
    id: i + 1, name: '旅人' + i, kind: 'person', description: '甲板乘客', aliases: ['别名' + i], pinned: i === 0,
  }))
  const facts = seq(Math.floor(n * 0.4), i => ({
    id: i + 1, entityId: 1 + i % 8, content: '记下第' + i + '场雨', believedBy: i % 4 ? null : 1,
    keys: ['状态' + i], always: random && i % 35 === 0, position: 'atDepth', depth: 1 + i % 4,
    order: random ? (next(500) - 20) * 0.25 : 100, enabled: true, validFrom: 0, validUntil: null,
    supersededBy: null, sourceTurn: null, sourceQuote: null, confidence: 'high',
  }))
  if (random) {
    shuffle(turns)
    shuffle(summaries)
  }
  return { currentSeq: n, turns, entities, facts, relations: [], lore: [], summaries }
}

function settings(n, total, historyMode) {
  return {
    atSeq: n + 1, mode: 'ensemble', viewpointEntityId: null, scanDepth: 3, historyMode,
    budget: { total, shares: { recent: 0.5, summary: 0.15, memory: 0.25, lore: 0.1 } },
  }
}
const prompt = i => '旅人' + i % 8 + '还记得状态' + i + '吗？'
const count = n => n === 1000 ? 360 : 90

function compare(base, candidate) {
  const choices = ['旅人1', '旅人', '雨港', '钟楼', '别名6', '状态23', '状态2', '🌁', '状态5']
  let randomPlans = 0
  let timedPlans = 0
  // Compare whole plans, including dropped items, selected order, matched keys, messages and usage.
  for (let i = 0; i < 360; i++) {
    const n = next(213)
    const state = scene(n, true)
    const total = [1, 7, 97, 2000, 8000][next(5)]
    for (const mode of modes) {
      const config = { ...settings(n, total, mode), atSeq: next(n + 2), scanDepth: next(9) }
      if (i % 2) {
        config.mode = 'solo'
        config.viewpointEntityId = 1 + next(8)
      }
      const input = choices[next(choices.length)]
      assert.deepEqual(candidate.assemble(state, input, config), base.assemble(state, input, config))
      randomPlans++
      if (i % 9 === 0) {
        assert.deepEqual(candidate.assembleMany(state, choices, config), base.assembleMany(state, choices, config))
        randomPlans += choices.length
      }
    }
  }
  for (const n of sizes) {
    const state = scene(n)
    for (const mode of modes) {
      const config = settings(n, 2000, mode)
      for (let i = 0; i < count(n); i++) {
        const input = prompt(i)
        assert.deepEqual(candidate.assemble(state, input, config), base.assemble(state, input, config))
        timedPlans++
      }
    }
  }
  return { randomPlans, timedPlans }
}

function median(xs) {
  const sorted = [...xs].sort((a, b) => a - b)
  return (sorted[Math.floor(xs.length / 2)] + sorted[Math.floor((xs.length - 1) / 2)]) / 2
}

if (values.worker) {
  const api = await load(values.worker)
  const n = Number(values.turns)
  assert(sizes.includes(n) && modes.includes(values.mode))
  const state = scene(n)
  const config = settings(n, 2000, values.mode)
  const prompts = seq(count(n), prompt)
  function run(length) {
    const start = performance.now()
    for (let i = 0; i < length; i++) api.assemble(state, prompts[i], config)
    return performance.now() - start
  }
  run(60)
  console.log(JSON.stringify(seq(5, () => run(prompts.length))))
} else {
  const pairs = Number(values.pairs)
  assert(Number.isSafeInteger(pairs) && pairs >= 1)
  assert(values.baseline, 'Pass --baseline with a built checkout of InkWorld 0.2.0')
  const keys = ['baseline', 'candidate']
  const revision = () => Object.fromEntries(keys.map(key => [
    key, execFileSync('git', ['-C', values[key], 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  ]))
  const commits = revision()
  const checked = compare(await load(values.baseline), await load(values.candidate))
  console.error('Matching full plans', checked)
  const tests = []
  for (const n of sizes) {
    for (const mode of modes) {
      const samples = { baseline: [], candidate: [] }
      for (let i = 0; i < pairs; i++) {
        for (const key of i % 2 ? [...keys].reverse() : keys) {
          const ms = JSON.parse(execFileSync(process.execPath, [
            fileURLToPath(import.meta.url), '--worker', values[key], '--turns', String(n), '--mode', mode,
          ], { encoding: 'utf8' }))
          samples[key].push(median(ms))
        }
      }
      const speedup = median(samples.baseline) / median(samples.candidate)
      tests.push({ messages: n, mode, calls: count(n), samples, speedup })
      console.error(n, mode, speedup)
    }
  }
  assert.deepEqual(revision(), commits)
  console.log(JSON.stringify({
    commits, node: process.version, cpu: cpus()[0].model, pairs, checked, tests,
  }, null, 2))
}
