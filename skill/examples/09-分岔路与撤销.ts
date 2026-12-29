import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EchoProvider, InkWorld } from '@inkworld/runtime'

const dir = mkdtempSync(join(tmpdir(), 'inkworld-branch-'))
const original = await InkWorld.open({ path: join(dir, 'road.db'), provider: new EchoProvider() })
try {
  const id = original.lore.add({ content: '城门朝东' })
  original.lore.update(id, { content: '城门朝西' })
  const edit = original.log.changes({ table: 'lore', op: 'update' }).items[0]!
  original.log.revert(edit.id, { actor: 'human' })
  assert.equal(original.lore.get(id).content, '城门朝东')

  await original.turn('走到城门口')
  const path = join(dir, 'another-road.db')
  await original.backupTo(path)
  const branch = await InkWorld.open({ path, provider: new EchoProvider() })
  try {
    await Promise.all([original.turn('进城'), branch.turn('离开')])
    assert.equal(original.export().turns[2]?.content, '进城')
    assert.equal(branch.export().turns[2]?.content, '离开')
    console.log(original.export().turns[2], branch.export().turns[2])
  } finally {
    branch.close()
  }
} finally {
  original.close()
  rmSync(dir, { recursive: true, force: true })
}
