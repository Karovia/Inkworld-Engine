/**
 * 演示：导入 SillyTavern 世界书 JSON。能映射的字段（keys/content/constant/disable/
 * insertion_order/position）自动迁移，不消费的字段（sticky/probability 等）丢弃并警告。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld, importSillyTavernLorebook } from '../../packages/runtime/dist/index.js'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-example-'))
const session = await InkWorld.open({
  path: join(dir, '导入演示.db'),
  title: '导入演示',
  provider: new EchoProvider(),
})

const worldbook = {
  entries: [
    {
      uid: 0,
      key: ['教会', '印刷'],
      content: '教会掌握着唯一的印刷术',
      constant: false,
      disable: false,
      position: 0,
      order: 100,
    },
    {
      uid: 1,
      key: [],
      content: '你左臂还伤着',
      constant: true,
      disable: false,
      position: 4,
      depth: 4,
      order: 5,
      sticky: 3,
      probability: 80,
    },
  ],
}

const loaded = importSillyTavernLorebook(
  {
    db: session.database,
    sessionId: session.id,
    turnSeq: 0,
    actor: 'human',
    reason: '导入世界书',
    eventId: null,
  },
  worldbook,
  { logger: { warn: (seq, message) => console.log(`警告（第 ${seq} 句）：`, message) } },
)
console.log('载入条数：', loaded)

console.log('世界书条目 2：', session.lore.get(2))

session.close()
rmSync(dir, { recursive: true, force: true })
