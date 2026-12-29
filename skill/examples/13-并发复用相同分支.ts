// 同一用户、同一故事的回归测试。每个分支独立存档，只有相同的提问才共享生成。
import assert from 'node:assert/strict'
import { EchoProvider, InkWorld, ReplayCache, type Session } from '@inkworld/runtime'

const provider = new EchoProvider({ replies: ['蓝色'] })
const replayCache = new ReplayCache(provider, {
  coalesce: true,
  accept: reply => reply.trim() === '蓝色',
})
const branches: Session[] = []
try {
  for (let i = 0; i < 4; i++) {
    const branch = await InkWorld.open({ path: ':memory:', provider })
    branches.push(branch)
    branch.lore.add({ content: '旅人提着一盏蓝色的灯。', always: true })
  }
  // 先把所有副本准备好，再同时调用。单个 Session 内仍按顺序执行回合。
  const results = await Promise.allSettled(branches.map(s =>
    s.turn('灯是什么颜色？', { replayCache, timeoutMs: 5000 })))
  let requests = 0
  for (const result of results) {
    // 首个分支没有合规结果时，等待者收到 REPLAY_UNAVAILABLE。请勿自动批量重试。
    if (result.status === 'rejected') throw result.reason
    const { reply, violations, usage } = result.value
    assert.equal(violations.length, 0)
    assert.equal(reply, '蓝色')
    requests += usage.modelCalls
  }
  assert.equal(requests, 1)
  assert.equal(replayCache.stats().hits, 3)
  assert.ok(branches.every(s => s.turns.range().total === 2))
  console.log(replayCache.stats())
} finally {
  replayCache.clear()
  await Promise.all(branches.map(s => s.closeWhenIdle()))
}
