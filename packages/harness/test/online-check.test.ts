import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// Invoke the real CLI with a network stub loaded before its entry point.
const stub = Buffer.from(`
  import assert from 'node:assert/strict'
  const live = process.argv.includes('--live')
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push(String(url))
    assert.equal(url, 'https://text.pollinations.ai/models')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body, undefined)
    return Response.json([
      { name: 'openai-fast', tier: 'paid' },
      { name: 'other-model', tier: 'anonymous' },
    ])
  }
  process.on('exit', () => {
    assert.deepEqual(requests, live ? ['https://text.pollinations.ai/models'] : [])
    console.error('Network boundary checked')
  })
`).toString('base64')

function run(script: string, live = false) {
  const result = spawnSync(process.execPath, [
    '--import', 'data:text/javascript;base64,' + stub,
    'scripts/benchmark-' + script + '.mjs', ...(live ? ['--live'] : []),
  ], { encoding: 'utf8', timeout: 15_000 })
  if (result.error) throw result.error
  expect(result.stderr).toContain('Network boundary checked')
  return result
}

describe('匿名在线试验的网络边界', () => {
  it.each(['online', 'replay', 'stages', 'coalesce', 'fork'])('%s 目标不在匿名目录时不发提示词也不换模型', script => {
    const result = run(script, true)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('No anonymous model available. No prompt sent.')
  }, 20_000)

  it('随套件交付的并发检查默认不联网，明确区分同时等待和稍后重放', () => {
    const result = run('coalesce')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      live: false, attempts: 1,
      concurrent: { size: 8, stats: { waits: 7, hits: 7, pending: 0 } },
      warm: { source: 'replay', calls: 0, rows: 2 },
    })
  }, 20_000)

  it('分岔试验默认不联网，先复用旧文，再复用整条路径', () => {
    const result = run('fork')
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      live: false, extraction: { hits: 2 }, replay: { hits: 1 },
      samples: [
        { name: 'left',   requests: 2, reply: '东港', extractionSource: 'provider' },
        { name: 'right',  requests: 1, reply: '西城', extractionSource: 'cache' },
        { name: 'repeat', requests: 0, reply: '东港', extractionSource: 'cache' },
      ],
    })
  }, 20_000)
})
