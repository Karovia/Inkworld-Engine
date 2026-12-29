// 在自动回归测试里，用同一份已知答案校验两条独立分支。无需网络。
import assert from 'node:assert/strict'
import { EchoProvider, InkWorld, ReplayCache } from '@inkworld/runtime'

const provider = new EchoProvider({ replies: ['铁匠', '王子'] })
const replayCache = new ReplayCache(provider, {
  capacity: 8, ttlMs: 60_000, maxBytes: 4096,
  // 这个固定测试知道两种答案。生产环境可改为检查经过审批的文本或动作。
  accept: (reply, messages) => {
    const hasBelief = messages.some(m =>
      m.role === 'system' && m.content.split('\n').includes('守卫认为：旅人是铁匠'),
    )
    return reply === (hasBelief ? '铁匠' : '王子')
  },
})

async function run(person: 'guard' | 'traveller') {
  const s = await InkWorld.open({ path: ':memory:', provider })
  try {
    const guard = s.entities.add({ name: '守卫', kind: 'person' })
    const traveller = s.entities.add({ name: '旅人', kind: 'person' })
    s.facts.add({ entityId: traveller, content: '旅人是王子', keys: ['身份'] })
    s.facts.add({ entityId: traveller, content: '旅人是铁匠', keys: ['身份'], believedBy: guard })
    const result = await s.turn('旅人的身份是什么？', {
      viewpointEntityId: person === 'guard' ? guard : traveller, replayCache,
    })
    assert.equal(result.violations.length, 0)
    return result
  } finally {
    await s.closeWhenIdle()
  }
}
try {
  const initial = await run('guard')
  const copy = await run('guard')
  const changed = await run('traveller')
  assert.equal(initial.replySource, 'provider')
  assert.equal(initial.reply, '铁匠')
  assert.equal(copy.replySource, 'replay')
  assert.equal(copy.reply, initial.reply)
  assert.equal(copy.usage.modelCalls, 0)
  assert.equal(copy.usage.cacheHitRate, null)
  assert.equal(changed.replySource, 'provider')
  assert.equal(changed.reply, '王子')
  console.log(replayCache.stats())
} finally {
  replayCache.clear()
}
