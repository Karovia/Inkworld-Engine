import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { EVENT_TYPES, Logger } from '../src/log/logger.js'

let db: DatabaseSync

function seedSession(database: DatabaseSync, level: string): void {
  database
    .prepare(
      `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
         summaries_per_level, log_level, current_seq, created_at)
       VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, ?, 0, '2026-08-20T00:00:00Z')`,
    )
    .run(level)
}

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'log.db') })
  seedSession(db, 'summary')
})

function makeLogger(level: 'off' | 'summary' | 'full', fullRetentionTurns = 20): Logger {
  return new Logger({ db, sessionId: 1, level, fullRetentionTurns })
}

describe('事件类型契约', () => {
  it('覆盖 PRD §8.1 列出的 11 类事件', () => {
    expect([...EVENT_TYPES].sort()).toEqual(
      [
        'turn_started',
        'context_assembled',
        'model_called',
        'rule_checked',
        'regenerated',
        'reply_committed',
        'compression_triggered',
        'extraction_completed',
        'conflict_resolved',
        'memory_written',
        'warning',
      ].sort(),
    )
  })
})

describe('分档行为', () => {
  it('off 档不记任何事件', () => {
    const logger = makeLogger('off')

    logger.record(1, 'turn_started', { input: '走' })

    expect(logger.listTurn(1)).toEqual([])
  })

  it('summary 档剥掉 messages，但保留入选与被砍名单', () => {
    const logger = makeLogger('summary')

    logger.record(1, 'context_assembled', {
      selected: [{ id: 1 }],
      dropped: [{ id: 2 }],
      usage: { memory: { limit: 100, used: 50 } },
      messages: [{ role: 'system', content: 'x'.repeat(5000) }],
    })

    const payload = logger.listTurn(1)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeUndefined()
    expect(payload.selected).toEqual([{ id: 1 }])
    expect(payload.dropped).toEqual([{ id: 2 }])
    expect(payload.usage).toBeDefined()
  })

  it('full 档保留完整 messages', () => {
    const logger = makeLogger('full')

    logger.record(1, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: '走' }],
    })

    const payload = logger.listTurn(1)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toEqual([{ role: 'user', content: '走' }])
  })

  it('summary 档剥掉 model_called 的 prompt，但保留耗时与 token 统计', () => {
    const logger = makeLogger('summary')

    logger.record(1, 'model_called', {
      model: 'test',
      promptTokens: 120,
      completionTokens: 40,
      costUsd: 0.001,
      prompt: 'x'.repeat(9000),
    }, 812)

    const event = logger.listTurn(1)[0]
    const payload = event?.payload as Record<string, unknown>
    expect(payload.prompt).toBeUndefined()
    expect(payload.promptTokens).toBe(120)
    expect(payload.costUsd).toBe(0.001)
    expect(event?.durationMs).toBe(812)
  })

  it('memory_written 在 summary 档完整保留（信息价值除以体积最高）', () => {
    const logger = makeLogger('summary')
    const changes = Array.from({ length: 5 }, (_unused, index) => ({
      field: 'content',
      before: `旧${index}`,
      after: `新${index}`,
    }))

    logger.record(1, 'memory_written', { changes })

    const payload = logger.listTurn(1)[0]?.payload as { changes: unknown[] }
    expect(payload.changes).toHaveLength(5)
  })
})

describe('顺序与查询', () => {
  it('同一轮内按发生顺序返回', () => {
    const logger = makeLogger('summary')

    logger.record(3, 'turn_started', {})
    logger.record(3, 'context_assembled', { selected: [], dropped: [] })
    logger.record(3, 'reply_committed', {})

    expect(logger.listTurn(3).map((event) => event.type)).toEqual([
      'turn_started',
      'context_assembled',
      'reply_committed',
    ])
  })

  it('按类型过滤', () => {
    const logger = makeLogger('summary')
    logger.record(1, 'turn_started', {})
    logger.record(2, 'warning', { message: 'x' })

    const result = logger.query({ type: 'warning' })

    expect(result.items).toHaveLength(1)
    expect(result.total).toBe(1)
  })

  it('minDuration 过滤出慢事件，直接指到瓶颈', () => {
    const logger = makeLogger('summary')
    logger.record(1, 'model_called', {}, 200)
    logger.record(2, 'model_called', {}, 4200)

    const slow = logger.query({ minDurationMs: 3000 })

    expect(slow.items).toHaveLength(1)
    expect(slow.items[0]?.durationMs).toBe(4200)
  })

  it('返回 items / total / page / pageSize', () => {
    const logger = makeLogger('summary')
    logger.record(1, 'turn_started', {})

    expect(logger.query({})).toMatchObject({ page: 1 })
    expect(logger.query({})).toHaveProperty('pageSize')
    expect(logger.query({})).toHaveProperty('total')
  })
})

