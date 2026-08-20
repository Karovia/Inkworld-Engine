import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** 内核禁止 import 的模块。见 Global Constraints「内核纯度」 */
const FORBIDDEN = [
  'node:sqlite',
  'node:fs',
  'node:net',
  'node:http',
  'node:https',
  'node:child_process',
  '@inkworld/runtime',
]

/**
 * 内核禁止使用的非确定性来源。
 *
 * 只扫 import 是不够的：`Date.now()` / `Math.random()` / `process.env`
 * 都是全局可达的，没有 import 语句可扫，而它们恰恰是
 * 「相同输入必得相同输出、不读时钟不读随机数」这条约束的主要违反方式。
 * 需要当前时间或随机时，由调用方作为参数传入。
 */
const FORBIDDEN_NONDETERMINISM = [
  'Date.now(',
  'new Date(',
  'Math.random(',
  'process.env',
  'process.hrtime',
  'performance.now(',
]

function collectSourceFiles(directory: string): string[] {
  const found: string[] = []
  for (const name of readdirSync(directory)) {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) {
      found.push(...collectSourceFiles(path))
    } else if (name.endsWith('.ts')) {
      found.push(path)
    }
  }
  return found
}

describe('内核纯度', () => {
  const files = collectSourceFiles('packages/core/src')

  it('扫到了源文件（防止路径写错导致空跑通过）', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  it.each(FORBIDDEN)('没有任何文件 import %s', (forbidden) => {
    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes(forbidden))
    expect(offenders).toEqual([])
  })

  it.each(FORBIDDEN_NONDETERMINISM)('没有任何文件使用 %s', (forbidden) => {
    const offenders = files.filter((file) => readFileSync(file, 'utf8').includes(forbidden))
    expect(offenders).toEqual([])
  })

  it('只依赖 js-tiktoken 一个外部包', () => {
    const manifest = JSON.parse(readFileSync('packages/core/package.json', 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(['js-tiktoken'])
  })

  it('core 的 tsconfig 设了 types: []，让 process 之类的全局在类型层面就不可达', () => {
    const config = JSON.parse(readFileSync('packages/core/tsconfig.json', 'utf8')) as {
      compilerOptions?: { types?: string[] }
    }
    expect(config.compilerOptions?.types).toEqual([])
  })
})
