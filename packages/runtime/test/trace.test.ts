import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { DEFAULT_BUDGET, type ContextPlan, type DroppedItem } from '@inkworld/core'
import { decodeLogPayload, EchoProvider, InkWorld, SCHEMA_VERSION, type Session } from '../src/index.js'
import { encodeContext } from '../src/log/payload.js'

const context = 'context_assembled'
function plan(n: number): ContextPlan {
  const order = ['summary', 'turn', 'turn', 'fact', 'entity', 'relation', 'lore'] as const
  const buckets = ['summary', 'recent', 'recent', 'memory', 'memory', 'memory', 'lore'] as const
  const dropped = Array.from({ length: n }, (_, i): DroppedItem => ({
    source: order[i % order.length]!, id: i % 3 ? n - i : i + 1, tokenCount: i % 27,
    bucket: buckets[i % order.length]!, reason: 'budgetExceeded',
  }))
  return {
    atSeq: 501, mode: 'ensemble', viewpointEntityId: null, dropped,
    selected: [{
      source: 'entity', id: 1, content: '“星云” ⚓\n码头', matchedKeys: ['星云'],
      tokenCount: 5, position: 'atDepth', depth: 2, order: 0, believedByName: null,
      reason: 'always', bucket: 'memory',
    }],
    usage: {
      hardRules: { used: 0, limit: 0 }, memory: { used: 5, limit: 20 }, recent: { used: 0, limit: 40 },
      summary: { used: 0, limit: 12 }, lore: { used: 0, limit: 8 },
    },
    messages: [{ role: 'user', content: '点灯' }],
  }
}

const version = (db: DatabaseSync) =>
  Number(db.prepare("SELECT value FROM schema_meta WHERE key='schemaVersion'").get()?.value)
const raw = (db: DatabaseSync) => db.prepare(
  "SELECT payload FROM log_events WHERE type='context_assembled' ORDER BY id",
).all().map(x => x.payload as string)

