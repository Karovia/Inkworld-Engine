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

describe('合成会话的冲突链', () => {
  it('当前值落在事实第二页后仍逐条保留四次观察的替代关系', async () => {
    // 一个实体的抽取结果超过默认分页上限，第二次观察会移到第一页以外。
    const { db, sessionId } = await run({ turns: 160, entityCount: 1, seed: 20260820 })
    const rows = db.prepare(`SELECT id, valid_from, valid_until, superseded_by
      FROM facts WHERE session_id = ? AND content LIKE '心结0：%' ORDER BY id`)
      .all(sessionId) as { id: number; valid_from: number; valid_until: number | null; superseded_by: number | null }[]
    expect(rows).toHaveLength(4)
    const older = db.prepare('SELECT count(*) AS n FROM facts WHERE session_id = ? AND id < ? AND valid_until IS NULL')
      .get(sessionId, rows[1]!.id) as { n: number }
    expect(older.n).toBeGreaterThanOrEqual(50)
    for (const [i, row] of rows.entries()) {
      expect(row.valid_from).toBe((i + 1) * 80)
      expect(row.valid_until).toBe(rows[i + 1]?.valid_from ?? null)
      expect(row.superseded_by).toBe(rows[i + 1]?.id ?? null)
    }
    expect(measureQuality(db, sessionId, []).unresolvedConflicts).toBe(0)
  }, 30_000)
})
