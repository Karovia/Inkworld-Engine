import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { listChanges } from '../src/storage/changes.js'
import { insertEntity } from '../src/storage/entities.js'
import { insertFact, updateFact } from '../src/storage/facts.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let sessionId: number
let context: WriteContext

function freshSession(database: DatabaseSync): number {
  database
    .prepare(
      `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
         summaries_per_level, log_level, current_seq, created_at)
       VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 0, '2026-08-20T00:00:00Z')`,
    )
    .run()
  const row = database.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return row.id
}

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'changes.db') })
  sessionId = freshSession(db)
  context = { db, sessionId, turnSeq: 10, actor: 'agent', reason: null, eventId: null }
})

function seedFact(): number {
  const entityId = insertEntity(context, {
    name: '艾莉亚',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
  })
  return insertFact(context, {
    entityId,
    content: '左臂骨裂',
    believedBy: null,
    keys: ['手臂'],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 10,
    validUntil: null,
    supersededBy: null,
    sourceTurn: 9,
    sourceQuote: '痛得皱起眉',
    confidence: 'high',
  })
}

describe('insert 的变更记录', () => {
  it('插入事实时逐字段记录，before 为 null', () => {
    const factId = seedFact()

    const changes = listChanges(db, sessionId, { table: 'facts', rowId: factId })

    expect(changes.total).toBeGreaterThan(5)
    expect(changes.items.every((change) => change.op === 'insert')).toBe(true)
    expect(changes.items.every((change) => change.before === null)).toBe(true)
    const contentChange = changes.items.find((change) => change.field === 'content')
    expect(contentChange?.after).toBe('左臂骨裂')
  })

  it('记录 actor 与 turnSeq', () => {
    const factId = seedFact()

    const changes = listChanges(db, sessionId, { table: 'facts', rowId: factId })

    expect(changes.items[0]?.actor).toBe('agent')
    expect(changes.items[0]?.turnSeq).toBe(10)
  })
})

describe('update 的变更记录（PRD §8.2 的核心用例）', () => {
  it('记录 before 与 after，还原「什么时候被改坏的」', () => {
    const factId = seedFact()

    updateFact(
      { ...context, turnSeq: 82, actor: 'extractor', reason: '第 81 句「不再痛了」' },
      factId,
      { content: '左臂已痊愈' },
    )
    updateFact({ ...context, turnSeq: 90, actor: 'human', reason: '手动纠错' }, factId, {
      content: '左臂骨裂',
    })

    const updates = listChanges(db, sessionId, {
      table: 'facts',
      rowId: factId,
      field: 'content',
      op: 'update',
    })

    expect(updates.items).toHaveLength(2)
    expect(updates.items[0]).toMatchObject({
      turnSeq: 82,
      before: '左臂骨裂',
      after: '左臂已痊愈',
      actor: 'extractor',
      reason: '第 81 句「不再痛了」',
    })
    expect(updates.items[1]).toMatchObject({
      turnSeq: 90,
      before: '左臂已痊愈',
      after: '左臂骨裂',
      actor: 'human',
    })
  })

  it('值没变的字段不记录变更', () => {
    const factId = seedFact()

    updateFact(context, factId, { content: '左臂骨裂' })

    const updates = listChanges(db, sessionId, { table: 'facts', rowId: factId, op: 'update' })
    expect(updates.items).toEqual([])
  })

  it('读不到现值时拒绝写入（fail-safe，不假设为空）', () => {
    expect(() => updateFact(context, 9999, { content: '凭空修改' })).toThrowError(
      /读不到|不存在/,
    )
  })

  it('actor 可按 human 过滤，便于分清病因', () => {
    const factId = seedFact()
    updateFact({ ...context, actor: 'extractor' }, factId, { content: 'A' })
    updateFact({ ...context, actor: 'human' }, factId, { content: 'B' })

    const humanOnly = listChanges(db, sessionId, { actor: 'human', op: 'update' })

    expect(humanOnly.items).toHaveLength(1)
    expect(humanOnly.items[0]?.after).toBe('B')
  })
})

describe('超长值的处理', () => {
  it('单字段超过 4096 字符时存摘要加哈希，不撑爆文件', () => {
    const entityId = insertEntity(context, {
      name: '长文',
      kind: 'concept',
      aliases: [],
      description: null,
      pinned: false,
    })
    const huge = 'x'.repeat(5000)

    const factId = insertFact(context, {
      entityId,
      content: huge,
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 10,
      validUntil: null,
      supersededBy: null,
      sourceTurn: null,
      sourceQuote: null,
      confidence: 'high',
    })

    const changes = listChanges(db, sessionId, { table: 'facts', rowId: factId, field: 'content' })
    const recorded = changes.items[0]?.after ?? ''

    expect(recorded.length).toBeLessThan(4200)
    expect(recorded).toContain('sha256:')
  })
})

describe('listChanges 的形状（全局约束）', () => {
  it('返回 items / total / page / pageSize', () => {
    seedFact()

    const result = listChanges(db, sessionId, {})

    expect(result).toHaveProperty('items')
    expect(result).toHaveProperty('total')
    expect(result).toHaveProperty('page')
    expect(result).toHaveProperty('pageSize')
  })

  it('分页生效，total 反映全量', () => {
    const factId = seedFact()
    for (let index = 0; index < 5; index += 1) {
      updateFact(context, factId, { content: `第 ${index} 版` })
    }

    const firstPage = listChanges(db, sessionId, { op: 'update', page: 1, pageSize: 2 })

    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.total).toBe(5)
  })
})
