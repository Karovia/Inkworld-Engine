import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import type { WriteContext } from '../src/storage/changes.js'
import { loadLoreFile, parseLoreMarkdown } from '../src/session/lore-loader.js'
import { readLore } from '../src/storage/lore.js'

let db: DatabaseSync
let context: WriteContext

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'lore.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 0, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 0, actor: 'human', reason: '载入规则文件', eventId: null }
})

const sample = `# 雨季港城

## 铁律
- 本世界没有火器 <!-- forbid: 枪, 手枪, 子弹 -->
- 主角不会死 <!-- forbid: 你死了 -->

## 背景设定
- 故事发生在雨季的港城
- 教会掌握着唯一的印刷术 <!-- keys: 教会, 印刷 -->
`

describe('parseLoreMarkdown', () => {
  it('铁律段的条目 hard 为 true 并解析 forbid', () => {
    const entries = parseLoreMarkdown(sample)
    const rule = entries.find((entry) => entry.content === '本世界没有火器')

    expect(rule?.hard).toBe(true)
    expect(rule?.forbid).toEqual(['枪', '手枪', '子弹'])
  })

  it('背景设定段的条目 hard 为 false 且 forbid 为空', () => {
    const entries = parseLoreMarkdown(sample)
    const lore = entries.find((entry) => entry.content === '故事发生在雨季的港城')

    expect(lore?.hard).toBe(false)
    expect(lore?.forbid).toEqual([])
  })

  it('解析 keys 注释', () => {
    const entries = parseLoreMarkdown(sample)
    const lore = entries.find((entry) => entry.content === '教会掌握着唯一的印刷术')

    expect(lore?.keys).toEqual(['教会', '印刷'])
  })

  it('注释不进入 content', () => {
    const entries = parseLoreMarkdown(sample)

    for (const entry of entries) {
      expect(entry.content).not.toContain('<!--')
      expect(entry.content).not.toContain('forbid:')
    }
  })

  it('铁律缺 forbid 时报错，并给出修法示例', () => {
    const bad = `## 铁律\n- 本世界没有火器\n`

    expect(() => parseLoreMarkdown(bad)).toThrowError(/forbid/)
    expect(() => parseLoreMarkdown(bad)).toThrowError(/本世界没有火器/)
  })

  it('未知二级标题按背景设定处理，不报错', () => {
    const entries = parseLoreMarkdown(`## 随手记\n- 港城常年多雨\n`)

    expect(entries).toEqual([
      { content: '港城常年多雨', hard: false, forbid: [], keys: [] },
    ])
  })

  it('空文件返回空数组', () => {
    expect(parseLoreMarkdown('')).toEqual([])
  })

  it('忽略非列表行（标题、空行、说明文字）', () => {
    const entries = parseLoreMarkdown(`# 标题\n\n随便一句说明。\n\n## 铁律\n- 不死 <!-- forbid: 死 -->\n`)

    expect(entries).toHaveLength(1)
  })
})

describe('loadLoreFile（集成）', () => {
  it('载入示例文件：条数与 hard 分布正确，forbid/keys 落库', () => {
    const fixture = join(import.meta.dirname, 'fixtures', '世界观.md')
    const loaded = loadLoreFile(context, fixture)

    expect(loaded).toBe(4)

    const hard = readLore(context, 1)
    expect(hard.hard).toBe(true)
    expect(hard.forbid).toEqual(['枪', '手枪', '步枪', '子弹', '开火', '射击'])

    const soft = readLore(context, 3)
    expect(soft.hard).toBe(false)

    const withKeys = readLore(context, 4)
    expect(withKeys.keys).toEqual(['教会', '印刷', '书'])
  })

  it('铁律缺 forbid 的文件在载入时被拒绝，一条都不落库', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'bad.md')
    writeFileSync(path, '# 坏文件\n\n## 铁律\n- 本世界没有火器\n')

    expect(() => loadLoreFile(context, path)).toThrowError(/forbid/)
  })
})
