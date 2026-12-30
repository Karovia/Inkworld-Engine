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

function run(script: string, live = false, network = stub) {
  const result = spawnSync(process.execPath, [
    '--import', 'data:text/javascript;base64,' + network,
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

  // 回归匿名模型实测中出现的两类失败。只模拟第一次请求，永远不访问外网。
  it.each([
    ['wrong-answer', 'Incorrect opening answer'],
    ['quota', 'HTTP 402'],
    ['tier-mismatch', 'Anonymous tier not confirmed.'],
  ])('分岔遇到 %s 时只发一次请求，不展示成功报告', (mode, expectedError) => {
    const network = Buffer.from(`
      import assert from 'node:assert/strict'
      let catalogs = 0
      let prompts = 0
      globalThis.fetch = async (url, init) => {
        assert.equal(init.redirect, 'error')
        if (url === 'https://text.pollinations.ai/models') {
          assert.equal(++catalogs, 1)
          return Response.json([{ name: 'openai-fast', tier: 'anonymous' }])
        }
        assert.equal(url, 'https://text.pollinations.ai/openai')
        assert.equal(++prompts, 1)
        assert.equal(new Headers(init.headers).has('authorization'), false)
        const body = JSON.parse(init.body)
        assert.equal(body.model, 'openai-fast')
        assert.equal(body.messages.length, 1)
        assert.match(body.messages[0].content, /蓝色的灯/)
        if ('${mode}' === 'quota') {
          return Response.json({ error: { code: 'FREE_LIMIT' } }, { status: 402 })
        }
        return Response.json({
          user_tier: '${mode}' === 'tier-mismatch' ? 'other' : 'anonymous',
          choices: [{ message: { content: '红色' } }],
        })
      }
      process.on('exit', () => {
        assert.equal(catalogs, 1)
        assert.equal(prompts, 1)
        console.error('Network boundary checked')
      })
    `).toString('base64')
    const result = run('fork', true, network)
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(expectedError)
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
