// 这个示例也用作独立 SDK 安装后的冒烟测试。无需网络、密钥或真实存档。
import assert from 'node:assert/strict'
import { EchoProvider, InkWorld } from '@inkworld/runtime'

const session = await InkWorld.open({
  path: ':memory:',
  provider: new EchoProvider(),
  historyMode: 'chat',
})
try {
  const guard = session.entities.add({ name: '守卫', kind: 'person', aliases: ['看门人'] })
  const player = session.entities.add({ name: '旅人', kind: 'person' })
  session.facts.add({ entityId: player, content: '旅人是王子', keys: ['身份'] })
  session.facts.add({ entityId: player, content: '旅人是铁匠', keys: ['身份'], believedBy: guard })

  const input = '旅人的身份是什么？'
  const [branch, weather] = session.previewMany([input, '今天天气如何？'], { viewpointEntityId: guard })
  assert.ok(branch && weather)
  assert.equal(weather.selected.length, 0)
  const plan = session.preview(input, { viewpointEntityId: guard })
  assert.deepEqual(plan, branch)
  const other = session.preview(input, { viewpointEntityId: player })
  assert.deepEqual(plan.selected.map(item => item.content), ['旅人是王子', '旅人是铁匠'])
  assert.equal(other.selected.length, 1)
  assert.equal(session.turns.range().total, 0)
  const result = await session.turn(input, { viewpointEntityId: guard })
  assert.deepEqual(result.plan, plan)
  assert.equal(session.previewCacheStats().reusedForTurns, 1)
  console.log(plan.messages)
  console.log(session.previewCacheStats())
  console.log('InkWorld OK', result.seq, result.usage, result.timings)
} finally {
  await session.closeWhenIdle()
}
