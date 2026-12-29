// Create a save with a real earlier runtime. Only work on temporary files.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, candidate: { type: 'string', default: '.' },
} })
assert(values.baseline, 'Use --baseline with a built checkout of the earlier engine.')
const load = dir => import(pathToFileURL(resolve(dir, 'packages/runtime/dist/index.js')))
const revision = dir => execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const source = await load(values.baseline)
const current = await load(values.candidate)
const commits = { baseline: revision(values.baseline), candidate: revision(values.candidate) }
const digest = obj => createHash('sha256').update(JSON.stringify(obj)).digest('hex')
const schema = db => Number(db.prepare("SELECT value FROM schema_meta WHERE key='schemaVersion'").get().value)

function inspect(api, session) {
  const db = session.database
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(db.prepare('PRAGMA foreign_key_check').get(), undefined)
  const { schemaVersion, ...state } = api.exportSnapshot(db, session.id)
  assert.equal(schemaVersion, schema(db))
  // Compare all original columns including event order, raw payloads and timestamps.
  const events = db.prepare(`
    SELECT id, session_id, turn_seq, sequence, type, payload, duration_ms, created_at
    FROM log_events ORDER BY id`).all()
  const audit = db.prepare('SELECT * FROM memory_changes ORDER BY id').all()
  assert.ok(audit.length >= state.turns.length && events.length >= state.turns.length)
  return {
    turns: state.turns.length, facts: state.facts.length, summaries: state.summaries.length,
    auditRows: audit.length, events: events.length,
    stateSha256: digest(state), auditSha256: digest(audit), logsSha256: digest(events),
  }
}

async function createSave(path) {
  const replies = Array.from({ length: 24 }, (_, i) => '答复 ' + i + '，雨从未停。')
  const seed = await source.InkWorld.open({
    path, provider: new source.EchoProvider({ replies }), logLevel: 'full', title: '城门与灯火',
    budget: { total: 48, shares: { recent: 0.5, memory: 0.25, summary: 0.15, lore: 0.1 } },
  })
  try {
    assert.equal(schema(seed.database), source.SCHEMA_VERSION)
    const guard = seed.entities.add({ name: '守卫', kind: 'person' })
    const guest = seed.entities.add({ name: '旅人', kind: 'person' })
    const fact = {
      entityId: guest, keys: ['身份'], believedBy: null, always: false, position: 'atDepth', depth: 2,
      order: 100, enabled: true, validFrom: 0, validUntil: null, supersededBy: null,
      sourceTurn: null, sourceQuote: null, confidence: 'high',
    }
    seed.facts.add({ ...fact, content: '旅人是王子' })
    seed.facts.add({ ...fact, content: '旅人是铁匠', believedBy: guard })
    for (let i = 1; i <= 24; i++) await seed.turn('经过城门的旅人把铜灯放在第' + i + '块青石上。')
    const snapshot = inspect(source, seed)
    assert.equal(snapshot.turns, 48)
    assert.ok(snapshot.summaries > 0)
    return snapshot
  } finally {
    seed.close()
  }
}

const folder = mkdtempSync(join(tmpdir(), 'inkworld-upgrade-'))
const open = path => current.InkWorld.open({ path, provider: new current.EchoProvider() })
try {
  const base = join(folder, 'source.db')
  const path = join(folder, 'upgrade.db')
  const copy = join(folder, 'fork.db')
  const before = await createSave(base)
  copyFileSync(base, path)
  const active = await open(path)
  let after
  try {
    assert.equal(schema(active.database), current.SCHEMA_VERSION)
    assert.equal(active.database.prepare('PRAGMA synchronous').get().synchronous, 2)
    assert.deepEqual(inspect(current, active), before)
    const events = active.log.query({ type: 'context_assembled', pageSize: 200 })
    assert.equal(events.total, 24)
    assert.ok(events.items.every(row => Array.isArray(row.payload.selected) && Array.isArray(row.payload.dropped)))
    await active.backupTo(copy)
    const turn = active.startTurn('重新点灯')
    assert.equal((await turn.committed).seq, 50)
    assert.equal((await turn.finished).seq, 50)
    after = inspect(current, active)
    assert.equal(after.turns, 50)
    await assert.rejects(active.backupTo(copy), err => err.code === 'BACKUP_EXISTS')
  } finally {
    await active.closeWhenIdle()
  }
  for (const [file, expected] of [[copy, before], [path, after]]) {
    const next = await open(file)
    try {
      assert.deepEqual(inspect(current, next), expected)
    } finally {
      await next.closeWhenIdle()
    }
  }
  const pristine = new DatabaseSync(base, { readOnly: true })
  try {
    assert.equal(schema(pristine), source.SCHEMA_VERSION)
    assert.deepEqual(inspect(source, { database: pristine, id: 1 }), before)
  } finally {
    pristine.close()
  }
  console.log(JSON.stringify({
    node: process.version, commits, schema: [source.SCHEMA_VERSION, current.SCHEMA_VERSION], before, after,
    originalUnchanged: true, upgradePreservedStateLogsAndAudit: true, forkUnchanged: true, reopened: true,
  }, null, 2))
} finally {
  rmSync(folder, { recursive: true, force: true })
}
