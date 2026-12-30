// Alternate order by pair. Each sample runs in a new process against a fresh save.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values: { baseline, candidate, pairs, turns } } = parseArgs({ options: {
  baseline: { type: 'string' }, candidate: { type: 'string', default: '.' },
  pairs: { type: 'string', default: '5' }, turns: { type: 'string', default: '500' },
} })
assert(baseline, '--baseline requires a built checkout of the reference project')
assert(Number.isSafeInteger(Number(pairs)) && Number(pairs) > 0)
assert(Number.isSafeInteger(Number(turns)) && Number(turns) > 0)
const worker = fileURLToPath(new URL('benchmark.mjs', import.meta.url))
const roots = { baseline, candidate }
const read = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore','pipe','inherit'] }).trim()
const info = () => Object.fromEntries(Object.entries(roots).map(([name, dir]) =>
  [name, read('git', ['-C', dir, 'rev-parse', 'HEAD'])]))
const commits = info()
const samples = []
let checks
for (let i = 0; i < Number(pairs); i++) {
  const order = i % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']
  for (const name of order) {
    const result = JSON.parse(read(process.execPath, [worker, '--worker', '--root', roots[name], '--turns', turns]))
    if (checks) assert.deepEqual(result.checks, checks)
    else checks = result.checks
    const { elapsedMs, initMs, dbBytes, p50Ms, p95Ms } = result
    samples.push({ pair: i+1, name, elapsedMs, initMs, dbBytes, p50Ms, p95Ms })
    console.error(`pair ${i+1}: ${name} ${elapsedMs.toFixed(2)} ms`)
  }
}
assert.deepEqual(info(), commits, 'A checkout changed while the benchmark was running.')
function median(name) {
  const ns = samples.filter(s => s.name === name).map(s => s.elapsedMs).sort((a,b) => a-b)
  return (ns[Math.floor((ns.length-1)/2)]+ns[Math.floor(ns.length/2)])/2
}
const baselineMs = median('baseline')
const candidateMs = median('candidate')
console.log(JSON.stringify({
  commits, node: process.version, cpu: cpus()[0].model, platform: process.platform,
  turns: Number(turns), pairs: Number(pairs), samples, baselineMs, candidateMs,
  speedup: baselineMs / candidateMs, checks,
}, null, 2))
