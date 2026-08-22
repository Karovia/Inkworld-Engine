/**
 * 演示：撤销一次改错的写入。v1 没有 revert()：正确路径是 facts.history(id) 找到
 * 那次改动的 before 值，再用 facts.update() 写回去——变更历史永远可查，改错不致命。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '纠错演示.db'),
  title: '纠错演示',
  provider: new EchoProvider(),
})

const entityId = session.entities.add({ name: '艾莉亚', kind: 'person' })
const factId = session.facts.add({
  entityId,
  content: '左臂骨裂',
  believedBy: null,
  keys: ['手臂'],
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

// 模拟一次改错的写入（比如 agent 误改）
session.facts.update(factId, { content: '右臂骨裂' }, { actor: 'agent', reason: '一次误改' })
console.log('改错后：', session.facts.get(factId).content)

// 撤销路径：历史里找到那次改动的 before 值，写回去
const history = session.facts.history(factId)
const mistaken = history.items.find(
  (change) => change.field === 'content' && change.op === 'update' && change.reason === '一次误改',
)
if (mistaken?.before !== null && mistaken?.before !== undefined) {
  session.facts.update(factId, { content: mistaken.before }, { actor: 'human', reason: '撤销那次误改' })
}
console.log('撤销后：', session.facts.get(factId).content)

// 完整修改史：每次改动都有 before/after 与改动人，可审计
for (const change of session.facts.history(factId).items.filter((item) => item.op === 'update')) {
  console.log(`  ${change.actor} 在第 ${change.turnSeq} 句：${change.before} → ${change.after}`)
}

session.close()
rmSync(dir, { recursive: true, force: true })
