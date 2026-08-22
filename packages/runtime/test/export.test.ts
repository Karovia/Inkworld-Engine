import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { insertEntity } from '../src/storage/entities.js'
import { insertFact } from '../src/storage/facts.js'
import { insertRelation } from '../src/storage/relations.js'
import { insertLore } from '../src/storage/lore.js'
import { exportSnapshot, renderSnapshotMarkdown } from '../src/session/export.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let context: WriteContext

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'export.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('雨季港城', 'ensemble', 8000, '{}', 3, 4, 'summary', 42, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 10, actor: 'agent', reason: null, eventId: null }
})

describe('exportSnapshot', () => {
  it('导出快照含 schemaVersion 与全部七类数据', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    insertFact(context, {
      entityId,
      content: '左臂骨裂',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 1,
      validUntil: null,
      supersededBy: null,
      sourceTurn: 1,
      sourceQuote: null,
      confidence: 'high',
    })
    insertRelation(context, {
      fromEntityId: entityId,
      toEntityId: entityId,
      kind: 'trusts',
      content: '信任',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 1,
      validUntil: null,
      supersededBy: null,
      sourceTurn: 1,
      sourceQuote: null,
      confidence: 'high',
    })
    insertLore(context, {
      content: '本世界没有火器',
      hard: true,
      forbid: ['枪'],
      keys: [],
      always: true,
      position: 'systemTop',
      depth: null,
      order: 1,
      enabled: true,
    })

    const snapshot = exportSnapshot(db, 1)

    expect(snapshot.schemaVersion).toBeGreaterThan(0)
    expect(snapshot.session.title).toBe('雨季港城')
    expect(snapshot.session.currentSeq).toBe(42)
    expect(snapshot.entities).toHaveLength(1)
    expect(snapshot.facts).toHaveLength(1)
    expect(snapshot.relations).toHaveLength(1)
    expect(snapshot.lore).toHaveLength(1)
    expect(Array.isArray(snapshot.summaries)).toBe(true)
    expect(Array.isArray(snapshot.turns)).toBe(true)
  })

  it('空存档也能导出合法快照', () => {
    const snapshot = exportSnapshot(db, 1)

    expect(snapshot.entities).toEqual([])
    expect(snapshot.facts).toEqual([])
    expect(snapshot.turns).toEqual([])
    expect(snapshot.session.currentSeq).toBe(42)
  })
})

describe('renderSnapshotMarkdown', () => {
  it('导出的 Markdown 按实体分组，失效条目标注为已失效', () => {
    const aliria = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    insertFact(context, {
      entityId: aliria,
      content: '左臂骨裂',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 1,
      validUntil: 9,
      supersededBy: null,
      sourceTurn: 1,
      sourceQuote: null,
      confidence: 'high',
    })
    insertFact(context, {
      entityId: aliria,
      content: '左臂已痊愈',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 9,
      validUntil: null,
      supersededBy: null,
      sourceTurn: 8,
      sourceQuote: null,
      confidence: 'high',
    })

    const markdown = renderSnapshotMarkdown(exportSnapshot(db, 1))

    expect(markdown).toContain('## 艾莉亚')
    expect(markdown).toContain('- 左臂骨裂（已失效）')
    expect(markdown).toContain('- 左臂已痊愈')
  })

  it('隔离的事实标注为隔离', () => {
    const aliria = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    insertFact(context, {
      entityId: aliria,
      content: '她其实是龙',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: false,
      validFrom: 1,
      validUntil: null,
      supersededBy: null,
      sourceTurn: 1,
      sourceQuote: '编造',
      confidence: 'low',
    })

    const markdown = renderSnapshotMarkdown(exportSnapshot(db, 1))

    expect(markdown).toContain('- 她其实是龙（隔离）')
  })
})
