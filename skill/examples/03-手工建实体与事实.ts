/**
 * 演示：手工建实体（含别名与钉住）、事实与关系。aliases 承担关键词命中——
 * 「她」「红发女人」「艾莉亚」指同一个人；pinned 实体的设定每轮必给。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '实体演示.db'),
  title: '实体演示',
  provider: new EchoProvider(),
})

const aliria = session.entities.add({
  name: '艾莉亚',
  kind: 'person',
  aliases: ['她', '红发女人'],
  description: '红发，左手有旧伤',
  pinned: true,
})
const player = session.entities.add({ name: '旅人', kind: 'person' })

session.facts.add({
  entityId: aliria,
  content: '左臂骨裂',
  believedBy: null,
  keys: ['手臂', '伤'],
  always: false,
  position: 'atDepth',
  depth: 2,
  order: 100,
  enabled: true,
  validFrom: 0,
  validUntil: null,
  supersededBy: null,
  sourceTurn: null,
  sourceQuote: null,
  confidence: 'high',
})

session.relations.add({
  fromEntityId: aliria,
  toEntityId: player,
  kind: 'trusts',
  content: '把你当唯一可信的人',
  believedBy: null,
  keys: [],
  always: false,
  position: 'atDepth',
  depth: 2,
  order: 100,
  enabled: true,
  validFrom: 0,
  validUntil: null,
  supersededBy: null,
  sourceTurn: null,
  sourceQuote: null,
  confidence: 'high',
})

// 提到别名「红发女人」也能召回关于艾莉亚的事实
const result = await session.turn('那个红发女人去哪了')
const recalled = result.plan.selected.map((item) => `${item.source}#${item.id}`)
console.log('本轮注入了：', recalled.join('、'))

session.close()
rmSync(dir, { recursive: true, force: true })