async function fixture(run: (s: Session, dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'inkworld-trace-'))
  const s = await InkWorld.open({
    path: join(dir, 'original.db'), provider: new EchoProvider(), logLevel: 'full', fullRetentionTurns: 2,
    budget: { ...DEFAULT_BUDGET, total: 160 },
  })
  try {
    for (let i = 0; i < 100; i++) s.lore.add({ content: '港口旧事第' + i + '条', keys: ['港口'] })
    await run(s, dir)
  } finally {
    await s.closeWhenIdle()
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('不同代的上下文日志', () => {
  it.each([0, 31, 32, 63, 64, 800])('%i 项保持顺序、来源、id、token 数与原文', n => {
    const original = plan(n)
    for (const schema of [2, 3] as const) {
      const text = JSON.stringify(encodeContext(original, schema))
      expect(decodeLogPayload(context, text)).toEqual(original)
      if (n < 32) expect(text).toBe(JSON.stringify(original))
      if (schema === 2 && n >= 32) expect(text).toContain('inkworld.triples.1')
      if (schema === 3 && n >= 64) expect(text).toContain('inkworld.trace.1')
      expect(decodeLogPayload('reply_committed', text)).toEqual(JSON.parse(text))
    }
  })

  it('缺失、伪造、过大或损坏的记录明确报错', () => {
    const packed = (data: unknown) => JSON.stringify({ selected: null, dropped: { format: 'inkworld.trace.1', data } })
    const wrap = (value: unknown) => packed(deflateSync(JSON.stringify(value)).toString('base64'))
    for (const text of [
      packed(0), packed('a***'), packed(Buffer.from('bad').toString('base64')),
      wrap([{}, []]), wrap([[], [1, 2]]), wrap([[], [6, 12, 2]]),
      wrap([[], [0, -5, 12]]), wrap([[], [1, 1, -1]]), wrap([[], ['2', 3, 4]]),
      wrap([[], [1, Number.MAX_SAFE_INTEGER, 0, 1, 1, 0]]),
      packed(deflateSync(Buffer.alloc(4 * 1024 * 1024 + 1)).toString('base64')),
    ]) expect(() => decodeLogPayload(context, text)).toThrow(expect.objectContaining({ code: 'INVALID_LOG_PAYLOAD' }))
  })

  it('大于解压上限或带自定义桶的上下文仍可完整保留', () => {
    const original = plan(80)
    original.selected[0]!.content = '长'.repeat(1_420_000)
    const text = JSON.stringify(encodeContext(original))
    expect(text).toContain('inkworld.triples.1')
    expect(decodeLogPayload(context, text)).toEqual(original)
    original.dropped[0]!.bucket = 'hardRules'
    expect(encodeContext(original)).toBe(original)
  })

  it('完整保留窗口只剥离 messages。兼容副本展开多页诊断，原库保持原始字节', () => fixture(async (s, dir) => {
    const path = join(dir, 'v2.db')
    const plans: ContextPlan[] = []
    for (let i = 0; i < 19; i++) plans.push((await s.turn('港口' + i)).plan)
    const previous = raw(s.database)
    expect(previous.length).toBe(19)
    expect(previous.every(row => row.includes('inkworld.trace.1'))).toBe(true)
    const read = s.log.query({ type: context }).items.map(row => row.payload)
    // 三代 JSON 日志都用 null 表示无上限。其余字段逐项与本轮返回的计划比较。
    const expected = plans.map(({ messages, usage, ...rest }, i) => ({
      ...rest,
      usage: { ...usage, hardRules: { ...usage.hardRules, limit: null } },
      ...(i === 18 ? { messages } : {}),
    }))
    expect(read).toEqual(expected)
    await s.backupTo(path, { schemaVersion: 2 })
    expect(raw(s.database)).toEqual(previous)
    expect(version(s.database)).toBe(SCHEMA_VERSION)
    const old = new DatabaseSync(path, { readOnly: true })
    try {
      expect(version(old)).toBe(2)
      const texts = raw(old)
      expect(texts.every(row => row.includes('inkworld.triples.1'))).toBe(true)
      expect(texts.map(text => decodeLogPayload(context, text))).toEqual(expected)
      expect(old.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
      expect(old.prepare('PRAGMA foreign_key_check').get()).toBeUndefined()
    } finally {
      old.close()
    }
    const again = await InkWorld.open({ path, provider: new EchoProvider() })
    try {
      expect(version(again.database)).toBe(3)
      expect(again.log.query({ type: context }).items.map(row => row.payload)).toEqual(expected)
      expect((await again.turn('港口重开')).seq).toBe(40)
      expect(raw(again.database).at(-1)).toContain('inkworld.trace.1')
    } finally {
      await again.closeWhenIdle()
    }
  }))

  it('目标存在、非法版本、冲突触发器与损坏数据都不发布兼容副本，普通备份仍可使用', () => fixture(async (s, dir) => {
    const path = join(dir, 'out.db')
    await s.turn('港口')
    await expect(s.backupTo(path, { schemaVersion: 1 as never })).rejects.toMatchObject({ code: 'INVALID_BACKUP_VERSION' })
    s.database.exec("CREATE TRIGGER rejectEdit AFTER UPDATE ON log_events BEGIN SELECT RAISE(ABORT,'test'); END")
    await expect(s.backupTo(path, { schemaVersion: 2 })).rejects.toMatchObject({ code: 'BACKUP_TRIGGER' })
    expect(existsSync(path)).toBe(false)
    await s.backupTo(join(dir, 'normal.db'))
    s.database.exec('DROP TRIGGER rejectEdit')
    await expect(s.backupTo(join(dir, 'normal.db'), { schemaVersion: 2 })).rejects.toMatchObject({ code: 'BACKUP_EXISTS' })
    s.database.exec(`UPDATE log_events SET payload=json_set(payload,'$.dropped.data','bad') WHERE type='context_assembled'`)
    await expect(s.backupTo(path, { schemaVersion: 2 })).rejects.toMatchObject({ code: 'INVALID_LOG_PAYLOAD' })
    expect(existsSync(path)).toBe(false)
    expect(readdirSync(dir).some(f => f.startsWith('.inkworld-backup-'))).toBe(false)
  }))
})
