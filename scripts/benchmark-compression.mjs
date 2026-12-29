// Count requests on a deterministic workload. Summary boundaries and the resulting facts may change.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { loadSessionState } from '@inkworld/runtime'
import { GOLDEN_CASES, measureQuality, runSyntheticSession } from '../packages/harness/dist/index.js'

const options = { turns: 500, entityCount: 8, seed: 20260820 }
async function scenario(compressionTargetRatio) {
  const { db, sessionId, path } = await runSyntheticSession({ ...options, compressionTargetRatio })
  try {
    const state = loadSessionState(db, sessionId)
    const count = type => db.prepare(
      'SELECT count(*) AS n FROM log_events WHERE session_id = ? AND type = ?',
    ).get(sessionId, type).n
    const completions = count('model_called')
    const extractions = count('compression_triggered')
    assert.equal(completions, options.turns)
    assert.equal(extractions, count('extraction_completed'))
    assert.equal(extractions, state.summaries.length)
    assert.equal(state.turns.length, 2 * options.turns)
    const quality = measureQuality(db, sessionId, GOLDEN_CASES)
    assert.deepEqual(quality, {
      unresolvedConflicts: 0, brokenProvenance: 0, goldenHitRate: 1, droppedAlways: 0, missedCases: [],
    })
    // Level 1 must cover contiguous, non-overlapping spans. Higher levels reuse those summaries.
    const segments = state.summaries.filter(row => row.level === 1)
    let through = 0
    for (const row of segments) {
      assert.equal(row.coversFromSeq, through + 1)
      assert.ok(row.coversToSeq >= row.coversFromSeq)
      through = row.coversToSeq
    }
    return {
      compressionTargetRatio, completions, extractions, totalRequests: completions + extractions,
      segments: segments.length, merges: extractions - segments.length, coveredThrough: through,
      facts: state.facts.length, transcriptRows: state.turns.length,
      transcriptSha256: createHash('sha256').update(JSON.stringify(state.turns)).digest('hex'),
      quality,
    }
  } finally {
    db.close()
    rmSync(dirname(path), { recursive: true, force: true })
  }
}

const samples = []
for (const ratio of [1, 0.85, 0.7, 0.5]) {
  const result = await scenario(ratio)
  if (samples.length) assert.equal(samples[0].transcriptSha256, result.transcriptSha256)
  samples.push(result)
}
console.log(JSON.stringify({ ...options, goldenCases: GOLDEN_CASES.length, samples }, null, 2))
