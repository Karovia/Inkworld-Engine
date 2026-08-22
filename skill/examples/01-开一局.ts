/**
 * 演示：最小的一局——打开存档、跑一轮、拿到回复。EchoProvider 是确定性假模型，
 * 换成真实 provider（实现 complete 与 summarizeAndExtract 两个方法）即可接入真模型。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '我的故事.db'),
  title: '雨季港城',
  provider: new EchoProvider(),
})

const result = await session.turn('我推开酒馆的门')
console.log('第', result.seq, '句：', result.reply)
console.log('铁律违规：', result.violations.length === 0 ? '无' : result.violations)

session.close()
rmSync(dir, { recursive: true, force: true })
