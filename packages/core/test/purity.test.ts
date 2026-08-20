import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 内核禁止 import 的 Node 内置模块。
 *
 * 必须同时匹配带 `node:` 前缀与不带前缀两种写法：`import { readFileSync } from 'fs'`
 * 是完全合法的说明符，只比对 `'node:fs'` 这类字面量会把更常见的旧式写法整批漏掉
 * —— 漏掉的恰恰是无意犯错的那一类。
 */
const FORBIDDEN_MODULE_PATTERN =
  /from\s+['"](node:)?(fs|net|http|https|child_process|sqlite)['"]|require\(\s*['"](node:)?(fs|net|http|https|child_process|sqlite)['"]\s*\)/

/** 内核禁止 import 的工作区包。见 Global Constraints「内核纯度」 */
const FORBIDDEN_WORKSPACE_PACKAGE = '@inkworld/runtime'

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

/**
 * 剥掉行注释与块注释，只留真实代码。
 *
 * 必须剥：内核的约定就是「需要当前时间或随机时由调用方传入」，而这种参数最自然的
 * 文档正是 `@param now - 调用方传入 Date.now() 的结果`。若扫整份文件文本，这行
 * 纯注释会被判成违规，后续任务写文档时会撞上莫名其妙的红灯。
 *
 * 有意不写完整的 JS 解析器，正则够用。`(?<!:)` 是为了不把 `'https://x'` 里的 `//`
 * 当成注释起点 —— 否则同一行后面的真实违规会被一起删掉而漏检。
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(?<!:)\/\/[^\n]*/g, '')
}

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

function readCodeWithoutComments(file: string): string {
  return stripComments(readFileSync(file, 'utf8'))
}

describe('扫描前剥离注释', () => {
  const violatesNondeterminism = (source: string): boolean =>
    FORBIDDEN_NONDETERMINISM.some((forbidden) => stripComments(source).includes(forbidden))

  it('块注释里提及 Date.now() 不算违规', () => {
    const source = [
      '/**',
      ' * @param now - 调用方传入 Date.now() 的结果',
      ' */',
      'export function elapsed(now: number, since: number): number {',
      '  return now - since',
      '}',
    ].join('\n')
    expect(violatesNondeterminism(source)).toBe(false)
  })

  it('行注释里提及 Math.random() 不算违规', () => {
    expect(violatesNondeterminism('// 内核不许用 Math.random()\nexport const seed = 1')).toBe(false)
  })

  it('代码里真的调用 Date.now() 仍算违规', () => {
    expect(violatesNondeterminism('export const now = Date.now()')).toBe(true)
  })

  it('字符串里的 :// 不会让同行后面的真实违规被漏掉', () => {
    expect(violatesNondeterminism("export const url = 'https://x' + Date.now()")).toBe(true)
  })
})

describe('内核纯度', () => {
  const files = collectSourceFiles('packages/core/src')

  it('扫到了源文件（防止路径写错导致空跑通过）', () => {
    expect(files.length).toBeGreaterThan(5)
  })

  it('没有任何文件 import Node 内置模块（带不带 node: 前缀都算）', () => {
    const offenders = files.filter((file) =>
      FORBIDDEN_MODULE_PATTERN.test(readCodeWithoutComments(file)),
    )
    expect(offenders).toEqual([])
  })

  it(`没有任何文件 import ${FORBIDDEN_WORKSPACE_PACKAGE}`, () => {
    const offenders = files.filter((file) =>
      readCodeWithoutComments(file).includes(FORBIDDEN_WORKSPACE_PACKAGE),
    )
    expect(offenders).toEqual([])
  })

  it.each(FORBIDDEN_NONDETERMINISM)('没有任何文件使用 %s', (forbidden) => {
    const offenders = files.filter((file) => readCodeWithoutComments(file).includes(forbidden))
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
