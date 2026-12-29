// UI 可先读取已提交的原文。后续轮次仍会等待本轮摘要结束，避免读到半成品。
import assert from 'node:assert/strict'
import { compressionLimits, DEFAULT_BUDGET } from '@inkworld/core'
import { EchoProvider, InkWorld } from '@inkworld/runtime'

const budget = { total: 24, shares: DEFAULT_BUDGET.shares }
const compressionTargetRatio = 0.7
const { limit, target } = compressionLimits(budget, compressionTargetRatio)
assert.equal(limit, 12)
assert.equal(target, 8)
const session = await InkWorld.open({
  path: ':memory:',
  provider: new EchoProvider({ replies: ['蓝色'] }),
  budget, compressionTargetRatio,
})
try {
  const turn = session.startTurn('旅人把一盏蓝色的灯交给守卫。灯是什么颜色？')
  const accepted = await turn.committed
  assert.equal(session.turns.range().total, 2)
  // 重试次数用尽时仍可能带有违规项，交给应用审核后再展示。
  if (!accepted.violations.length) console.log(accepted.reply)

  const result = await turn.finished
  assert.equal(result.reply, accepted.reply)
  assert.equal(result.usage.modelCalls, 1)
  const summaries = session.export().summaries
  assert.equal(summaries.length, 1)
  console.log({ limit, target, summaries: summaries.length })
} finally {
  await session.closeWhenIdle()
}
