import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { insertEntity } from '../src/storage/entities.js'
import { insertFact, updateFact } from '../src/storage/facts.js'
import { insertRelation } from '../src/storage/relations.js'
import {
  factHistory,
  graphRelations,
  queryFacts,
  queryTimeline,
} from '../src/session/read-api.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let context: WriteContext
let aliria: number
let player: number

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'read.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 100, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 10, actor: 'agent', reason: null, eventId: null }
  aliria = insertEntity(context, {
    name: '艾莉亚',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
  })
  player = insertEntity(context, {
    name: '你',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
  })
})

function addFact(overrides: Record<string, unknown> = {}): number {
  return insertFact(context, {
    entityId: aliria,
    content: '左臂骨裂',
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
    sourceTurn: 9,
    sourceQuote: '皱起眉',
    confidence: 'high',
    ...overrides,
  } as never)
}

describe('queryFacts 的形状与分页（验收 13）', () => {
  it('返回 items / total / page / pageSize', () => {
    addFact()

    const result = queryFacts(db, 1, {})

    expect(result).toHaveProperty('items')
    expect(result).toHaveProperty('total')
    expect(result).toHaveProperty('page')
    expect(result).toHaveProperty('pageSize')
  })

  it('分页生效而 total 反映全量', () => {
    for (let index = 0; index < 5; index += 1) addFact({ content: `事实 ${index}` })

    const firstPage = queryFacts(db, 1, { page: 1, pageSize: 2 })

    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.total).toBe(5)
  })
})

describe('queryFacts 的 validAt（验收 14）', () => {
  it('默认只返回当下有效的事实', () => {
    addFact({ content: '仍然成立' })
    addFact({ content: '已失效', validFrom: 5, validUntil: 20 })

    const result = queryFacts(db, 1, {})

    expect(result.items.map((fact) => fact.content)).toEqual(['仍然成立'])
  })

  it('validAt 回到历史时点时返回当时有效的事实', () => {
    addFact({ content: '已失效', validFrom: 5, validUntil: 20 })

    const result = queryFacts(db, 1, { validAt: 10 })

    expect(result.items.map((fact) => fact.content)).toEqual(['已失效'])
  })

  it('validAt 早于 validFrom 时不返回（未来的事实不该出现在过去）', () => {
    addFact({ content: '后来才成立', validFrom: 50 })

    expect(queryFacts(db, 1, { validAt: 10 }).items).toEqual([])
  })

  it('validAt 边界与内核一致：validUntil 恰好等于时点算已失效', () => {
    addFact({ content: '恰好到点', validFrom: 5, validUntil: 20 })

    // validUntil === validAt：开区间右端，已失效 —— 与 filterVisible 的不对称同源
    expect(queryFacts(db, 1, { validAt: 20 }).items).toEqual([])
  })

  it('validAt 边界与内核一致：validFrom 恰好等于时点算已成立', () => {
    addFact({ content: '恰好成立', validFrom: 20, validUntil: null })

    // validFrom === validAt：已成立，要返回
    expect(queryFacts(db, 1, { validAt: 20 }).items.map((fact) => fact.content)).toEqual([
      '恰好成立',
    ])
  })

  it('includeSuperseded 为 true 时把失效条目一并返回，供看板画演变', () => {
    addFact({ content: '仍然成立' })
    addFact({ content: '已失效', validFrom: 5, validUntil: 20 })

    const result = queryFacts(db, 1, { includeSuperseded: true })

    expect(result.total).toBe(2)
  })

  it('按 entityId 过滤', () => {
    addFact({ entityId: aliria })
    addFact({ entityId: player, content: '你受了伤' })

    expect(queryFacts(db, 1, { entityId: player }).items.map((fact) => fact.content)).toEqual([
      '你受了伤',
    ])
  })

  it('按 believedBy 过滤，区分客观与主观', () => {
    addFact({ content: '你是王子', believedBy: null })
    addFact({ content: '你是铁匠', believedBy: aliria })

    const subjective = queryFacts(db, 1, { believedBy: aliria })

    expect(subjective.items.map((fact) => fact.content)).toEqual(['你是铁匠'])
  })
})

describe('graphRelations', () => {
  it('返回 nodes 与 edges，看板可直接画', () => {
    insertRelation(context, {
      fromEntityId: aliria,
      toEntityId: player,
      kind: 'trusts',
      content: '把你当唯一可信的人',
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
      sourceTurn: 9,
      sourceQuote: '皱起眉',
      confidence: 'high',
    })

    const graph = graphRelations(db, 1, {})

    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]).toMatchObject({ from: aliria, to: player, kind: 'trusts' })
    expect(graph.nodes.map((node) => node.id).sort()).toEqual([aliria, player].sort())
  })

  it('有关联实体与无关实体同场时，nodes 只含被引用到的', () => {
    insertEntity(context, {
      name: '无关的人',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    insertRelation(context, {
      fromEntityId: aliria,
      toEntityId: player,
      kind: 'trusts',
      content: '把你当唯一可信的人',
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
      sourceTurn: 9,
      sourceQuote: '皱起眉',
      confidence: 'high',
    })

    const graph = graphRelations(db, 1, {})

    // 无关的人在场但不被任何 edge 引用，不许进 nodes
    expect(graph.nodes.map((node) => node.id).sort()).toEqual([aliria, player].sort())
  })

  it('nodes 只含被 edges 引用到的实体', () => {
    insertEntity(context, {
      name: '无关的人',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })

    const graph = graphRelations(db, 1, {})

    expect(graph.nodes).toEqual([])
  })

  it('validAt 让关系图回到历史时点', () => {
    insertRelation(context, {
      fromEntityId: aliria,
      toEntityId: player,
      kind: 'trusts',
      content: '信任',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 5,
      validUntil: 40,
      supersededBy: null,
      sourceTurn: 4,
      sourceQuote: '',
      confidence: 'high',
    })

    expect(graphRelations(db, 1, { validAt: 10 }).edges).toHaveLength(1)
    expect(graphRelations(db, 1, { validAt: 60 }).edges).toHaveLength(0)
  })
})

describe('queryTimeline', () => {
  it('把事实与关系的成立与失效串成时间线', () => {
    addFact({ content: '她信任你', validFrom: 10, validUntil: 40 })
    addFact({ content: '她恨你', validFrom: 40 })

    const timeline = queryTimeline(db, 1, { entityId: aliria })

    expect(timeline.items.length).toBeGreaterThanOrEqual(2)
    expect(timeline.items.map((entry) => entry.atSeq)).toEqual(
      [...timeline.items.map((entry) => entry.atSeq)].sort((left, right) => left - right),
    )
  })
})

describe('factHistory（验收条款 8）', () => {
  it('还原任一条事实的完整变更史，含旧值与改动人', () => {
    const factId = addFact({ content: '左臂骨裂' })
    updateFact({ ...context, turnSeq: 82, actor: 'extractor', reason: '不再痛了' }, factId, {
      content: '左臂已痊愈',
    })
    updateFact({ ...context, turnSeq: 90, actor: 'human', reason: '手动纠错' }, factId, {
      content: '左臂骨裂',
    })

    const history = factHistory(db, 1, factId)
    const contentChanges = history.items.filter(
      (change) => change.field === 'content' && change.op === 'update',
    )

    expect(contentChanges).toHaveLength(2)
    expect(contentChanges[0]).toMatchObject({
      before: '左臂骨裂',
      after: '左臂已痊愈',
      actor: 'extractor',
    })
    expect(contentChanges[1]).toMatchObject({ actor: 'human' })
  })
})
