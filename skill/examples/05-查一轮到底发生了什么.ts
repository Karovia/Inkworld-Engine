/**
 * 演示：轮次日志——排查「AI 怎么忘了」的第一现场。inspect(seq) 给出该轮完整事件流，
 * context_assembled 里能看见入选清单与被砍名单（dropped），绝不静默截断。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '日志演示.db'),
  title: '日志演示',
  provider: new EchoProvider(),
})

session.lore.add({
  content: '故事发生在雨季的港城',
  hard: false,
  forbid: [],
  keys: [],
  always: true,
  position: 'systemTop',
  depth: null,
  order: 10,
  enabled: true,
})

const result = await session.turn('我推开门')

// 第 1 句（玩家轮）发生了什么
const events = session.inspect(1)
console.log('第 1 句的事件流：', events.map((event) => event.type))

// 全局搜警告
const warnings = session.log.query({ type: 'warning' })
console.log('警告数：', warnings.total)

// 组装清单本身也随结果返回：入选了什么、砍了什么
console.log('入选条目：', result.plan.selected.map((item) => item.source).join('、'))
console.log('被砍条目：', result.plan.dropped.length)
console.log('各桶用量：', JSON.stringify(result.plan.usage))

session.close()
rmSync(dir, { recursive: true, force: true })
