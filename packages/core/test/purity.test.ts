import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 内核禁止 import 的 Node 内置模块。
 *
 * 必须同时覆盖裸名与 `node:` 前缀两种写法：`import { readFileSync } from 'fs'`
 * 是完全合法的说明符，只比对 `'node:fs'` 这类字面量会把更常见的旧式写法整批漏掉
 * —— 漏掉的恰恰是无意犯错的那一类。
 *
 * 除 `from` 外还必须覆盖三种同样属于「无意就会写出」的形式，它们都没有 `from`：
 * 子路径 `'node:fs/promises'`（现代 Node 读写文件最常见的写法）、
 * 副作用导入 `import 'fs'`、动态导入 `await import('node:fs')`。
 * 每一种都有对应的常驻断言（见 describe('禁用模块正则')），
 * 日后有人收窄这个正则会立刻显形。
 *
 * 无 `g` 标志是有意的：带 `g` 的正则 `.test()` 会记住 `lastIndex`，
 * 跨文件复用同一个实例会隔一个文件漏检一次。
 */
const FORBIDDEN_MODULES = 'fs|net|http|https|child_process|sqlite'
const FORBIDDEN_MODULE_PATTERN = new RegExp(
  `(?:from|import)\\s*\\(?\\s*['"](?:node:)?(?:${FORBIDDEN_MODULES})(?:/[^'"]*)?['"]` +
    `|require\\(\\s*['"](?:node:)?(?:${FORBIDDEN_MODULES})(?:/[^'"]*)?['"]\\s*\\)`,
)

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
 * `(?<!:)` 是为了不把 `'https://x'` 里的 `//` 当成注释起点 —— 否则同一行后面的
 * 真实违规会被一起删掉而漏检。
 *
 * ## 已知假阴性（实测确认，不是推测）
 *
 * 有意不写 JS tokenizer，因此下面三种形状会让真实的 `Date.now()` 被吞掉、
 * 扫描**不**报违规。写在这里是为了让读者知道这道守卫保证什么、不保证什么 ——
 * 一个有假阴性的守卫最危险的地方是被误当成密不透风：
 *
 * 1. 孤立的 `/*` 出现在行注释里，启动「吃到下一个 `*\/`」：
 *    `// see /*` … `Date.now()` … `// end *\/`
 * 2. 孤立的 `/*` 出现在字符串字面量里，同上：
 *    `const a = '/*'` … `Date.now()` … `const b = '*\/'`
 * 3. 协议相对 URL：`const u = '//cdn.x' + Date.now()`
 *    —— `//` 前面是引号不是冒号，`(?<!:)` 不生效，整行后半被删。
 *
 * 这是正则方案的固有边界，不是可以靠调整剥离顺序修掉的：先剥行注释能修第 1 种，
 * 但会破坏 `/* note // x *\/ code`（块注释里含 `//`）。没有 tokenizer 就没有
 * 一种顺序是正确的。
 *
 * 真正的解法是 AST 层规则（ESLint `no-restricted-imports` / `no-restricted-globals`），
 * 而不是继续往这里堆正则。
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

describe('禁用模块正则', () => {
  const caught = (source: string): boolean => FORBIDDEN_MODULE_PATTERN.test(source)

  it.each([
    ['单引号裸名', "import { readFileSync } from 'fs'"],
    ['双引号裸名', 'import { readFileSync } from "fs"'],
    ['node: 前缀', "import { readFileSync } from 'node:fs'"],
    ['命名空间导入', "import * as fileSystem from 'node:fs'"],
    ['require', "const fileSystem = require('fs')"],
    ['node: 前缀子路径', "import { readFile } from 'node:fs/promises'"],
    ['裸名子路径', "import { readFile } from 'fs/promises'"],
    ['无 from 的副作用导入', "import 'fs'"],
    ['动态导入', "await import('node:fs')"],
  ])('抓得住：%s', (_name, source) => {
    expect(caught(source)).toBe(true)
  })

  it.each([
    ['自家相对路径', "import { countTokens } from './tokens.js'"],
    ['唯一允许的外部包', "import { getEncoding } from 'js-tiktoken'"],
    ['名字里含 fs 的无关包', "import fileWatcher from 'fsevents'"],
    ['类型导入', "import type { Tiktoken } from 'js-tiktoken'"],
  ])('放得过：%s', (_name, source) => {
    expect(caught(source)).toBe(false)
  })
})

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
