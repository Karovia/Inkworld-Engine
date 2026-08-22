import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { InkWorld } from '@inkworld/runtime'
import { EchoProvider } from '@inkworld/runtime'
import { measureQuality } from '../src/metrics.js'
import { GOLDEN_CASES } from '../src/golden.js'
import type { GoldenCase } from '../src/golden.js'

let db: DatabaseSync
let sessionId: number

beforeEach(async () => {
  const session = await InkWorld.open({
    path: join(mkdtempSync(join(tmpdir(), 'inkworld-harness-')), 'metrics.db'),
    title: '指标测试',
    provider: new EchoProvider(),
    retryDelayMs: 0,
    logLevel: 'full',
  })
  db = session.database
  sessionId = session.id
})

function seedFact(overrides: Record<string, unknown>): number {
  const session = { db, sessionId }
  const entityId = (
    session.db
      .prepare('SELECT id FROM entities WHERE session_id = ? ORDER BY id LIMIT 1')
      .get(session.sessionId) as { id: number } | undefined
  )?.id
  const resolvedEntityId =
    entityId ??
    (session.db
      .prepare(
        `INSERT INTO entities (session_id, name, kind, aliases, pinned, created_at, updated_at)
         VALUES (?, '艾莉亚', 'person', '[]', 0, datetime('now'), datetime('now'))`,
      )
      .run(session.sessionId),
    (session.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id)
  void resolvedEntityId
  session.db
    .prepare(
      `INSERT INTO facts (session_id, entity_id, content, believed_by, keys, always, position,
         depth, "order", enabled, valid_from, valid_until, superseded_by, source_turn,
         source_quote, confidence)
       VALUES (?, ?, ?, NULL, '[]', 0, 'atDepth', 2, 100, 1, ?, ?, NULL, ?, NULL, 'high')`,
    )
    .run(
      session.sessionId,
      resolvedEntityId,
      overrides.content as string,
      (overrides.validFrom ?? 0) as number,
      (overrides.validUntil ?? null) as number | null,
      (overrides.sourceTurn ?? null) as number | null,
    )
  return (session.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id
}

function seedTurn(seq: number): void {
  db.prepare(
    `INSERT INTO turns (session_id, seq, role, speaker, content, token_count, created_at)
     VALUES (?, ?, 'player', NULL, '原文', 2, datetime('now'))`,
  ).run(sessionId, seq)
}

describe('measureQuality 的四项指标', () => {
  it('同一实体同一语义键上两条 validUntil 为 null 的事实被计为一对未消解矛盾', () => {
    seedFact({ content: '心结0：信任', validUntil: null })
    seedFact({ content: '心结0：怀疑', validUntil: null })

    const metrics = measureQuality(db, sessionId, [])

    expect(metrics.unresolvedConflicts).toBe(1)
  })

  it('正确消解（旧的有 validUntil 与 supersededBy）时未消解矛盾为 0', () => {
    const oldId = seedFact({ content: '心结0：信任', validUntil: null })
    const newId = seedFact({ content: '心结0：怀疑', validUntil: null })
    db.prepare('UPDATE facts SET valid_until = 9, superseded_by = ? WHERE id = ?').run(newId, oldId)

    const metrics = measureQuality(db, sessionId, [])

    expect(metrics.unresolvedConflicts).toBe(0)
  })

  it('sourceTurn 指向不存在的轮次时溯源断裂计数增加', () => {
    seedTurn(1)
    seedFact({ content: '事实A', sourceTurn: 1 })
    seedFact({ content: '事实B', sourceTurn: 999 })

    const metrics = measureQuality(db, sessionId, [])

    expect(metrics.brokenProvenance).toBe(1)
  })

  it('sourceTurn 为 null 不计入溯源断裂', () => {
    seedFact({ content: '人工录入的事实', sourceTurn: null })

    expect(measureQuality(db, sessionId, []).brokenProvenance).toBe(0)
  })

  it('黄金用例全部命中时命中率为 1', () => {
    // 空存档 + 空用例集：命中率为 1（无黄金要求即无未命中）
    const metrics = measureQuality(db, sessionId, [])

    expect(metrics.goldenHitRate).toBe(1)
    expect(metrics.missedCases).toEqual([])
  })

  it('黄金用例有一条没召回时命中率下降且能报出是哪条用例', () => {
    const failing: GoldenCase[] = [
      {
        name: '必须召回一条不存在的铁律',
        atSeq: 1,
        input: '随便',
        mustRecall: [{ source: 'lore', content: '根本不存在的设定' }],
      },
    ]

    const metrics = measureQuality(db, sessionId, failing)

    expect(metrics.goldenHitRate).toBeLessThan(1)
    expect(metrics.missedCases).toEqual(['必须召回一条不存在的铁律'])
    void GOLDEN_CASES
  })

  it('dropped 中出现 always 条目时 droppedAlways 大于 0', () => {
    db.prepare(
      `INSERT INTO log_events (session_id, turn_seq, sequence, type, payload, created_at)
       VALUES (?, 1, 1, 'context_assembled', ?, datetime('now'))`,
    ).run(
      sessionId,
      JSON.stringify({ dropped: [{ reason: 'always', bucket: 'lore' }] }),
    )

    const metrics = measureQuality(db, sessionId, [])

    expect(metrics.droppedAlways).toBeGreaterThan(0)
  })
})
