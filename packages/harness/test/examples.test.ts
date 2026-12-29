import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const EXAMPLES_DIR = 'skill/examples'

describe('skill 示例（验收条款 10）', () => {
  const files = readdirSync(EXAMPLES_DIR).filter((name) => name.endsWith('.ts'))

  it('示例目录非空（防止路径写错导致空跑通过）', () => {
    expect(files.length).toBeGreaterThanOrEqual(13)
  })

  it.each(files)('%s 能实际跑通', (file) => {
    expect(() =>
      execFileSync('node', ['--experimental-strip-types', join(EXAMPLES_DIR, file)], {
        stdio: 'pipe',
        timeout: 60_000,
      }),
    ).not.toThrow()
  })
})