describe('降级（验收条款 9）', () => {
  it('写日志失败时不抛异常，不中断对局', () => {
    const logger = makeLogger('summary')
    db.exec('DROP TABLE log_events')

    expect(() => logger.record(1, 'turn_started', {})).not.toThrow()
  })

  it('写日志失败时 record 返回 null，调用方能判断', () => {
    const logger = makeLogger('summary')
    db.exec('DROP TABLE log_events')

    expect(logger.record(1, 'turn_started', {})).toBeNull()
  })

  it('warn 产出 warning 事件，含消息与细节', () => {
    const logger = makeLogger('summary')

    logger.warn(5, '抽取返回垃圾，本轮跳过抽取', { rawLength: 0 })

    const event = logger.listTurn(5)[0]
    expect(event?.type).toBe('warning')
    expect((event?.payload as { message: string }).message).toContain('跳过抽取')
  })

  it('off 档仍然记录 warning —— 降级不许静默', () => {
    const logger = makeLogger('off')

    logger.warn(5, '压缩失败，近场暂时超标', {})

    expect(logger.listTurn(5).map((event) => event.type)).toEqual(['warning'])
  })
})

describe('保留策略', () => {
  it('超出保留窗口的 full 载荷降级为 summary 形态', () => {
    const logger = makeLogger('full', 10)
    logger.record(1, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: 'x'.repeat(3000) }],
    })

    logger.pruneFullPayloads(100)

    const payload = logger.listTurn(1)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeUndefined()
    expect(payload.selected).toEqual([])
  })

  it('恰好落在保留窗口边界上的轮次不动（闭边界）', () => {
    const logger = makeLogger('full', 10)
    // boundary = 100 - 10 = 90；第 90 轮恰好等于 boundary，按「早于才算过期」应保留
    logger.record(90, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: '走' }],
    })

    logger.pruneFullPayloads(100)

    const payload = logger.listTurn(90)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeDefined()
  })

  it('保留窗口内的 full 载荷不动', () => {
    const logger = makeLogger('full', 10)
    logger.record(95, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: '走' }],
    })

    logger.pruneFullPayloads(100)

    const payload = logger.listTurn(95)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeDefined()
  })
})

describe('增量清理', () => {
  it('只写一次过期的两条大载荷，切换档位后仍能清理且不丢决策', () => {
    const full = makeLogger('full', 10)
    full.record(3, 'context_assembled', { messages: ['大段原文'], dropped: [{ id: 1 }] })
    full.record(3, 'model_called', { prompt: ['大段原文'], promptTokens: 4 })
    full.record(3, 'turn_started', { input: '走' })
    makeLogger('summary').record(3, 'model_called', { prompt: ['不保存'], promptTokens: 5 })
    const changes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n
    const before = changes()
    const reopened = makeLogger('off', 10)
    reopened.pruneFullPayloads(14)
    expect(changes() - before).toBe(2)
    reopened.pruneFullPayloads(200)
    expect(changes() - before).toBe(2)
    expect(reopened.listTurn(3).map(e => e.payload)).toEqual([
      { dropped: [{ id: 1 }] }, { promptTokens: 4 }, { input: '走' }, { promptTokens: 5 },
    ])
    full.record(2, 'model_called', { prompt: '迟到的日志' })
    reopened.pruneFullPayloads(201)
    expect(reopened.listTurn(2)[0]?.payload).toEqual({})
  })

  it('降级失败有警告；修复后可重试', () => {
    const logger = makeLogger('full')
    logger.record(1, 'model_called', { prompt: '原文' })
    db.exec("CREATE TRIGGER fail BEFORE UPDATE ON log_events BEGIN SELECT RAISE(ABORT, 'full'); END")
    logger.pruneFullPayloads(100)
    expect(logger.listTurn(100)[0]?.type).toBe('warning')
    db.exec('DROP TRIGGER fail')
    logger.pruneFullPayloads(101)
    expect(logger.listTurn(1)[0]?.payload).toEqual({})
  })
})
