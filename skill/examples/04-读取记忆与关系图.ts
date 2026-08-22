/**
 * 演示：读侧 API——事实列表、关系图（看板直接画）、时间线、原文回看。
 * 全部支持 validAt 按时间点回看：默认「现在」，传了就回到那个时刻。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld, exportSnapshot, renderSnapshotMarkdown } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '读取演示.db'),
  title: '读取演示',
  provider: new EchoProvider(),
})

const aliria = session.entities.add({ name: '艾莉亚', kind: 'person', aliases: ['红发女人'] })
const player = session.entities.add({ name: '旅人', kind: 'person' })

session.facts.add({
  entityId: aliria,
  content: '警惕：初见时对你存疑',
  believedBy: null,
  keys: ['警惕'],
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

const facts = session.facts.query({ entityId: aliria })
console.log('艾莉亚的当前事实：', facts.items.map((fact) => fact.content))

const graph = session.relations.graph({ entityId: aliria })
console.log('关系图节点：', graph.nodes.map((node) => node.name))
console.log('关系图边：', graph.edges.map((edge) => `${edge.kind}(${edge.from}→${edge.to})`))

const timeline = session.timeline({ entityId: aliria })
console.log('时间线：', timeline.items.map((entry) => `${entry.atSeq} ${entry.kind}`))

const turns = session.turns.range({ fromSeq: 1, toSeq: 10 })
console.log('原文回看：共', turns.total, '句')

// 全量快照导出（JSON，可提交进 git 做灾备）与人类可读版
const snapshot = exportSnapshot(session.database, session.id)
console.log('快照规模：实体', snapshot.entities.length, '事实', snapshot.facts.length)
const markdown = renderSnapshotMarkdown(snapshot)
console.log('Markdown 快照前两行：', markdown.split('\n').slice(0, 2))

session.close()
rmSync(dir, { recursive: true, force: true })
