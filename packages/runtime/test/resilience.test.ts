import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '../src/log/logger.js'
import { DEFAULT_BUDGET } from '@inkworld/core'
import {
  EchoProvider, InkWorld, ProviderError, type ModelResponse, type OpenSessionOptions, type Session,
} from '../src/index.js'

const sessions: Session[] = []
const dirs: string[] = []
const tiny = { total: 1, shares: DEFAULT_BUDGET.shares }

async function open(options: Partial<OpenSessionOptions> = {}) {
  const session = await InkWorld.open({
    path: ':memory:', provider: new EchoProvider(), retryDelayMs: 0, ...options,
  })
  sessions.push(session)
  return session
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function databasePath() {
  const dir = mkdtempSync(join(tmpdir(), 'inkworld-check-'))
  dirs.push(dir)
  return join(dir, 'test.db')
}

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.closeWhenIdle()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('回复提交与摘要分阶段等待', () => {
  it('原文落盘即可读取，下一轮仍等待本轮记忆处理完毕', async () => {
    const provider = new EchoProvider({ replies: ['先到达', '再离开'] })
    const complete = vi.spyOn(provider, 'complete')
    const extract = provider.summarizeAndExtract.bind(provider)
    const gate = deferred<void>()
    vi.spyOn(provider, 'summarizeAndExtract').mockImplementationOnce(async request => {
      await gate.promise
      return extract(request)
    })
    const s = await open({ provider, budget: tiny, timeoutMs: 3000 })
    const pending = s.startTurn('到城门')
    const next = s.turn('出去')
    let finished = false
    void pending.finished.then(() => { finished = true })
    try {
      const accepted = await pending.committed
      expect(accepted).toEqual({ seq: 2, reply: '先到达', replySource: 'provider', violations: [] })
      expect(s.database.isTransaction).toBe(false)
      expect(s.turns.range().items.map(row => row.content)).toEqual(['到城门', '先到达'])
      expect(s.export().summaries).toHaveLength(0)
      expect(finished).toBe(false)
      expect(complete).toHaveBeenCalledOnce()
    } finally {
      gate.resolve()
    }
    expect((await pending.finished).seq).toBe(2)
    expect((await next).reply).toBe('再离开')
    expect(complete).toHaveBeenCalledTimes(2)
    expect(s.export().summaries.length).toBeGreaterThan(0)
  })

  it('只交付最终一次检查后的回复。修改早期结果不影响存档或完整结果', async () => {
    const s = await open({ provider: new EchoProvider({ replies: ['枪一', '枪二'] }), maxRegenerations: 1 })
    s.lore.add({ content: '没有火器', hard: true, forbid: ['枪'] })
    const pending = s.startTurn('问')
    const accepted = await pending.committed
    expect(accepted.reply).toBe('枪二')
    accepted.violations[0]!.rule = '被外部改写'
    accepted.reply = '外部回复'
    const done = await pending.finished
    expect(done.violations[0]?.rule).toBe('没有火器')
    expect(done.reply).toBe('枪二')
    expect(done.usage.modelCalls).toBe(2)
    expect(s.turns.range().items.at(-1)?.content).toBe('枪二')
  })

  it('原文写入失败时两个阶段都拒绝，不泄漏未提交回复，队列可继续工作', async () => {
    const s = await open()
    s.database.exec(`CREATE TRIGGER fail BEFORE INSERT ON turns WHEN NEW.role='narrator'
      BEGIN SELECT RAISE(ABORT, '写入失败'); END`)
    const failure = s.startTurn('不能看到回复')
    await expect(failure.committed).rejects.toThrow('写入失败')
    await expect(failure.finished).rejects.toThrow('写入失败')
    expect(s.turns.range().total).toBe(0)
    s.database.exec('DROP TRIGGER fail')
    expect((await s.turn('重试')).seq).toBe(2)
  })

  it('生成取消和关闭后调用都走拒绝路径，抽取失败保留已提交的回复', async () => {
    const s = await open({ provider: new EchoProvider({ failExtraction: true }), budget: tiny })
    const cancelled = s.startTurn('取消', { signal: AbortSignal.abort() })
    await expect(cancelled.finished).rejects.toMatchObject({ code: 'TURN_ABORTED' })
    await expect(cancelled.committed).rejects.toMatchObject({ code: 'TURN_ABORTED' })
    const pending = s.startTurn('继续')
    expect((await pending.committed).seq).toBe(2)
    expect((await pending.finished).seq).toBe(2)
    expect(s.log.query({ type: 'warning' }).total).toBe(1)
    await s.closeWhenIdle()
    const closed = s.startTurn('关闭后')
    await expect(closed.committed).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
    await expect(closed.finished).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
  })

  it('可选压缩目标减少重复抽取，不删原文，非法比例阻止会话启动', async () => {
    for (const ratio of [0, -1, 1.01, NaN, Infinity]) {
      await expect(open({ compressionTargetRatio: ratio })).rejects.toThrow('compressionTargetRatio')
    }
    const run = async (compressionTargetRatio: number) => {
      const provider = new EchoProvider({ replies: Array(50).fill('Yes') })
      const extract = vi.spyOn(provider, 'summarizeAndExtract')
      const s = await open({ provider, budget: { total: 40, shares: DEFAULT_BUDGET.shares },
        compressionTargetRatio, summariesPerLevel: 100 })
      for (let i = 0; i < 50; i++) await s.turn('Go')
      expect(s.turns.range().total).toBe(100)
      const covered = extract.mock.calls.flatMap(([request]) => request.turns.map(row => row.seq))
      expect(covered).toEqual(Array.from({ length: covered.length }, (_, i) => i + 1))
      return extract.mock.calls.length
    }
    expect(await run(1)).toBe(40)
    expect(await run(0.5)).toBe(7)
  })
})

describe('写入完整性', () => {
  it('叙述行失败时玩家原文、进度及审计全部回滚，下一轮可以重试', async () => {
    const session = await open()
    session.database.exec(`CREATE TRIGGER fail BEFORE INSERT ON turns WHEN NEW.role='narrator'
      BEGIN SELECT RAISE(ABORT, '模拟磁盘错误'); END`)
    await expect(session.turn('第一次')).rejects.toThrow('模拟磁盘错误')
    expect(session.export().session.currentSeq).toBe(0)
    expect(session.turns.range().total).toBe(0)
    expect(session.log.changes().total).toBe(0)
    session.database.exec('DROP TRIGGER fail')
    expect((await session.turn('重试')).seq).toBe(2)
    expect(session.turns.range().items[0]?.content).toBe('重试')
  })

  it('抽取最后一步失败时不残留实体、事实和对应审计，原文仍可查', async () => {
    const session = await open({ budget: tiny })
    session.database.exec(`CREATE TRIGGER fail BEFORE INSERT ON summaries
      BEGIN SELECT RAISE(ABORT, '模拟摘要写入失败'); END`)
    await session.turn('走')
    expect(session.export()).toMatchObject({ facts: [], summaries: [], entities: [] })
    expect(session.log.changes({ actor: 'extractor' }).total).toBe(0)
    expect(session.turns.range().total).toBe(2)
    expect(session.log.query({ type: 'warning' }).total).toBe(1)
    expect(session.log.query({ type: 'extraction_completed' }).total).toBe(0)
    session.database.exec('DROP TRIGGER fail')
    await session.turn('回来')
    expect(session.export().summaries[0]?.coversFromSeq).toBe(1)
    expect(session.export().facts).toHaveLength(1)
  })

  it('日志事务整体回滚不会撤销原文与抽取结果', async () => {
    const session = await open({ budget: tiny })
    session.database.exec(`CREATE TRIGGER fail BEFORE INSERT ON log_events
      BEGIN SELECT RAISE(ROLLBACK, '日志不可用'); END`)
    await expect(session.turn('走')).resolves.toMatchObject({ seq: 2 })
    expect(session.turns.range().total).toBe(2)
    expect(session.export().summaries).toHaveLength(1)
    session.database.exec('DROP TRIGGER fail')
    expect((await session.turn('继续')).seq).toBe(4)
  })

  it('正常抽取与日志共用第二次提交，原文仍在第一次提交时可见', async () => {
    const session = await open({ budget: tiny })
    session.preview('走')
    const writes = vi.spyOn(session.database, 'exec')
    try {
      const result = await session.turn('走')
      expect(writes.mock.calls.filter(([sql]) => sql === 'COMMIT')).toHaveLength(2)
      expect(session.turns.range().total).toBe(2)
      expect(session.export().summaries).toHaveLength(1)
      expect(session.log.query({ type: 'extraction_completed' }).total).toBe(1)
      expect(Object.values(result.timings).every(t => t >= 0)).toBe(true)
    } finally {
      writes.mockRestore()
    }
  })

  it('日志引发隐式回滚时仅恢复一次抽取，不重发请求或保留半条日志', async () => {
    const provider = new EchoProvider()
    const complete = vi.spyOn(provider, 'complete')
    const extract = vi.spyOn(provider, 'summarizeAndExtract')
    const session = await open({ budget: tiny, provider })
    const log = vi.spyOn(Logger.prototype, 'record').mockImplementationOnce(() => {
      session.database.exec('ROLLBACK')
      return null
    })
    try {
      await expect(session.turn('渡河')).resolves.toMatchObject({ seq: 2 })
      expect(log).toHaveBeenCalledTimes(1)
      expect(complete).toHaveBeenCalledTimes(1)
      expect(extract).toHaveBeenCalledTimes(1)
      expect(session.turns.range().total).toBe(2)
      expect(session.export().summaries).toHaveLength(1)
      expect(session.export().facts).toHaveLength(1)
      expect(session.log.query().total).toBe(0)
      expect(session.database.isTransaction).toBe(false)
    } finally {
      log.mockRestore()
    }
    expect((await session.turn('继续')).seq).toBe(4)
    expect(session.export().summaries).toHaveLength(2)
  })

  it('回滚后有别的连接接手存档时，跳过已经过期的抽取', async () => {
    const path = databasePath()
    const session = await open({ path, budget: tiny })
    const other = await open({ path })
    const log = vi.spyOn(Logger.prototype, 'record').mockImplementationOnce(() => {
      session.database.exec('ROLLBACK')
      other.lore.add({ content: '别处的新设定' })
      return null
    })
    try {
      await expect(session.turn('钟响')).resolves.toMatchObject({ seq: 2 })
      expect(session.export().summaries).toHaveLength(0)
      expect(session.export().facts).toHaveLength(0)
      expect(session.log.query({ type: 'warning' }).total).toBe(1)
      expect(session.log.query({ type: 'extraction_completed' }).total).toBe(0)
      expect(session.preview('看').selected.some(item => item.content === '别处的新设定')).toBe(true)
    } finally {
      log.mockRestore()
    }
  })

  it.each([undefined, tiny])('宿主日志触发器修改记忆后不能沿用旧快照（预算 %j）', async budget => {
    const session = await open(budget ? { budget } : {})
    session.lore.add({ content: '门开着', always: true })
    session.database.exec(`CREATE TEMP TRIGGER update_scene AFTER INSERT ON log_events
      WHEN NEW.type = 'reply_committed' BEGIN UPDATE lore SET content = '门关了'; END`)
    expect(session.preview('看').selected.some(item => item.content === '门开着')).toBe(true)
    await session.turn('关门')
    const plan = session.preview('看')
    expect(plan.selected.some(item => item.content === '门关了')).toBe(true)
    expect(plan.selected.some(item => item.content === '门开着')).toBe(false)
  })

  it('临时日志触发器触发回滚后停止写入后续事件，原文、事实和摘要仍完整', async () => {
    const session = await open({ budget: tiny })
    session.database.exec(`CREATE TEMP TRIGGER stop_logging BEFORE INSERT ON log_events
      WHEN NEW.type = 'reply_committed' BEGIN SELECT RAISE(ROLLBACK, '日志磁盘故障'); END`)
    await expect(session.turn('走')).resolves.toMatchObject({ seq: 2 })
    expect(session.log.query().total).toBe(0)
    expect(session.turns.range().total).toBe(2)
    expect(session.export().facts).toHaveLength(1)
    expect(session.export().summaries).toHaveLength(1)
  })

  it('审计失败拒绝写入，更新约束失败不产生虚假历史', async () => {
    const session = await open()
    session.database.exec(`CREATE TRIGGER fail BEFORE INSERT ON memory_changes
      BEGIN SELECT RAISE(ABORT, '审计失败'); END`)
    expect(() => session.entities.add({ name: '甲', kind: 'person' })).toThrow('审计失败')
    expect(session.export().entities).toHaveLength(0)
    session.database.exec('DROP TRIGGER fail')
    const id = session.entities.add({ name: '甲', kind: 'person' })
    session.entities.add({ name: '乙', kind: 'person' })
    const before = session.log.changes().total
    expect(() => session.entities.update(id, { name: '乙' })).toThrow()
    expect(session.log.changes().total).toBe(before)
    expect(session.entities.get(id).name).toBe('甲')
  })

  it('宿主事务回滚后不命中临时状态', async () => {
    const session = await open()
    session.database.exec('BEGIN')
    session.lore.add({ content: '草稿设定' })
    expect(session.preview('看').selected).toHaveLength(1)
    await expect(session.turn('禁止')).rejects.toMatchObject({ code: 'TURN_IN_TRANSACTION' })
    session.database.exec('ROLLBACK')
    expect(session.preview('看').selected).toHaveLength(0)
  })

  it('重开 WAL 存档后保持全部原文和配置，落盘仍为 FULL', async () => {
    const path = databasePath()
    const first = await open({ path, budget: tiny })
    await first.turn('推门')
    const snapshot = first.export()
    expect(first.database.prepare('PRAGMA synchronous').get()?.synchronous).toBe(2)
    first.close()
    const second = await open({ path })
    expect(second.export()).toEqual(snapshot)
    await second.turn('出来')
    expect(second.export().summaries).toHaveLength(2)
  })
})

describe('排队、失效与取消', () => {
  it('按提交顺序排队，上一轮失败不会污染队列，可以排空后关闭', async () => {
    const provider = new EchoProvider({ failCompleteTimes: 1 })
    const session = await open({ provider, maxAttempts: 1 })
    const results = Promise.allSettled(['失败', '甲', '乙'].map(text => session.turn(text)))
    expect(() => session.close()).toThrow('closeWhenIdle')
    const drained = session.closeWhenIdle()
    await expect(session.turn('丙')).rejects.toMatchObject({ code: 'SESSION_CLOSED' })
    expect(await results).toMatchObject([
      { status: 'rejected' }, { value: { seq: 2 } }, { value: { seq: 4 } },
    ])
    await drained
    expect(session.database.isOpen).toBe(false)
    session.close()
  })

  it('两个句柄并发时拒绝旧上下文写入，重跑可看到新进度', async () => {
    const path = databasePath()
    const gate = deferred<ModelResponse>()
    const started = deferred<void>()
    const provider = new EchoProvider()
    vi.spyOn(provider, 'complete').mockImplementationOnce(() => {
      started.resolve()
      return gate.promise
    })
    const first = await open({ path, provider })
    const second = await open({ path })
    const slow = first.turn('先发后到')
    await started.promise
    await second.turn('另一个句柄')
    gate.resolve({ model: 'test', content: '迟到的结果', promptTokens: 1, completionTokens: 1 })
    await expect(slow).rejects.toMatchObject({ code: 'SESSION_CONFLICT' })
    expect(first.turns.range().total).toBe(2)
    expect((await first.turn('刷新')).seq).toBe(4)
    expect(second.preview('读回').selected.some(item => item.content === '刷新')).toBe(true)
  })

  it('命中缓存后仍检测同连接 SQL、其他连接和 SDK 更新', async () => {
    const path = databasePath()
    const a = await open({ path })
    const b = await open({ path })
    const id = a.lore.add({ content: '晴天' })
    expect(a.preview('看').selected[0]?.content).toBe('晴天')
    a.database.exec("UPDATE lore SET content='下雨'")
    expect(a.preview('看').selected[0]?.content).toBe('下雨')
    b.lore.update(id, { content: '雪天' })
    expect(a.preview('看').selected[0]?.content).toBe('雪天')
    a.lore.disable(id)
    expect(a.preview('看').selected).toEqual([])
  })

  it('超时后即便第三方 provider 迟到也不能写入', async () => {
    const provider = new EchoProvider()
    const gate = deferred<ModelResponse>()
    const request = vi.spyOn(provider, 'complete').mockReturnValueOnce(gate.promise)
    const session = await open({ provider, maxAttempts: 1 })
    await expect(session.turn('取消', { timeoutMs: 10 })).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT' })
    expect(request.mock.calls[0]?.[0].signal?.aborted).toBe(true)
    gate.resolve({ model: 'test', content: '迟到的结果', promptTokens: 1, completionTokens: 1 })
    expect((await session.turn('下一轮')).seq).toBe(2)
    expect(session.turns.range().items.map(turn => turn.content)).not.toContain('迟到的结果')
  })

  it('开始前或等待模型时可取消，取消不重试', async () => {
    const controller = new AbortController()
    const provider = new EchoProvider()
    const request = vi.spyOn(provider, 'complete').mockImplementation(() => {
      controller.abort()
      return new Promise(() => {})
    })
    const session = await open({ provider })
    await expect(session.turn('取消', { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'TURN_ABORTED' })
    await expect(session.turn('取消', { signal: controller.signal })).rejects.toMatchObject({ code: 'TURN_ABORTED' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(session.turns.range().total).toBe(0)
  })

  it('抽取阶段取消仍返回已经提交的回复，警告可查', async () => {
    const controller = new AbortController()
    const provider = new EchoProvider()
    vi.spyOn(provider, 'summarizeAndExtract').mockImplementation(() => {
      controller.abort()
      return new Promise(() => {})
    })
    const session = await open({ provider, budget: tiny })
    await expect(session.turn('取消', { signal: controller.signal })).resolves.toMatchObject({ seq: 2 })
    expect(session.log.query({ type: 'warning' }).total).toBe(1)
    expect(session.export().summaries).toEqual([])
  })

  it('永久错误不会被盲目重试，警告不记录 provider 异常原文', async () => {
    const provider = new EchoProvider()
    const request = vi.spyOn(provider, 'complete').mockRejectedValue(new ProviderError('sensitive', false, 401))
    const session = await open({ provider })
    await expect(session.turn('走')).rejects.toMatchObject({ status: 401 })
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(session.inspect(1))).not.toContain('sensitive')
  })
})

describe('独立备份与纠错', () => {
  it('在线备份与轮次串行，包含日志，可独立分叉，拒绝覆盖原存档和现有备份', async () => {
    const original = databasePath()
    const copy = databasePath()
    const session = await open({ path: original })
    await Promise.all([session.turn('分岔路'), session.backupTo(copy), session.turn('左转')])
    await expect(session.backupTo(original)).rejects.toMatchObject({ code: 'BACKUP_EXISTS' })
    await expect(session.backupTo(copy)).rejects.toMatchObject({ code: 'BACKUP_EXISTS' })
    const branch = await open({ path: copy })
    expect(branch.turns.range().total).toBe(2)
    expect(branch.log.changes().total).toBe(10)
    expect(branch.inspect(1).map(e => e.type)).toContain('model_called')
    await branch.turn('右转')
    expect(branch.turns.range().items[2]?.content).toBe('右转')
    expect(session.turns.range().items[2]?.content).toBe('左转')
  })

  it('可撤销最后一次文本纠错，新增审计，不改写历史', async () => {
    const session = await open()
    const entityId = session.entities.add({ name: '甲', kind: 'person' })
    const id = session.facts.add({ entityId, content: '旧' })
    session.facts.update(id, { content: '新' })
    const last = session.facts.history(id).items.at(-1)!
    session.log.revert(last.id, { actor: 'human' })
    expect(session.facts.get(id).content).toBe('旧')
    expect(session.facts.history(id).items.at(-1)).toMatchObject({
      before: '新', after: '旧', actor: 'human', reason: `撤销变更 #${last.id}`,
    })
    expect(() => session.log.revert(last.id)).toThrow('后续写入')
  })

  it('拒绝撤销插入、截断记录、现值已变和已有后续对话的纠错', async () => {
    const session = await open()
    const id = session.lore.add({ content: '雨'.repeat(5000) })
    const last = () => session.log.changes().items.at(-1)!.id
    expect(() => session.log.revert(last())).toThrow('仅支持撤销')
    session.lore.update(id, { content: '雪' })
    expect(() => session.log.revert(last())).toThrow('截断')
    session.lore.update(id, { content: '晴' })
    session.database.exec("UPDATE lore SET content='风'")
    expect(() => session.log.revert(last())).toThrow('现值')
    session.lore.update(id, { content: '雾' })
    const priorId = last()
    await session.turn('上路')
    expect(() => session.log.revert(priorId)).toThrow('后续写入')
    expect(session.lore.get(id).content).toBe('雾')
  })
})
