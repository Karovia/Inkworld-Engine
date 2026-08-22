import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { insertEntity, readEntity, updateEntity } from '../src/storage/entities.js'
import { insertFact, readFact } from '../src/storage/facts.js'
import { loadSessionState } from '../src/storage/turns.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let context: WriteContext

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'storage.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 7, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 7, actor: 'agent', reason: null, eventId: null }
})

describe('往返一致性', () => {
  it('实体写入后读出完全一致', () => {
    const id = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: ['她', '红发女人'],
      description: '左手有旧伤',
      pinned: true,
    })

    expect(readEntity(context, id)).toEqual({
      id,
      name: '艾莉亚',
      kind: 'person',
      aliases: ['她', '红发女人'],
      description: '左手有旧伤',
      pinned: true,
    })
  })

  it('事实的布尔与数组字段往返不失真', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    const factId = insertFact(context, {
      entityId,
      content: '左臂骨裂',
      believedBy: null,
      keys: ['手臂', '伤'],
      always: true,
      position: 'atDepth',
      depth: 2,
      order: 42,
      enabled: false,
      validFrom: 3,
      validUntil: 9,
      supersededBy: null,
      sourceTurn: 2,
      sourceQuote: '皱起眉',
      confidence: 'low',
    })

    const fact = readFact(context, factId)

    expect(fact.keys).toEqual(['手臂', '伤'])
    expect(fact.always).toBe(true)
    expect(fact.enabled).toBe(false)
    expect(fact.order).toBe(42)
    expect(fact.validUntil).toBe(9)
    expect(fact.confidence).toBe('low')
  })
})

describe('枚举校验（验收条款 11）', () => {
  it('非法 kind 的报错列出全部合法值', () => {
    expect(() =>
      insertEntity(context, {
        name: 'x',
        kind: 'character' as never,
        aliases: [],
        description: null,
        pinned: false,
      }),
    ).toThrowError(/person.*place.*item.*org.*concept/s)
  })

  it('非法 position 的报错列出全部合法值', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })

    expect(() =>
      insertFact(context, {
        entityId,
        content: 'x',
        believedBy: null,
        keys: [],
        always: false,
        position: 'top' as never,
        depth: null,
        order: 100,
        enabled: true,
        validFrom: 0,
        validUntil: null,
        supersededBy: null,
        sourceTurn: null,
        sourceQuote: null,
        confidence: 'high',
      }),
    ).toThrowError(/systemTop.*afterCharacter.*beforeSummary.*atDepth/s)
  })
})

describe('loadSessionState', () => {
  it('装载出的状态可直接喂给内核', () => {
    insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })

    const state = loadSessionState(db, 1)

    expect(state.currentSeq).toBe(7)
    expect(state.entities).toHaveLength(1)
    expect(state.facts).toEqual([])
    expect(state.turns).toEqual([])
  })

  it('装载的事实与 readFact 逐字段一致（映射不串位）', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    const factId = insertFact(context, {
      entityId,
      content: '左臂骨裂',
      believedBy: null,
      keys: ['手臂'],
      always: true,
      position: 'atDepth',
      depth: 2,
      order: 42,
      enabled: true,
      validFrom: 3,
      validUntil: 9,
      supersededBy: null,
      sourceTurn: 2,
      sourceQuote: '皱起眉',
      confidence: 'low',
    })

    const state = loadSessionState(db, 1)

    // readFact 已被往返测试钉死，用它作基准比对整份装载映射
    expect(state.facts).toEqual([readFact(context, factId)])
  })
})
