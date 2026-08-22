import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { readLore } from '../src/storage/lore.js'
import { importSillyTavernLorebook } from '../src/session/import-sillytavern.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let context: WriteContext
let warnings: { turnSeq: number; message: string }[]

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'import.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 0, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 0, actor: 'agent', reason: null, eventId: null }
  warnings = []
})

const logger = {
  warn: (turnSeq: number, message: string): void => {
    warnings.push({ turnSeq, message })
  },
}

/** 独立世界书格式：entries 是以 uid 为键的对象 */
function standaloneBook(entries: Record<string, unknown>): unknown {
  return { entries }
}

describe('importSillyTavernLorebook', () => {
  it('导入的条目 keys 与 content 正确映射', () => {
    const loaded = importSillyTavernLorebook(
      context,
      standaloneBook({
        0: {
          uid: 0,
          key: ['教会', '印刷'],
          content: '教会掌握着唯一的印刷术',
          constant: false,
          disable: false,
          position: 0,
          order: 100,
        },
      }),
    )

    expect(loaded).toBe(1)
    const entry = readLore(context, 1)
    expect(entry.keys).toEqual(['教会', '印刷'])
    expect(entry.content).toBe('教会掌握着唯一的印刷术')
  })

  it('constant 为 true 的条目映射成 always', () => {
    importSillyTavernLorebook(
      context,
      standaloneBook({
        0: {
          uid: 0,
          key: [],
          content: '世界观总纲',
          constant: true,
          disable: false,
          position: 0,
          order: 10,
        },
      }),
    )

    expect(readLore(context, 1).always).toBe(true)
  })

  it('disable 为 true 的条目映射成 enabled=false', () => {
    importSillyTavernLorebook(
      context,
      standaloneBook({
        0: {
          uid: 0,
          key: [],
          content: '停用的设定',
          constant: false,
          disable: true,
          position: 0,
          order: 10,
        },
      }),
    )

    expect(readLore(context, 1).enabled).toBe(false)
  })

  it('position 为 4 的条目映射成 atDepth 并保留 depth', () => {
    importSillyTavernLorebook(
      context,
      standaloneBook({
        0: {
          uid: 0,
          key: [],
          content: '你左臂还伤着',
          constant: true,
          disable: false,
          position: 4,
          depth: 4,
          order: 5,
        },
      }),
    )

    const entry = readLore(context, 1)
    expect(entry.position).toBe('atDepth')
    expect(entry.depth).toBe(4)
  })

  it('position 的其余数值映射到 systemTop / afterCharacter / beforeSummary', () => {
    importSillyTavernLorebook(
      context,
      standaloneBook({
        0: { uid: 0, key: [], content: '最前', constant: true, disable: false, position: 0, order: 1 },
        1: { uid: 1, key: [], content: '角色后', constant: true, disable: false, position: 1, order: 2 },
        2: { uid: 2, key: [], content: '摘要区', constant: true, disable: false, position: 3, order: 3 },
      }),
    )

    expect(readLore(context, 1).position).toBe('systemTop')
    expect(readLore(context, 2).position).toBe('afterCharacter')
    expect(readLore(context, 3).position).toBe('beforeSummary')
  })

  it('未映射字段被丢弃，且丢弃种类通过 warning 报出', () => {
    const loaded = importSillyTavernLorebook(
      context,
      standaloneBook({
        0: {
          uid: 0,
          key: [],
          content: '带未映射字段',
          constant: false,
          disable: false,
          position: 0,
          order: 10,
          sticky: 3,
          probability: 50,
        },
      }),
      { logger, turnSeq: 7 },
    )

    expect(loaded).toBe(1)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.message).toContain('sticky')
    expect(warnings[0]?.message).toContain('probability')
    expect(warnings[0]?.turnSeq).toBe(7)
  })

  it('返回载入条数', () => {
    const loaded = importSillyTavernLorebook(
      context,
      standaloneBook({
        0: { uid: 0, key: [], content: '一', constant: true, disable: false, position: 0, order: 1 },
        1: { uid: 1, key: [], content: '二', constant: true, disable: false, position: 0, order: 2 },
        2: { uid: 2, key: [], content: '三', constant: true, disable: false, position: 0, order: 3 },
      }),
    )

    expect(loaded).toBe(3)
  })

  it('非法 JSON 结构报错且信息指出期望的结构', () => {
    expect(() => importSillyTavernLorebook(context, { totally: 'wrong' })).toThrowError(
      /entries|character_book/,
    )
    expect(() => importSillyTavernLorebook(context, 'not even an object')).toThrowError(
      /世界书/,
    )
  })
})
