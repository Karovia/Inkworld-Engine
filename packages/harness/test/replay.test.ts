import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { EchoProvider, InkWorld, type Session } from '@inkworld/runtime'
import { replayFromLog } from '../src/replay.js'

let session: Session

beforeEach(async () => {
  session = await InkWorld.open({
    path: join(mkdtempSync(join(tmpdir(), 'inkworld-harness-')), 'replay.db'),
    title: '回放测试',
    provider: new EchoProvider({ replies: ['第一句回放回复。', '第二句回放回复。'] }),
    retryDelayMs: 0,
    logLevel: 'full',
  })
})

describe('录制回放（验收条款 7）', () => {
  it('full 档日志可完整重放一局：每轮 prompt 与回复都能从日志还原', async () => {
    await session.turn('第一句输入')
    await session.turn('第二句输入')

    const records = replayFromLog(session.database, session.id)

    expect(records.map((record) => record.reply)).toEqual([
      '第一句回放回复。',
      '第二句回放回复。',
    ])
    for (const record of records) {
      // prompt 必须完整在场，否则无法重放
      expect(record.prompt.length).toBeGreaterThan(0)
      expect(record.prompt.at(-1)?.role).toBe('user')
    }
  })

  it('重放后的 facts 内容与原局一致', async () => {
    await session.turn('第一句输入')

    const records = replayFromLog(session.database, session.id)

    // 用录制到的回复序列开一局新会话重放
    const replayed = await InkWorld.open({
      path: join(mkdtempSync(join(tmpdir(), 'inkworld-harness-')), 'replay2.db'),
      title: '重放局',
      provider: new EchoProvider({ replies: records.map((record) => record.reply) }),
      retryDelayMs: 0,
      logLevel: 'full',
    })
    for (const record of records) {
      const input = record.prompt.at(-1)?.content ?? ''
      await replayed.turn(input)
    }

    const factsOf = (target: Session): { content: string }[] =>
      target.database
        .prepare('SELECT content FROM facts WHERE session_id = ? ORDER BY id')
        .all(target.id) as { content: string }[]
    expect(factsOf(replayed)).toEqual(factsOf(session))
  })

  it('summary 档日志因缺少 prompt 无法重放，回放函数明确报错而非静默产出错误结果', async () => {
    const summarySession = await InkWorld.open({
      path: join(mkdtempSync(join(tmpdir(), 'inkworld-harness-')), 'summary.db'),
      title: 'summary 档',
      provider: new EchoProvider(),
      retryDelayMs: 0,
      logLevel: 'summary',
    })
    await summarySession.turn('随便说说')

    expect(() => replayFromLog(summarySession.database, summarySession.id)).toThrowError(
      /summary 档|无法重放/,
    )
  })
})
