// 独立测量纯内核。固定世界，每条输入不同，默认逐条调用，--batch 比较整组分支；不含 SQLite 和 provider。
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: { root: { type: 'string', default: '.' }, batch: { type: 'boolean' } } })
const entry = pathToFileURL(join(resolve(values.root), 'packages/core/dist/index.js'))
const { assemble, assembleMany, countTokens, DEFAULT_BUDGET } = await import(entry)
const rows = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1))
const control = {
  enabled: true, position: 'atDepth', depth: 2, order: 100, keys: [], always: false,
}
const state = {
  currentSeq: 120,
  entities: rows(40, id => ({
    id, name: `旅人${id}号`, aliases: [`第${id}位客人`], kind: 'person',
    description: `第${id}位客人常在薄雾散去之前抵达石阶尽头的码头。`,
    pinned: id <= 3,
  })),
  facts: rows(480, id => ({
    ...control, id, entityId: (id - 1) % 40 + 1, content: `线索${id}：渡船在钟声响起后离港，银币藏在舱门的暗格中。`,
    keys: [`线索${id}号`], believedBy: null, validFrom: 1, validUntil: null,
    supersededBy: null, sourceTurn: 1, sourceQuote: null, confidence: 'high',
  })),
  lore: rows(10, id => ({
    ...control, id, always: true, position: 'systemTop', hard: id === 1, forbid: id === 1 ? ['枪'] : [],
    content: `港口公约第${id}条：码头的灯火只在夜间点亮，巡夜人必须在黎明前归还钥匙。`,
  })),
  turns: rows(120, seq => {
    const content = `第${seq}句：门外的风铃响了起来。`
    return { id: seq, seq, content, tokenCount: countTokens(content),
      role: seq % 2 ? 'player' : 'narrator', speaker: null }
  }),
  summaries: [], relations: [],
}
const config = {
  atSeq: 121, mode: 'ensemble', viewpointEntityId: null, budget: DEFAULT_BUDGET, scanDepth: 3,
}
const input = n => `调查记录 ${n}，第${n % 40 + 1}位客人什么时候离开？`
for (let i = 0; i < 5; i++) assemble(state, input(i), config)
const digest = createHash('sha256')
const times = []
const samples = 200
let selected = 0
if (values.batch) {
  // 基线没有批量 API。两端都一次性生成完整数组，构建索引、复制结果都在计时内。
  const inputs = Array.from({ length: samples }, (_, i) => input(i + 5))
  const start = performance.now()
  const plans = assembleMany ? assembleMany(state, inputs, config)
    : inputs.map(query => assemble(state, query, config))
  const totalMs = performance.now() - start
  for (const plan of plans) {
    selected += plan.selected.length
    digest.update(JSON.stringify(plan))
  }
  console.log(JSON.stringify({
    samples, selected, totalMs, api: assembleMany ? 'assembleMany' : 'map(assemble)',
    sha256: digest.digest('hex'),
  }, null, 2))
} else {
  for (let i = 0; i < samples; i++) {
    const text = input(i + 5)
    const t = performance.now()
    const plan = assemble(state, text, config)
    times.push(performance.now() - t)
    selected += plan.selected.length
    digest.update(JSON.stringify(plan))
  }
  times.sort((a, b) => a - b)
  console.log(JSON.stringify({
    samples, selected,
    totalMs: times.reduce((sum, t) => sum + t, 0),
    p50Ms: (times[99] + times[100]) / 2, p95Ms: times[189], sha256: digest.digest('hex'),
  }, null, 2))
}
