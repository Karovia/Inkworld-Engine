/**
 * 演示：把世界观写成 Markdown 规则文件载入。铁律（hard rule）必须带 forbid 禁则词，
 * 缺了会被拒绝载入——拦不住任何东西的铁律会让人误以为世界观受保护。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '规则演示.db'),
  title: '规则演示',
  provider: new EchoProvider(),
})

const lorePath = join(dir, '世界观.md')
writeFileSync(
  lorePath,
  [
    '# 雨季港城',
    '',
    '## 铁律',
    '- 本世界没有火器 <!-- forbid: 枪, 手枪, 步枪, 子弹, 开火, 射击 -->',
    '- 主角不会死 <!-- forbid: 你死了, 你的尸体 -->',
    '',
    '## 背景设定',
    '- 故事发生在雨季的港城，连下了四十天雨',
    '- 教会掌握着唯一的印刷术 <!-- keys: 教会, 印刷, 书 -->',
    '',
  ].join('\n'),
)

const loaded = session.lore.load(lorePath)
console.log('载入条数：', loaded)

// 反例：铁律缺 forbid 会被拒绝，报错自带修法
try {
  session.lore.add({
    content: '本世界没有魔法',
    hard: true,
    forbid: [],
    keys: [],
    always: true,
    position: 'systemTop',
    depth: null,
    order: 1,
    enabled: true,
  })
} catch (error) {
  console.log('被拒绝：', (error as Error).message.split('\n')[0])
}

// 铁律生效：违规回复会被拦下重生成
const result = await session.turn('我掏出一把枪')
console.log('违规数：', result.violations.length, '（铁律在拦）')

session.close()
rmSync(dir, { recursive: true, force: true })
