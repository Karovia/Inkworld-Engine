// 同一份脚本可以测任意已构建的 git worktree。只用确定性离线 provider。
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { rmSync, statSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    root: { type: 'string', default: '.' },
    turns: { type: 'string', default: '500' },
    runs: { type: 'string', default: '3' },
    worker: { type: 'boolean' },
  },
})
const root = resolve(values.root)
const turns = Number(values.turns)
const runs = Number(values.runs)
assert(Number.isSafeInteger(turns) && turns > 0)
assert(Number.isSafeInteger(runs) && runs > 0)
const options = { turns, entityCount: 8, seed: 20260820 }

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2
}

async function measure() {
  const load = name => import(pathToFileURL(resolve(root, 'packages', name, 'dist/index.js')))
  const { runSyntheticSession, measureQuality, GOLDEN_CASES } = await load('harness')
  const { Session, loadSessionState, decodeLogPayload } = await load('runtime')
  const { countTokens } = await load('core')
  const cold = performance.now()
  countTokens('加载分词器')
  const initMs = performance.now() - cold
  // 基准在独立子进程中运行。对两版用同一计时器记录逐轮耗时与所有提示词，
  // 即使日志按保留窗口剥离了旧 prompt，仍能对照每一个实际返回的 plan。
  const latencies = []
  const prompts = []
  const turn = Session.prototype.turn
  Session.prototype.turn = async function (...args) {
    const before = performance.now()
    const result = await turn.apply(this, args)
    latencies.push(performance.now() - before)
    prompts.push(result.plan.messages)
    return result
  }
  const start = performance.now()
  const { db: writer, sessionId, path } = await runSyntheticSession(options)
  writer.close() // 包括 WAL 关闭时的 checkpoint
  const elapsedMs = performance.now() - start
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    // 完成后独立校验，计时不含哈希、PRAGMA 和质量查询。
    assert.equal(prompts.length, turns)
    const state = loadSessionState(db, sessionId)
    const digest = createHash('sha256').update(JSON.stringify(state))
    assert.equal(state.currentSeq, turns * 2)
    assert.equal(state.turns.length, turns * 2)
    let contexts = 0
    let calls = 0
    let retained = 0
    const rows = db.prepare(`
      SELECT type, turn_seq, payload FROM log_events
      WHERE session_id = ? AND type IN ('context_assembled', 'model_called', 'reply_committed')
      ORDER BY turn_seq, sequence`)
    for (const { type, turn_seq, payload } of rows.iterate(sessionId)) {
      if (type === 'context_assembled') contexts++
      if (type === 'model_called') {
        calls++
        if (JSON.parse(payload).prompt) retained++
      }
      const data = decodeLogPayload ? decodeLogPayload(type, payload) : JSON.parse(payload)
      digest.update(JSON.stringify([turn_seq, type, data]))
    }
    assert.equal(contexts, turns)
    assert.equal(calls, turns)
    assert.equal(retained, Math.min(10, turns))
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
    const quality = measureQuality(db, sessionId, GOLDEN_CASES.filter(c => c.atSeq <= state.currentSeq))
    assert.deepEqual(quality, {
      unresolvedConflicts: 0, brokenProvenance: 0, goldenHitRate: 1, droppedAlways: 0, missedCases: [],
    })
    const audit = createHash('sha256')
    for (const row of db.prepare(`
      SELECT turn_seq, table_name, row_id, field, before_value, after_value, op, actor, reason
      FROM memory_changes WHERE session_id = ?
      ORDER BY turn_seq, table_name, row_id, field, id`).iterate(sessionId)) {
      audit.update(JSON.stringify(row))
    }
    latencies.sort((a, b) => a - b)
    return {
      initMs, elapsedMs, dbBytes: statSync(path).size,
      p50Ms: median(latencies), p95Ms: latencies[Math.ceil(0.95 * turns) - 1],
      checks: {
        promptsSha256: createHash('sha256').update(JSON.stringify(prompts)).digest('hex'),
        auditSha256: audit.digest('hex'),
        contexts, calls, retained, facts: state.facts.length, summaries: state.summaries.length,
        auditRows: db.prepare('SELECT COUNT(*) AS n FROM memory_changes').get().n,
        quality, sha256: digest.digest('hex'),
      },
    }
  } finally {
    db.close()
    const dir = dirname(resolve(path))
    assert.equal(dirname(dir), resolve(tmpdir()))
    assert.match(basename(dir), /^inkworld-harness-/)
    rmSync(dir, { recursive: true, force: true })
  }
}

if (values.worker) {
  console.log(JSON.stringify(await measure()))
} else {
  const samples = []
  for (let run = 0; run < runs; run++) {
    const result = JSON.parse(execFileSync(process.execPath, [
      fileURLToPath(import.meta.url), '--worker', '--root', root, '--turns', String(turns),
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }))
    if (samples.length) assert.deepEqual(result.checks, samples[0].checks)
    samples.push(result)
    console.error(`[${run + 1}/${runs}] ${result.elapsedMs.toFixed(1)} ms`)
  }
  const medianMs = median(samples.map(s => s.elapsedMs))
  console.log(JSON.stringify({
    node: process.version, platform: process.platform, cpu: cpus()[0].model,
    options, runs, initMs: samples.map(s => s.initMs), elapsedMs: samples.map(s => s.elapsedMs),
    dbBytes: median(samples.map(s => s.dbBytes)),
    p50Ms: median(samples.map(s => s.p50Ms)), p95Ms: median(samples.map(s => s.p95Ms)),
    medianMs, turnsPerSecond: 1000 * turns / medianMs, checks: samples[0].checks,
  }, null, 2))
}
