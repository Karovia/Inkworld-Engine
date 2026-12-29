// 同一位玩家在同一个故事里尝试两条路。旧文相同，新剧情需要分别生成。
import assert from 'node:assert/strict'
import { countTokens, DEFAULT_BUDGET } from '@inkworld/core'
import { EchoProvider, ExtractionCache, InkWorld, type Session } from '@inkworld/runtime'

const past = '港口的守卫举起了蓝色的灯。'.repeat(4)
const sharedReply = '天亮了。'
const provider = new EchoProvider({ replies: [sharedReply, sharedReply, '登船。', '离港。'] })
const extractionCache = new ExtractionCache(provider, {
  // 此处知道两个测试分支应该压缩哪一段。真实应用按自己的内容规范检查。
  accept: (result, request) =>
    request.turns[0]?.content === past && result.summary?.content.includes('蓝色') === true,
})
// 让第一轮恰好填满近期对话预算，第二轮只需要总结共同的首句。
const budget = { ...DEFAULT_BUDGET, total: 2 * (countTokens(past) + countTokens(sharedReply)) }
const branches: Session[] = []
try {
  for (let i = 0; i < 2; i++) {
    const s = await InkWorld.open({ path: ':memory:', budget, provider })
    branches.push(s)
    await s.turn(past)
  }
  // 两个分支都不设置 replayCache。每轮仍然请求新的正文。
  const left = await branches[0]!.turn('上船', { extractionCache })
  const right = await branches[1]!.turn('回家', { extractionCache })
  assert.deepEqual([left.reply, right.reply], ['登船。', '离港。'])
  assert.deepEqual([left.replySource, right.replySource], ['provider', 'provider'])
  assert.deepEqual([left.extractionSource, right.extractionSource], ['provider', 'cache'])
  assert.equal(extractionCache.stats().hits, 1)
  assert.deepEqual(branches[0]!.export().summaries, branches[1]!.export().summaries)
  console.log(left.reply, right.reply, extractionCache.stats())
} finally {
  extractionCache.clear()
  await Promise.all(branches.map(s => s.closeWhenIdle()))
}
