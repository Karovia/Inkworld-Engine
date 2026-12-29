import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { runSyntheticSession } from '../src/synthetic.js'
import { GOLDEN_CASES } from '../src/golden.js'
import { measureQuality } from '../src/metrics.js'

async function run(options: Parameters<typeof runSyntheticSession>[0]) {
  const result = await runSyntheticSession(options)
  onTestFinished(() => {
    result.db.close()
    rmSync(dirname(result.path), { recursive: true, force: true })
  })
  return result
}

describe('500 轮合成会话（验收条款 3-6）', () => {
  it('四项质量指标全部达标', async () => {
    const { db, sessionId } = await run({
      turns: 500,
      entityCount: 8,
      seed: 20260820,
    })

    const metrics = measureQuality(db, sessionId, GOLDEN_CASES)

    expect(metrics.unresolvedConflicts).toBe(0)
    expect(metrics.brokenProvenance).toBe(0)
    expect(metrics.goldenHitRate).toBe(1)
    expect(metrics.droppedAlways).toBe(0)
  }, 120_000)

  it('期间确实触发了多次压缩与至少一次分层合并', async () => {
    const { db, sessionId } = await run({
      turns: 500,
      entityCount: 8,
      seed: 20260820,
    })

    const levels = db
      .prepare('SELECT level, COUNT(*) AS n FROM summaries WHERE session_id = ? GROUP BY level')
      .all(sessionId) as { level: number; n: number }[]

    expect(levels.find((row) => row.level === 1)?.n ?? 0).toBeGreaterThan(3)
    expect(levels.find((row) => row.level === 2)?.n ?? 0).toBeGreaterThanOrEqual(1)
  }, 120_000)

  it('相同种子跑两遍结果一致（可重跑）', async () => {
    const first = await run({ turns: 60, entityCount: 4, seed: 7 })
    const second = await run({ turns: 60, entityCount: 4, seed: 7 })

    const factsOf = (run: typeof first): string[] =>
      (
        run.db
          .prepare('SELECT content FROM facts WHERE session_id = ? ORDER BY id')
          .all(run.sessionId) as { content: string }[]
      ).map((row) => row.content)

    expect(factsOf(first)).toEqual(factsOf(second))
  }, 120_000)
})
