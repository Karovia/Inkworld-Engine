// Verify actual reads and writes with a built SDK 0.2.x or 0.3.x, in a new temporary directory.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DatabaseSync } from 'node:sqlite'

const { values } = parseArgs({ options: {
  previous: { type: 'string' }, current: { type: 'string', default: 'packages/runtime/dist/index.js' },
} })
assert(values.previous, 'Pass --previous /path/to/the/older/runtime/dist/index.js')
const load = path => import(pathToFileURL(resolve(path)))
const prior = await load(values.previous)
const now = await load(values.current)
assert.equal(prior.SCHEMA_VERSION, 2)
assert.equal(now.SCHEMA_VERSION, 3)
const folder = mkdtempSync(join(tmpdir(), 'inkworld-roundtrip-'))
const path = name => join(folder, name + '.db')
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sessions = new Set()
const open = async (api, file) => {
  const s = await api.InkWorld.open({
    provider: new api.EchoProvider(), path: path(file), logLevel: 'full',
    budget: { total: 160, shares: { recent: 0.5, memory: 0.25, summary: 0.15, lore: 0.1 } },
  })
  sessions.add(s)
  return s
}
function inspect(s) {
  const { schemaVersion, ...data } = s.export()
  const db = s.database
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
  assert.equal(Number(db.prepare("SELECT value FROM schema_meta WHERE key='schemaVersion'").get().value), schemaVersion)
  const logs = s.log.query({ pageSize: 500 })
  assert.equal(logs.total, logs.items.length)
  const audit = db.prepare('SELECT * FROM memory_changes ORDER BY id').all()
  for (const e of logs.items.filter(e => e.type === 'context_assembled')) {
    assert.ok(Array.isArray(e.payload.dropped) && Array.isArray(e.payload.selected))
  }
  return { turns: data.turns.length, events: logs.total, auditRows: audit.length,
    state: digest(data), history: digest(logs.items), audit: digest(audit) }
}

try {
  const original = await open(now, 'source')
  // Use a small new save with enough matching lore entries to force the packed format.
  for (let i = 0; i < 120; i++) original.lore.add({
    content: '港口的旧码头' + i + '，每晚十时会重新点亮灯塔。', keys: ['港口'],
  })
  for (let i = 0; i < 18; i++) await original.turn('港口 ' + i)
  const raw = original.database.prepare("SELECT payload FROM log_events WHERE type='context_assembled'").all()
  const packed = raw.filter(x => JSON.parse(x.payload)?.dropped?.format === 'inkworld.trace.1').length
  assert.equal(packed, 18)
  const before = inspect(original)
  await original.backupTo(path('compat'), { schemaVersion: 2 })
  const copy = new DatabaseSync(path('compat'), { readOnly: true })
  try {
    assert.equal(copy.prepare("SELECT count(*) n FROM log_events WHERE instr(payload, 'inkworld.trace.1') > 0").get().n, 0)
  } finally {
    copy.close()
  }
  const legacy = await open(prior, 'compat')
  assert.deepEqual(inspect(legacy), before)
  await legacy.turn('港口旧版续写')
  const after = inspect(legacy)
  await legacy.closeWhenIdle()
  sessions.delete(legacy)
  const upgraded = await open(now, 'compat')
  assert.deepEqual(inspect(upgraded), after)
  await upgraded.turn('港口新版续写')
  const continued = inspect(upgraded)
  assert.equal(continued.turns, before.turns + 4)
  assert.deepEqual(inspect(original), before)
  console.log(JSON.stringify({
    node: process.version, schema: [3, 2, 3], packed, before, after, continued,
    originalUnchanged: true, checkpointsMatched: true,
  }, null, 2))
} finally {
  await Promise.all(Array.from(sessions, s => s.closeWhenIdle()))
  rmSync(folder, { recursive: true, force: true })
}
