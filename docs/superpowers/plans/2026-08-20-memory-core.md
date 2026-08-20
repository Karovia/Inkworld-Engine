# InkWorld v1 记忆内核 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 InkWorld 的三层记忆内核（近场原文 / 滚动摘要 / 结构化事实），配套写侧、读侧、轮次日志与字段级变更记录，跑通一局 500 轮合成会话且四项质量指标达标。

**Architecture:** 两个包。`@inkworld/core` 是纯函数集合，零 I/O 零网络，输入状态与输入、输出「该发什么 prompt」和「回复回来怎么入库」的决策数据；`@inkworld/runtime` 负责 SQLite 存储、调模型、日志落盘、主循环编排。内核不 import 任何存储或 provider 模块，因此断网可跑全部单测。

**Tech Stack:** TypeScript 5.x、Node 22（`node:sqlite` 内置）、vitest、js-tiktoken 1.0.21、parsecard 2.0.4、pnpm workspace

**Spec:** `/Users/apple/Desktop/inkworld/InkWorld_PRD.md`

## Global Constraints

以下是项目级要求，**每个任务的验收都隐含包含本节全部条目**。

**内核纯度（PRD §12.1-2）**
- `packages/core/src/**` 禁止 import：`node:sqlite`、`node:fs`、`node:net`、`node:http(s)`、任何 provider SDK、任何 runtime 包内模块
- 内核全部函数必须是纯函数：相同输入必得相同输出，不产生副作用，不读时钟不读随机数。需要「当前时间」或「随机」时由调用方作为参数传入
- 有一条自动化测试专门校验上述 import 约束（Task 2）

**命名（PRD §1.1）**
- 禁止缩写。`relations` 不写 `rels`，`believedBy` 不写 `bBy`，`configuration` 不写 `cfg`
- 枚举参数的错误信息**必须列出全部合法取值**，格式：`` `字段名` 只接受 a / b / c，你传的是 "x"。<一句纠正指引>``

**读侧 API 形状（PRD §7.4，验收 13-14）**
- 全部读侧查询返回 `{ items: T[], total: number, page: number, pageSize: number }`
- 全部读侧查询接受 `validAt?: number` 参数
- 返回形状只增不改：可加字段，不可改名、不可删

**时序语义（PRD §5.3）**
- 事实矛盾时**旧条目不删除**：设 `validUntil` 与 `supersededBy`，两条并存
- `validUntil === null` 表示当前仍成立
- `lore` 表不带时序字段

**禁止静默行为（PRD §6.5、§9.4）**
- 任何因预算截断的条目必须进 `ContextPlan.dropped[]`
- 任何降级路径必须产生 `warning` 事件（验收 9 逐条覆盖）
- 读不到当前值时拒绝写入（fail-safe），不假设为空

**测试纪律**
- 严格 TDD：先写失败测试、跑它确认失败、再写最小实现、跑它确认通过、提交
- 禁止在测试里 mock 内核自身的函数；内核测试不允许出现任何 mock
- 每个任务结束时全量测试必须通过

---

## 文件结构

```
packages/core/                          @inkworld/core —— 纯函数，零 I/O
  src/
    types/
      entity.ts          Entity, EntityKind, ENTITY_KINDS
      memory.ts          Fact, Relation, MemoryEntry（共享字段的基类型）
      lore.ts            LoreEntry
      turn.ts            Turn, TurnRole
      summary.ts         Summary, SummaryLevel
      state.ts           SessionState —— 内核四函数的统一输入
      plan.ts            ContextPlan, PlannedItem, DroppedItem, CompressionPlan
      change.ts          StateChange, ChangeOp, ChangeActor
      violation.ts       Violation
      index.ts           统一导出
    errors.ts            InkWorldError + enumError() 生成器（全局约束的命名规则）
    tokens.ts            countTokens() —— 包装 js-tiktoken，唯一允许的外部依赖
    budget.ts            分账计算：allocateBudget()
    visibility.ts        第 1 步过滤：filterVisible()
    trigger.ts           第 3 步关键词扫描：scanTriggers()
    assemble.ts          六步管线主函数：assemble()
    messages.ts          按 position/depth 把入选条目渲染成消息数组
    compression.ts       planCompression()
    extraction.ts        applyExtraction() + 矛盾消解 + 引用校验
    rules.ts             checkHardRules()
    index.ts             包入口
  test/                  与 src 同构

packages/runtime/                       @inkworld/runtime —— 存储 / 模型 / 日志
  src/
    storage/
      schema.ts          全部建表 DDL 与迁移
      database.ts        打开/关闭/事务；损坏即拒绝打开
      turns.ts           turns 表读写
      summaries.ts       summaries 表读写
      entities.ts        entities 表读写
      facts.ts           facts 表读写
      relations.ts       relations 表读写
      lore.ts            lore 表读写
      changes.ts         memory_changes 表读写
      events.ts          log_events 表读写
    log/
      logger.ts          事件记录器；写失败降级为 warning
      levels.ts          off / summary / full 与保留策略
    provider/
      types.ts           ModelProvider 接口
      echo.ts            EchoProvider —— 测试用，不联网
    session/
      session.ts         Session 类：主循环 turn()
      write-api.ts       entities/facts/relations/lore 的写侧
      read-api.ts        query/graph/timeline/history 的读侧
      log-api.ts         log.turn/query/changes/export/revert + inspect
      export.ts          session.export() 快照
    index.ts             InkWorld.open()
  test/                  与 src 同构

packages/harness/                       测试夹具与质量指标（不发布）
  src/
    synthetic.ts         合成 500 轮会话生成器
    golden.ts            黄金用例定义与断言
    metrics.ts           四项质量指标计算
  test/

skill/                                  Agent skill —— 一等交付物
  SKILL.md
  examples/                             全部示例在 CI 中实际执行

docs/superpowers/plans/                 本文件所在
```

**责任边界的两条关键决定：**

1. **`storage/` 按表拆分而非合成一个 `db.ts`。** 七张表各自的读写逻辑独立，合起来会是一个几百行的文件，而 `facts.ts` 与 `relations.ts` 虽字段相似但查询形状不同（前者列表、后者图）。
2. **`harness` 独立成包。** 合成会话生成器与指标计算是测试基础设施，不该发布给用户，但需要被 core 和 runtime 的测试同时引用。

---

### Task 1: 工作区骨架、共享类型与错误生成器

建立 monorepo 与全部共享类型。类型是后续每个任务的地基，所以一次定完；错误生成器落实全局约束里的命名规则。

**Files:**
- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Create: `vitest.config.ts`
- Create: `packages/core/package.json`
- Create: `packages/core/tsconfig.json`
- Create: `packages/core/src/types/entity.ts`
- Create: `packages/core/src/types/memory.ts`
- Create: `packages/core/src/types/lore.ts`
- Create: `packages/core/src/types/turn.ts`
- Create: `packages/core/src/types/summary.ts`
- Create: `packages/core/src/types/state.ts`
- Create: `packages/core/src/types/plan.ts`
- Create: `packages/core/src/types/change.ts`
- Create: `packages/core/src/types/violation.ts`
- Create: `packages/core/src/types/index.ts`
- Create: `packages/core/src/errors.ts`
- Create: `packages/core/src/index.ts`
- Test: `packages/core/test/errors.test.ts`

**Interfaces:**
- Consumes: 无（首个任务）
- Produces: 全部共享类型；`InkWorldError`（含 `code: string`）；`enumError(field: string, allowed: readonly string[], received: unknown, hint: string): InkWorldError`

- [ ] **Step 1: 建立工作区骨架**

`package.json`：

```json
{
  "name": "inkworld",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest",
    "typecheck": "tsc --build"
  },
  "devDependencies": {
    "typescript": "^5.6.0",
    "vitest": "^2.1.0",
    "@types/node": "^22.0.0"
  },
  "packageManager": "pnpm@9.12.0"
}
```

`pnpm-workspace.yaml`：

```yaml
packages:
  - packages/*
```

`tsconfig.base.json`：

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "declaration": true,
    "composite": true,
    "skipLibCheck": true,
    "verbatimModuleSyntax": true
  }
}
```

`vitest.config.ts`：

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
  },
})
```

`packages/core/package.json`：

```json
{
  "name": "@inkworld/core",
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "dependencies": {
    "js-tiktoken": "1.0.21"
  }
}
```

`packages/core/tsconfig.json`：

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src/**/*"]
}
```

跑 `pnpm install`。

- [ ] **Step 2: 写失败测试**

`packages/core/test/errors.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { ENTITY_KINDS } from '../src/types/entity.js'
import { InkWorldError, enumError } from '../src/errors.js'

describe('enumError', () => {
  it('把全部合法取值列进报错信息', () => {
    const error = enumError('kind', ENTITY_KINDS, 'character', '想描述人物请用 person。')

    expect(error).toBeInstanceOf(InkWorldError)
    expect(error.code).toBe('INVALID_ENUM')
    for (const kind of ENTITY_KINDS) {
      expect(error.message).toContain(kind)
    }
  })

  it('回显收到的非法值，并附上纠正指引', () => {
    const error = enumError('kind', ENTITY_KINDS, 'character', '想描述人物请用 person。')

    expect(error.message).toContain('"character"')
    expect(error.message).toContain('想描述人物请用 person。')
  })

  it('非字符串的非法值也能安全回显，不抛异常', () => {
    const error = enumError('kind', ENTITY_KINDS, undefined, '请传一个字符串。')

    expect(error.message).toContain('undefined')
  })
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/errors.test.ts`
Expected: FAIL —— 找不到模块 `../src/errors.js`

- [ ] **Step 4: 写类型与错误生成器**

`packages/core/src/errors.ts`：

```ts
export class InkWorldError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'InkWorldError'
    this.code = code
  }
}

/**
 * 生成枚举参数的错误。全局约束要求报错必须列出全部合法取值，
 * 否则调用方（通常是 AI agent）只会原样重试同一个错误值。
 */
export function enumError(
  field: string,
  allowed: readonly string[],
  received: unknown,
  hint: string,
): InkWorldError {
  const shown = typeof received === 'string' ? JSON.stringify(received) : String(received)
  return new InkWorldError(
    `\`${field}\` 只接受 ${allowed.join(' / ')}，你传的是 ${shown}。${hint}`,
    'INVALID_ENUM',
  )
}
```

`packages/core/src/types/entity.ts`：

```ts
export const ENTITY_KINDS = ['person', 'place', 'item', 'org', 'concept'] as const
export type EntityKind = (typeof ENTITY_KINDS)[number]

export interface Entity {
  id: number
  name: string
  kind: EntityKind
  /** 承担关键词命中：「她」「红发女人」「艾莉亚」指同一人 */
  aliases: string[]
  description: string | null
  /** 钉住：永不参与压缩 */
  pinned: boolean
}
```

`packages/core/src/types/memory.ts`：

```ts
export const INJECT_POSITIONS = [
  'systemTop',
  'afterCharacter',
  'beforeSummary',
  'atDepth',
] as const
export type InjectPosition = (typeof INJECT_POSITIONS)[number]

export const CONFIDENCE_LEVELS = ['high', 'low'] as const
export type Confidence = (typeof CONFIDENCE_LEVELS)[number]

/** 注入控制。照搬 SillyTavern lorebook 的最小子集，见 PRD §4.7 */
export interface InjectControl {
  /** 触发词，提到才召回 */
  keys: string[]
  /** 常驻，每轮必给（= 钉住） */
  always: boolean
  position: InjectPosition
  /** position 为 atDepth 时生效：贴到倒数第几条消息 */
  depth: number | null
  /** 预算不足时谁先被砍，数字越小越先注入 */
  order: number
  /** 软关闭，不删只停用 */
  enabled: boolean
}

/** 时序。照搬 Graphiti：旧事实不删除，只标记被取代，见 PRD §5.3 */
export interface Temporal {
  validFrom: number
  /** null = 当前仍成立 */
  validUntil: number | null
  supersededBy: number | null
}

export interface Provenance {
  sourceTurn: number | null
  /** 抽取时引用的原文片段，用于校验幻觉，见 PRD §9.5 */
  sourceQuote: string | null
  confidence: Confidence
}

export interface Fact extends InjectControl, Temporal, Provenance {
  id: number
  entityId: number
  content: string
  /** null = 客观事实；有值 = 只是这个角色这么认为，见 PRD §4.4 */
  believedBy: number | null
}

export interface Relation extends InjectControl, Temporal, Provenance {
  id: number
  fromEntityId: number
  toEntityId: number
  /** 关系类型，自由字符串，如 trusts / owes / knowsSecretOf */
  kind: string
  content: string
  believedBy: number | null
}
```

`packages/core/src/types/lore.ts`：

```ts
import type { InjectControl } from './memory.js'

export interface LoreEntry extends InjectControl {
  id: number
  /** 给 AI 看的软提示文本 */
  content: string
  /** true = 铁律，违反则拦下重生成 */
  hard: boolean
  /**
   * 铁律的字面禁则。checkHardRules 是纯函数不能调 LLM，
   * 只能做确定性字面检查，见 PRD §4.6。
   * hard 为 false 时应为空数组。
   */
  forbid: string[]
}
```

`packages/core/src/types/turn.ts`：

```ts
export const TURN_ROLES = ['player', 'narrator'] as const
export type TurnRole = (typeof TURN_ROLES)[number]

export interface Turn {
  id: number
  /** 会话内递增序号，是一切记忆的溯源锚点 */
  seq: number
  role: TurnRole
  /** narrator 轮次里实际说话的角色名；player 轮次为 null */
  speaker: string | null
  content: string
  tokenCount: number
}
```

`packages/core/src/types/summary.ts`：

```ts
export interface Summary {
  id: number
  /** 1 = 段摘要，2 = 章摘要，依此类推 */
  level: number
  /** 覆盖的原文区间。有它才能丢掉摘要重做，见 PRD §4.3 */
  coversFromSeq: number
  coversToSeq: number
  content: string
  tokenCount: number
  /** 由更低层摘要合成时记录来源 */
  sourceSummaryIds: number[]
}
```

`packages/core/src/types/state.ts`：

```ts
import type { Entity } from './entity.js'
import type { Fact, Relation } from './memory.js'
import type { LoreEntry } from './lore.js'
import type { Turn } from './turn.js'
import type { Summary } from './summary.js'

export const PLAY_MODES = ['ensemble', 'solo'] as const
/**
 * ensemble = 一个 AI 分饰多角（v1 唯一支持的模式）
 * solo     = 独立演员，按 believedBy 隔离上下文（延后）
 */
export type PlayMode = (typeof PLAY_MODES)[number]

/** 内核四个函数的统一输入。由 runtime 从存储读出后组装 */
export interface SessionState {
  currentSeq: number
  entities: Entity[]
  facts: Fact[]
  relations: Relation[]
  lore: LoreEntry[]
  turns: Turn[]
  summaries: Summary[]
}
```

`packages/core/src/types/plan.ts`：

```ts
import type { InjectPosition } from './memory.js'
import type { PlayMode } from './state.js'

export const BUDGET_BUCKETS = ['hardRules', 'recent', 'memory', 'summary', 'lore'] as const
export type BudgetBucket = (typeof BUDGET_BUCKETS)[number]
/** hardRules 不受预算限制，故分账只覆盖其余四档 */
export type ShareableBucket = Exclude<BudgetBucket, 'hardRules'>

export type PlannedSource = 'lore' | 'entity' | 'fact' | 'relation' | 'turn' | 'summary'

export const PLANNED_REASONS = ['hardRule', 'always', 'keyword', 'recent', 'summary'] as const
export type PlannedReason = (typeof PLANNED_REASONS)[number]

export interface PlannedItem {
  source: PlannedSource
  id: number
  content: string
  tokenCount: number
  bucket: BudgetBucket
  reason: PlannedReason
  /** reason 为 keyword 时记录命中了哪些词，便于排查召回 */
  matchedKeys: string[]
  position: InjectPosition
  depth: number | null
  order: number
  /** 非 null 时注入需加归属标注：「守卫认为：…」，见 PRD §6.2 */
  believedByName: string | null
}

export interface DroppedItem {
  source: PlannedSource
  id: number
  tokenCount: number
  bucket: BudgetBucket
  reason: 'budgetExceeded'
}

export interface BucketUsage {
  limit: number
  used: number
}

export interface Message {
  role: 'system' | 'user' | 'assistant'
  content: string
}

/** assemble() 的输出。结构化清单而非字符串，见 PRD §6.1 */
export interface ContextPlan {
  atSeq: number
  mode: PlayMode
  viewpointEntityId: number | null
  selected: PlannedItem[]
  /** 因预算不足未进入的条目。禁止静默截断，见 PRD §6.5 */
  dropped: DroppedItem[]
  usage: Record<BudgetBucket, BucketUsage>
  messages: Message[]
}

export interface BudgetConfig {
  total: number
  shares: Record<ShareableBucket, number>
}

/** 默认分账，见 PRD §6.3。recent 份额同时是压缩阈值，见 PRD §5.1 */
export const DEFAULT_BUDGET: BudgetConfig = {
  total: 8000,
  shares: { recent: 0.5, memory: 0.25, summary: 0.15, lore: 0.1 },
}

export interface CompressionPlan {
  shouldCompress: boolean
  reason: 'recentOverBudget' | 'summariesOverThreshold' | 'none'
  /** 要压缩的原文轮次 */
  turnSeqs: number[]
  /** 合并低层摘要时的来源 */
  sourceSummaryIds: number[]
  targetLevel: number
}
```

`packages/core/src/types/change.ts`：

```ts
import type { Entity } from './entity.js'
import type { Fact, Relation } from './memory.js'
import type { Summary } from './summary.js'

export const CHANGE_ACTORS = ['extractor', 'agent', 'human'] as const
/** 排查记忆变错时第一件事是分清病因，见 PRD §8.2 */
export type ChangeActor = (typeof CHANGE_ACTORS)[number]

export type NewEntity = Omit<Entity, 'id'>
export type NewFact = Omit<Fact, 'id'>
export type NewRelation = Omit<Relation, 'id'>
export type NewSummary = Omit<Summary, 'id'>

/**
 * 实体引用。抽取时实体可能尚未入库（还没有 id），
 * 所以变更载荷里不能直接写 entityId，要区分「已存在」与「同批新建」。
 */
export type EntityRef = { kind: 'existing'; id: number } | { kind: 'temp'; tempId: string }

/** 待插入的事实。实体关联用 EntityRef 而非裸 id */
export type FactDraft = Omit<NewFact, 'entityId' | 'believedBy'> & {
  entity: EntityRef
  believedBy: EntityRef | null
}

export type RelationDraft = Omit<
  NewRelation,
  'fromEntityId' | 'toEntityId' | 'believedBy'
> & {
  from: EntityRef
  to: EntityRef
  believedBy: EntityRef | null
}

/**
 * applyExtraction 的输出。内核不写库，只描述该做什么变更；
 * tempId 由 runtime 在插入后解析成真实 id。
 */
export type StateChange =
  | { op: 'insertEntity'; tempId: string; entity: NewEntity }
  | { op: 'insertFact'; tempId: string; fact: FactDraft }
  | { op: 'insertRelation'; tempId: string; relation: RelationDraft }
  | { op: 'supersedeFact'; factId: number; validUntil: number; supersededByTempId: string }
  | {
      op: 'supersedeRelation'
      relationId: number
      validUntil: number
      supersededByTempId: string
    }
  | { op: 'insertSummary'; summary: NewSummary }
  /**
   * 引用校验失败的事实。仍然入库（看板要能看到、人工能放行），
   * 但 enabled=false 且 confidence='low'，永不被注入。见 PRD §9.5
   */
  | { op: 'quarantineFact'; tempId: string; fact: FactDraft; reason: 'quoteNotFound' }
```

`packages/core/src/types/violation.ts`：

```ts
export interface Violation {
  loreId: number
  /** 被违反的铁律原文 */
  rule: string
  /** 命中的禁则词 */
  matchedTerm: string
  /** 在回复中的字符位置 */
  atIndex: number
}
```

`packages/core/src/types/index.ts`：

```ts
export * from './entity.js'
export * from './memory.js'
export * from './lore.js'
export * from './turn.js'
export * from './summary.js'
export * from './state.js'
export * from './plan.js'
export * from './change.js'
export * from './violation.js'
```

`packages/core/src/index.ts`：

```ts
export * from './types/index.js'
export * from './errors.js'
```

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test/errors.test.ts`
Expected: PASS，3 个测试全过

Run: `pnpm typecheck`
Expected: 无错误

- [ ] **Step 6: 提交**

```bash
git add package.json pnpm-workspace.yaml tsconfig.base.json vitest.config.ts packages/core
git commit -m "feat(core): 工作区骨架、共享类型与枚举错误生成器"
```

---

### Task 2: 内核纯度守卫与 token 计数

两件事绑在一个任务里：纯度守卫是**验收条款 1-2 的自动化实现**，而 token 计数是内核唯一允许的外部依赖——它正好是守卫要放行的白名单第一项，所以一起做能立刻验证守卫写对了。

**Files:**
- Create: `packages/core/src/tokens.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/purity.test.ts`
- Test: `packages/core/test/tokens.test.ts`

**Interfaces:**
- Consumes: Task 1 的包结构
- Produces: `countTokens(text: string): number`

- [ ] **Step 1: 先确认 js-tiktoken 的实际导出，不要凭印象写**

Run:

```bash
node -e "import('js-tiktoken').then(m => console.log(Object.keys(m)))"
```

记下实际可用的导出名。预期包含一个「按编码名取 encoder」的函数与一个「按模型名取 encoder」的函数。**Step 4 必须使用这里实际打印出来的名字**，若与本计划的假设不符，以实际输出为准并在提交信息里注明。

- [ ] **Step 2: 写失败测试**

`packages/core/test/purity.test.ts`：

```ts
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

  it('只依赖 js-tiktoken 一个外部包', () => {
    const manifest = JSON.parse(readFileSync('packages/core/package.json', 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(Object.keys(manifest.dependencies ?? {})).toEqual(['js-tiktoken'])
  })
})
```

`packages/core/test/tokens.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { countTokens } from '../src/tokens.js'

describe('countTokens', () => {
  it('空字符串是 0', () => {
    expect(countTokens('')).toBe(0)
  })

  it('相同输入必得相同输出（纯函数）', () => {
    const text = '她活动了一下手臂，痛得皱起眉。'
    expect(countTokens(text)).toBe(countTokens(text))
  })

  it('更长的文本 token 更多', () => {
    expect(countTokens('门开了。门开了。门开了。')).toBeGreaterThan(countTokens('门开了。'))
  })

  it('中文不按字符数计（验证真的走了 BPE 而非 length）', () => {
    const text = '艾莉亚推开那扇沉重的木门'
    expect(countTokens(text)).not.toBe(text.length)
  })
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/tokens.test.ts packages/core/test/purity.test.ts`
Expected: tokens 全部 FAIL（找不到 `../src/tokens.js`）；purity 通过（此时还没有违规文件）——这是预期的，守卫的价值在于后续任务不许破坏它

- [ ] **Step 4: 实现 token 计数**

`packages/core/src/tokens.ts`（**导出名以 Step 1 的实际输出为准**）：

```ts
import { getEncoding } from 'js-tiktoken'

/**
 * 模块级缓存 encoder。这是纯计算的记忆化，不是 I/O：
 * countTokens 对相同输入恒返回相同结果，满足内核纯度要求。
 */
const encoding = getEncoding('cl100k_base')

export function countTokens(text: string): number {
  if (text === '') return 0
  return encoding.encode(text).length
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './tokens.js'
```

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

- [ ] **Step 6: 提交**

```bash
git add packages/core
git commit -m "feat(core): token 计数与内核纯度守卫测试"
```

---

### Task 3: 视角与时间点过滤（管线第 1 步）

砍掉三类不该出现的条目。**本任务承载 PRD §6.2 那条最容易被误读的规则**：v1 的 `ensemble` 模式下 `believedBy` 不作过滤，否则一个 AI 就演不了「被骗的守卫」。

**Files:**
- Create: `packages/core/src/visibility.ts`
- Create: `packages/core/test/fixtures.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/visibility.test.ts`

**Interfaces:**
- Consumes: Task 1 全部类型
- Produces:
  - `interface FilterOptions { atSeq: number; mode: PlayMode; viewpointEntityId: number | null }`
  - `interface VisibleState { entities: Entity[]; facts: Fact[]; relations: Relation[]; lore: LoreEntry[]; turns: Turn[]; summaries: Summary[] }`
  - `filterVisible(state: SessionState, options: FilterOptions): VisibleState`
  - 测试夹具 `makeFact()` / `makeRelation()` / `makeEntity()` / `makeLore()` / `makeTurn()` / `makeSummary()` / `makeState()`，供 Task 4-9 复用

- [ ] **Step 1: 写测试夹具**

`packages/core/test/fixtures.ts`：

```ts
import type {
  Entity,
  Fact,
  LoreEntry,
  Relation,
  SessionState,
  Summary,
  Turn,
} from '../src/types/index.js'

let nextId = 1
/** 每个测试开头调用，保证 id 可预测 */
export function resetIds(): void {
  nextId = 1
}
function takeId(): number {
  return nextId++
}

export function makeEntity(overrides: Partial<Entity> = {}): Entity {
  return {
    id: takeId(),
    name: '艾莉亚',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
    ...overrides,
  }
}

export function makeFact(overrides: Partial<Fact> = {}): Fact {
  return {
    id: takeId(),
    entityId: 1,
    content: '左臂骨裂',
    believedBy: null,
    keys: [],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 0,
    validUntil: null,
    supersededBy: null,
    sourceTurn: null,
    sourceQuote: null,
    confidence: 'high',
    ...overrides,
  }
}

export function makeRelation(overrides: Partial<Relation> = {}): Relation {
  return {
    id: takeId(),
    fromEntityId: 1,
    toEntityId: 2,
    kind: 'trusts',
    content: '把你当唯一可信的人',
    believedBy: null,
    keys: [],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 0,
    validUntil: null,
    supersededBy: null,
    sourceTurn: null,
    sourceQuote: null,
    confidence: 'high',
    ...overrides,
  }
}

export function makeLore(overrides: Partial<LoreEntry> = {}): LoreEntry {
  return {
    id: takeId(),
    content: '本世界没有火器',
    hard: false,
    forbid: [],
    keys: [],
    always: true,
    position: 'systemTop',
    depth: null,
    order: 10,
    enabled: true,
    ...overrides,
  }
}

export function makeTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: takeId(),
    seq: 1,
    role: 'player',
    speaker: null,
    content: '我推开那扇门',
    tokenCount: 8,
    ...overrides,
  }
}

export function makeSummary(overrides: Partial<Summary> = {}): Summary {
  return {
    id: takeId(),
    level: 1,
    coversFromSeq: 1,
    coversToSeq: 10,
    content: '他们进入了地窖，发现了那封信。',
    tokenCount: 20,
    sourceSummaryIds: [],
    ...overrides,
  }
}

export function makeState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    currentSeq: 100,
    entities: [],
    facts: [],
    relations: [],
    lore: [],
    turns: [],
    summaries: [],
    ...overrides,
  }
}
```

- [ ] **Step 2: 写失败测试**

`packages/core/test/visibility.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { filterVisible } from '../src/visibility.js'
import {
  makeFact,
  makeLore,
  makeRelation,
  makeState,
  makeSummary,
  makeTurn,
  resetIds,
} from './fixtures.js'

beforeEach(resetIds)

const ensemble = { atSeq: 50, mode: 'ensemble' as const, viewpointEntityId: null }

describe('filterVisible 砍掉不该出现的条目', () => {
  it('砍掉已失效的事实（validUntil 已过）', () => {
    const expired = makeFact({ validUntil: 40 })
    const live = makeFact({ validUntil: null })
    const state = makeState({ facts: [expired, live] })

    const visible = filterVisible(state, ensemble)

    expect(visible.facts.map((fact) => fact.id)).toEqual([live.id])
  })

  it('validUntil 恰好等于 atSeq 时视为已失效', () => {
    const state = makeState({ facts: [makeFact({ validUntil: 50 })] })

    expect(filterVisible(state, ensemble).facts).toEqual([])
  })

  it('砍掉还没成立的事实（validFrom 在未来）—— 支撑按时间点回看', () => {
    const future = makeFact({ validFrom: 80 })
    const state = makeState({ facts: [future] })

    expect(filterVisible(state, ensemble).facts).toEqual([])
  })

  it('砍掉被停用的事实', () => {
    const state = makeState({ facts: [makeFact({ enabled: false })] })

    expect(filterVisible(state, ensemble).facts).toEqual([])
  })

  it('砍掉晚于 atSeq 的原文与摘要', () => {
    const state = makeState({
      turns: [makeTurn({ seq: 30 }), makeTurn({ seq: 70 })],
      summaries: [makeSummary({ coversToSeq: 20 }), makeSummary({ coversToSeq: 90 })],
    })

    const visible = filterVisible(state, ensemble)

    expect(visible.turns.map((turn) => turn.seq)).toEqual([30])
    expect(visible.summaries.map((summary) => summary.coversToSeq)).toEqual([20])
  })

  it('lore 只按 enabled 过滤，不受时序影响', () => {
    const state = makeState({
      lore: [makeLore({ enabled: true }), makeLore({ enabled: false })],
    })

    expect(filterVisible(state, ensemble).lore).toHaveLength(1)
  })
})

describe('filterVisible 的 believedBy 语义', () => {
  it('ensemble 模式保留角色的主观认知（一个 AI 要演所有角色）', () => {
    const subjective = makeFact({ believedBy: 7, content: '玩家是铁匠' })
    const objective = makeFact({ believedBy: null, content: '玩家是王子' })
    const state = makeState({ facts: [subjective, objective] })

    const visible = filterVisible(state, ensemble)

    expect(visible.facts).toHaveLength(2)
  })

  it('solo 模式只给客观事实与本人的认知', () => {
    const mine = makeFact({ believedBy: 7 })
    const others = makeFact({ believedBy: 9 })
    const objective = makeFact({ believedBy: null })
    const state = makeState({ facts: [mine, others, objective] })

    const visible = filterVisible(state, {
      atSeq: 50,
      mode: 'solo',
      viewpointEntityId: 7,
    })

    expect(visible.facts.map((fact) => fact.id)).toEqual([mine.id, objective.id])
  })

  it('solo 模式同样过滤关系', () => {
    const others = makeRelation({ believedBy: 9 })
    const objective = makeRelation({ believedBy: null })
    const state = makeState({ relations: [others, objective] })

    const visible = filterVisible(state, { atSeq: 50, mode: 'solo', viewpointEntityId: 7 })

    expect(visible.relations.map((relation) => relation.id)).toEqual([objective.id])
  })
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/visibility.test.ts`
Expected: FAIL —— 找不到 `../src/visibility.js`

- [ ] **Step 4: 实现**

`packages/core/src/visibility.ts`：

```ts
import type {
  Entity,
  Fact,
  LoreEntry,
  PlayMode,
  Relation,
  SessionState,
  Summary,
  Turn,
} from './types/index.js'

export interface FilterOptions {
  /** 以第几句为「现在」。传历史值即可回看当时的世界状态 */
  atSeq: number
  mode: PlayMode
  /** solo 模式下的视角角色；ensemble 模式忽略 */
  viewpointEntityId: number | null
}

export interface VisibleState {
  entities: Entity[]
  facts: Fact[]
  relations: Relation[]
  lore: LoreEntry[]
  turns: Turn[]
  summaries: Summary[]
}

function isLiveAt<T extends { validFrom: number; validUntil: number | null; enabled: boolean }>(
  entry: T,
  atSeq: number,
): boolean {
  if (!entry.enabled) return false
  if (entry.validFrom > atSeq) return false
  if (entry.validUntil !== null && entry.validUntil <= atSeq) return false
  return true
}

/**
 * ensemble（v1 唯一模式）下不按 believedBy 过滤：一个 AI 分饰多角，
 * 必须知道全部主观认知才能把「被骗的守卫」演对。归属标注在渲染阶段加。
 * 过滤只在 solo 模式启用，那时角色不该知道的事物理上进不了上下文。
 */
function isKnownTo(believedBy: number | null, options: FilterOptions): boolean {
  if (options.mode === 'ensemble') return true
  if (believedBy === null) return true
  return believedBy === options.viewpointEntityId
}

export function filterVisible(state: SessionState, options: FilterOptions): VisibleState {
  const { atSeq } = options

  return {
    entities: state.entities,
    facts: state.facts.filter(
      (fact) => isLiveAt(fact, atSeq) && isKnownTo(fact.believedBy, options),
    ),
    relations: state.relations.filter(
      (relation) => isLiveAt(relation, atSeq) && isKnownTo(relation.believedBy, options),
    ),
    lore: state.lore.filter((entry) => entry.enabled),
    turns: state.turns.filter((turn) => turn.seq <= atSeq),
    summaries: state.summaries.filter((summary) => summary.coversToSeq <= atSeq),
  }
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './visibility.js'
```

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS（含纯度守卫仍绿）

- [ ] **Step 6: 提交**

```bash
git add packages/core
git commit -m "feat(core): 视角与时间点过滤，ensemble 模式不过滤 believedBy"
```

---

### Task 4: 关键词触发扫描（管线第 3 步）

**Files:**
- Create: `packages/core/src/trigger.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/trigger.test.ts`

**Interfaces:**
- Consumes: `VisibleState`（Task 3）
- Produces:
  - `interface TriggerOptions { atSeq: number; scanDepth: number; currentInput: string }`
  - `interface TriggerHit { source: 'fact' | 'relation'; id: number; matchedKeys: string[] }`
  - `scanTriggers(visible: VisibleState, options: TriggerOptions): TriggerHit[]`

**设计约定（实现者必读）：**
- 只处理 `always === false` 的条目。`always` 条目属于必选池，由 `assemble` 单独加入，若这里也返回会导致重复计费
- 命中来源有两类：条目自己的 `keys`，以及**条目所属实体的 `name` 与 `aliases`**（提到「艾莉亚」应召回关于她的事实）
- 关系的任一端实体被提及即算命中
- `scanDepth` 限定往回扫几轮。**这条不是优化，是必需**：不限定的话整局历史都在扫，越玩越慢

- [ ] **Step 1: 写失败测试**

`packages/core/test/trigger.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { scanTriggers } from '../src/trigger.js'
import type { VisibleState } from '../src/visibility.js'
import { makeEntity, makeFact, makeRelation, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

function visible(overrides: Partial<VisibleState> = {}): VisibleState {
  return {
    entities: [],
    facts: [],
    relations: [],
    lore: [],
    turns: [],
    summaries: [],
    ...overrides,
  }
}

const options = { atSeq: 10, scanDepth: 3, currentInput: '' }

describe('scanTriggers', () => {
  it('条目自己的 keys 命中当前输入', () => {
    const fact = makeFact({ keys: ['手臂', '伤'] })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '她的手臂怎么了',
    })

    expect(hits).toEqual([{ source: 'fact', id: fact.id, matchedKeys: ['手臂'] }])
  })

  it('多个 keys 同时命中时全部记录，便于排查召回', () => {
    const fact = makeFact({ keys: ['手臂', '伤'] })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '她手臂上的伤好了吗',
    })

    expect(hits[0]?.matchedKeys).toEqual(['手臂', '伤'])
  })

  it('提到实体别名时召回关于该实体的事实', () => {
    const aliria = makeEntity({ name: '艾莉亚', aliases: ['红发女人'] })
    const fact = makeFact({ entityId: aliria.id, keys: [] })

    const hits = scanTriggers(visible({ entities: [aliria], facts: [fact] }), {
      ...options,
      currentInput: '那个红发女人去哪了',
    })

    expect(hits.map((hit) => hit.id)).toEqual([fact.id])
    expect(hits[0]?.matchedKeys).toEqual(['红发女人'])
  })

  it('关系的任一端实体被提及即命中', () => {
    const aliria = makeEntity({ name: '艾莉亚' })
    const player = makeEntity({ name: '你' })
    const relation = makeRelation({
      fromEntityId: aliria.id,
      toEntityId: player.id,
      keys: [],
    })

    const hits = scanTriggers(visible({ entities: [aliria, player], relations: [relation] }), {
      ...options,
      currentInput: '艾莉亚还信我吗',
    })

    expect(hits).toEqual([{ source: 'relation', id: relation.id, matchedKeys: ['艾莉亚'] }])
  })

  it('扫描最近 scanDepth 轮的原文，不只看当前输入', () => {
    const fact = makeFact({ keys: ['地窖'] })
    const turns = [makeTurn({ seq: 9, content: '我们下到地窖' }), makeTurn({ seq: 10, content: '好黑' })]

    const hits = scanTriggers(visible({ facts: [fact], turns }), options)

    expect(hits).toHaveLength(1)
  })

  it('scanDepth 之外的轮次不扫（防止越玩越慢）', () => {
    const fact = makeFact({ keys: ['地窖'] })
    const turns = [makeTurn({ seq: 2, content: '我们下到地窖' }), makeTurn({ seq: 10, content: '好黑' })]

    const hits = scanTriggers(visible({ facts: [fact], turns }), options)

    expect(hits).toEqual([])
  })

  it('always 条目不返回（属于必选池，避免重复计费）', () => {
    const fact = makeFact({ keys: ['手臂'], always: true })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '她的手臂',
    })

    expect(hits).toEqual([])
  })

  it('既无 keys 命中也未提及实体则不命中', () => {
    const fact = makeFact({ keys: ['手臂'] })

    const hits = scanTriggers(visible({ facts: [fact] }), {
      ...options,
      currentInput: '天气不错',
    })

    expect(hits).toEqual([])
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/trigger.test.ts`
Expected: FAIL —— 找不到 `../src/trigger.js`

- [ ] **Step 3: 实现**

`packages/core/src/trigger.ts`：

```ts
import type { Entity } from './types/index.js'
import type { VisibleState } from './visibility.js'

export interface TriggerOptions {
  atSeq: number
  /** 往回扫多少轮原文。不限定会导致整局历史都被扫，越玩越慢 */
  scanDepth: number
  currentInput: string
}

export interface TriggerHit {
  source: 'fact' | 'relation'
  id: number
  matchedKeys: string[]
}

function buildScanText(visible: VisibleState, options: TriggerOptions): string {
  const earliest = options.atSeq - options.scanDepth + 1
  const recent = visible.turns
    .filter((turn) => turn.seq >= earliest && turn.seq <= options.atSeq)
    .map((turn) => turn.content)
  return [...recent, options.currentInput].join('\n')
}

function mentionTerms(entity: Entity | undefined): string[] {
  if (entity === undefined) return []
  return [entity.name, ...entity.aliases]
}

function matchAll(terms: readonly string[], scanText: string): string[] {
  return terms.filter((term) => term !== '' && scanText.includes(term))
}

export function scanTriggers(visible: VisibleState, options: TriggerOptions): TriggerHit[] {
  const scanText = buildScanText(visible, options)
  const entityById = new Map(visible.entities.map((entity) => [entity.id, entity]))
  const hits: TriggerHit[] = []

  for (const fact of visible.facts) {
    if (fact.always) continue
    const matchedKeys = [
      ...matchAll(fact.keys, scanText),
      ...matchAll(mentionTerms(entityById.get(fact.entityId)), scanText),
    ]
    if (matchedKeys.length > 0) {
      hits.push({ source: 'fact', id: fact.id, matchedKeys })
    }
  }

  for (const relation of visible.relations) {
    if (relation.always) continue
    const matchedKeys = [
      ...matchAll(relation.keys, scanText),
      ...matchAll(mentionTerms(entityById.get(relation.fromEntityId)), scanText),
      ...matchAll(mentionTerms(entityById.get(relation.toEntityId)), scanText),
    ]
    if (matchedKeys.length > 0) {
      hits.push({ source: 'relation', id: relation.id, matchedKeys })
    }
  }

  return hits
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './trigger.js'
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core
git commit -m "feat(core): 关键词与实体别名触发扫描，限定 scanDepth"
```

---

### Task 5: 预算分账与截断（管线第 6 步）

**本任务直接实现验收条款 6**：`dropped[]` 中不含 `always` 条目与铁律。

**Files:**
- Create: `packages/core/src/budget.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/budget.test.ts`

**Interfaces:**
- Consumes: `BudgetConfig`、`PlannedItem`、`DroppedItem`、`BucketUsage`、`BUDGET_BUCKETS`（Task 1）
- Produces:
  - `type Candidate = PlannedItem`（同形状，语义上是「尚未定夺的候选」）
  - `interface AllocationResult { selected: PlannedItem[]; dropped: DroppedItem[]; usage: Record<BudgetBucket, BucketUsage> }`
  - `allocateBudget(candidates: Candidate[], budget: BudgetConfig): AllocationResult`

**分账规则（PRD §6.3）：**
1. `hardRules` 桶不受限，全部入选，但仍记录 `used`
2. 其余四桶各自额度 = `floor(total × share)`
3. **必选池先占预算**：`always` 条目与铁律无条件入选，即使超出本桶额度
4. 桶内其余条目按 `order` 升序累加，超额则丢弃
5. **未用满的额度可让渡**：全部桶分配完后，把剩余总额按 `order` 升序补给被丢弃的条目——避免浪费，但不能无限侵占（上限就是全局剩余）

- [ ] **Step 1: 写失败测试**

`packages/core/test/budget.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { allocateBudget, type Candidate } from '../src/budget.js'
import type { BudgetConfig } from '../src/types/index.js'
import { resetIds } from './fixtures.js'

beforeEach(resetIds)

const budget: BudgetConfig = {
  total: 1000,
  shares: { recent: 0.5, memory: 0.25, summary: 0.15, lore: 0.1 },
}

let candidateId = 0
function candidate(overrides: Partial<Candidate> = {}): Candidate {
  candidateId += 1
  return {
    source: 'fact',
    id: candidateId,
    content: '内容',
    tokenCount: 100,
    bucket: 'memory',
    reason: 'keyword',
    matchedKeys: [],
    position: 'atDepth',
    depth: 2,
    order: 100,
    believedByName: null,
    ...overrides,
  }
}

describe('allocateBudget 的额度控制', () => {
  it('memory 桶额度为 250，第三条 100token 的条目被砍', () => {
    const items = [candidate(), candidate(), candidate()]

    const result = allocateBudget(items, budget)

    expect(result.selected).toHaveLength(2)
    expect(result.dropped).toHaveLength(1)
    expect(result.usage.memory).toEqual({ limit: 250, used: 200 })
  })

  it('桶内按 order 升序保留，被砍的是 order 大的', () => {
    const keep = candidate({ order: 1, tokenCount: 200 })
    const cut = candidate({ order: 999, tokenCount: 200 })

    const result = allocateBudget([cut, keep], budget)

    expect(result.selected.map((item) => item.id)).toEqual([keep.id])
    expect(result.dropped.map((item) => item.id)).toEqual([cut.id])
  })

  it('被砍条目记录桶名与原因，不静默丢弃', () => {
    const result = allocateBudget([candidate({ tokenCount: 9999 })], budget)

    expect(result.dropped[0]).toMatchObject({
      bucket: 'memory',
      reason: 'budgetExceeded',
    })
  })
})

describe('allocateBudget 的必选池（验收条款 6）', () => {
  it('铁律永不被砍，即使远超总预算', () => {
    const rule = candidate({ bucket: 'hardRules', reason: 'hardRule', tokenCount: 99999 })

    const result = allocateBudget([rule], budget)

    expect(result.selected.map((item) => item.id)).toEqual([rule.id])
    expect(result.dropped).toEqual([])
  })

  it('always 条目永不被砍，即使超出本桶额度', () => {
    const pinned = [
      candidate({ reason: 'always', tokenCount: 200 }),
      candidate({ reason: 'always', tokenCount: 200 }),
    ]

    const result = allocateBudget(pinned, budget)

    expect(result.dropped).toEqual([])
    expect(result.usage.memory.used).toBe(400)
  })

  it('必选池挤满后，同桶的关键词条目被砍', () => {
    const pinned = candidate({ reason: 'always', tokenCount: 250 })
    const triggered = candidate({ reason: 'keyword', tokenCount: 100 })

    const result = allocateBudget([pinned, triggered], budget)

    expect(result.selected.map((item) => item.id)).toEqual([pinned.id])
    expect(result.dropped.map((item) => item.id)).toEqual([triggered.id])
  })
})

describe('allocateBudget 的额度让渡', () => {
  it('其他桶没用满时，剩余额度补给被丢弃的条目', () => {
    // memory 额度 250，三条各 100 会砍掉一条；
    // recent/summary/lore 全空，剩余 750，足够补回
    const items = [candidate(), candidate(), candidate()]

    const result = allocateBudget(items, budget)

    expect(result.selected).toHaveLength(3)
    expect(result.dropped).toEqual([])
  })

  it('让渡也不够时仍有条目被砍，且总量不超 total', () => {
    const items = Array.from({ length: 20 }, () => candidate({ tokenCount: 100 }))

    const result = allocateBudget(items, budget)

    const used = result.selected.reduce((sum, item) => sum + item.tokenCount, 0)
    expect(used).toBeLessThanOrEqual(budget.total)
    expect(result.dropped.length).toBeGreaterThan(0)
  })

  it('让渡按 order 升序补，优先级高的先回来', () => {
    const items = [
      candidate({ order: 1, tokenCount: 200, bucket: 'summary' }),
      candidate({ order: 2, tokenCount: 200, bucket: 'summary' }),
      candidate({ order: 3, tokenCount: 200, bucket: 'summary' }),
    ]

    // summary 额度 150，三条全部超额；让渡后按 order 补
    const result = allocateBudget(items, budget)

    expect(result.selected.map((item) => item.order)).toEqual([1, 2, 3])
  })

  it('铁律的消耗不占其他桶的额度', () => {
    const rule = candidate({ bucket: 'hardRules', reason: 'hardRule', tokenCount: 900 })
    const facts = [candidate({ tokenCount: 100 }), candidate({ tokenCount: 100 })]

    const result = allocateBudget([rule, ...facts], budget)

    expect(result.dropped).toEqual([])
    expect(result.usage.hardRules.used).toBe(900)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/budget.test.ts`
Expected: FAIL —— 找不到 `../src/budget.js`

- [ ] **Step 3: 实现**

`packages/core/src/budget.ts`：

```ts
import {
  BUDGET_BUCKETS,
  type BucketUsage,
  type BudgetBucket,
  type BudgetConfig,
  type DroppedItem,
  type PlannedItem,
  type ShareableBucket,
} from './types/index.js'

/** 尚未定夺的候选，形状与入选项一致 */
export type Candidate = PlannedItem

export interface AllocationResult {
  selected: PlannedItem[]
  dropped: DroppedItem[]
  usage: Record<BudgetBucket, BucketUsage>
}

function isMandatory(candidate: Candidate): boolean {
  return candidate.bucket === 'hardRules' || candidate.reason === 'always'
}

function bucketLimit(bucket: BudgetBucket, budget: BudgetConfig): number {
  if (bucket === 'hardRules') return Number.POSITIVE_INFINITY
  return Math.floor(budget.total * budget.shares[bucket as ShareableBucket])
}

function toDropped(candidate: Candidate): DroppedItem {
  return {
    source: candidate.source,
    id: candidate.id,
    tokenCount: candidate.tokenCount,
    bucket: candidate.bucket,
    reason: 'budgetExceeded',
  }
}

export function allocateBudget(
  candidates: Candidate[],
  budget: BudgetConfig,
): AllocationResult {
  const usage = Object.fromEntries(
    BUDGET_BUCKETS.map((bucket) => [bucket, { limit: bucketLimit(bucket, budget), used: 0 }]),
  ) as Record<BudgetBucket, BucketUsage>

  const selected: PlannedItem[] = []
  const overflow: Candidate[] = []

  // 第一遍：必选池无条件入选
  for (const candidate of candidates.filter(isMandatory)) {
    selected.push(candidate)
    usage[candidate.bucket].used += candidate.tokenCount
  }

  // 第二遍：其余条目在本桶额度内按 order 升序入选
  const optional = candidates
    .filter((candidate) => !isMandatory(candidate))
    .sort((left, right) => left.order - right.order)

  for (const candidate of optional) {
    const bucket = usage[candidate.bucket]
    if (bucket.used + candidate.tokenCount <= bucket.limit) {
      selected.push(candidate)
      bucket.used += candidate.tokenCount
    } else {
      overflow.push(candidate)
    }
  }

  // 第三遍：把没用满的额度让渡给被丢弃的条目，按 order 升序补。
  // 上限是全局剩余，所以不会无限侵占他人份额。
  const spentUnderBudget = BUDGET_BUCKETS.filter((bucket) => bucket !== 'hardRules').reduce(
    (sum, bucket) => sum + usage[bucket].used,
    0,
  )
  let leftover = budget.total - spentUnderBudget
  const dropped: DroppedItem[] = []

  for (const candidate of overflow) {
    if (candidate.tokenCount <= leftover) {
      selected.push(candidate)
      usage[candidate.bucket].used += candidate.tokenCount
      leftover -= candidate.tokenCount
    } else {
      dropped.push(toDropped(candidate))
    }
  }

  return { selected, dropped, usage }
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './budget.js'
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core
git commit -m "feat(core): 预算分账、必选池保护与额度让渡"
```

---

### Task 6: 消息渲染与 assemble 串联（管线成型）

把前三个任务串成六步管线，产出 `ContextPlan`。

**Files:**
- Create: `packages/core/src/messages.ts`
- Create: `packages/core/src/assemble.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/messages.test.ts`
- Test: `packages/core/test/assemble.test.ts`

**Interfaces:**
- Consumes: `filterVisible`（T3）、`scanTriggers`（T4）、`allocateBudget`（T5）、`countTokens`（T2）
- Produces:
  - `renderMessages(selected: PlannedItem[], input: string): Message[]`
  - `interface AssembleOptions { atSeq: number; mode: PlayMode; viewpointEntityId: number | null; budget: BudgetConfig; scanDepth: number }`
  - `assemble(state: SessionState, input: string, options: AssembleOptions): ContextPlan`

**渲染规则（PRD §6.4）：**
- `systemTop` → 首条 system 消息
- `afterCharacter` → 紧随其后的第二条 system 消息
- `beforeSummary` → 第三条 system 消息
- `atDepth` → 插到消息数组倒数第 `depth` 位。**「你左臂还伤着」这类当下状态必须贴近当前对话，放几千 token 之前会被冲淡**
- `believedByName` 非 null 的条目渲染成 `「{名字}认为：{内容}」`，客观条目直接渲染原文——这是 ensemble 模式不过滤 `believedBy` 的配套动作
- 玩家输入始终是最后一条 `user` 消息

- [ ] **Step 1: 写渲染的失败测试**

`packages/core/test/messages.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { renderMessages } from '../src/messages.js'
import type { PlannedItem } from '../src/types/index.js'

function item(overrides: Partial<PlannedItem> = {}): PlannedItem {
  return {
    source: 'fact',
    id: 1,
    content: '左臂骨裂',
    tokenCount: 10,
    bucket: 'memory',
    reason: 'keyword',
    matchedKeys: [],
    position: 'atDepth',
    depth: 1,
    order: 100,
    believedByName: null,
    ...overrides,
  }
}

describe('renderMessages', () => {
  it('玩家输入是最后一条 user 消息', () => {
    const messages = renderMessages([], '我推开那扇门')

    expect(messages.at(-1)).toEqual({ role: 'user', content: '我推开那扇门' })
  })

  it('systemTop 排在 afterCharacter 之前', () => {
    const messages = renderMessages(
      [
        item({ id: 2, content: '角色设定', position: 'afterCharacter' }),
        item({ id: 1, content: '世界观', position: 'systemTop' }),
      ],
      '走',
    )

    const systemText = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n')
    expect(systemText.indexOf('世界观')).toBeLessThan(systemText.indexOf('角色设定'))
  })

  it('atDepth 且 depth=1 的条目紧贴玩家输入之前', () => {
    const messages = renderMessages([item({ content: '左臂还伤着', depth: 1 })], '我举起剑')

    expect(messages.at(-2)?.content).toContain('左臂还伤着')
    expect(messages.at(-1)?.content).toBe('我举起剑')
  })

  it('believedByName 非空时渲染成归属标注', () => {
    const messages = renderMessages(
      [item({ content: '玩家是铁匠', believedByName: '守卫' })],
      '你好',
    )

    const rendered = messages.map((message) => message.content).join('\n')
    expect(rendered).toContain('守卫认为：玩家是铁匠')
  })

  it('客观条目不加归属前缀', () => {
    const messages = renderMessages([item({ content: '玩家是王子' })], '你好')

    const rendered = messages.map((message) => message.content).join('\n')
    expect(rendered).toContain('玩家是王子')
    expect(rendered).not.toContain('认为：')
  })

  it('没有任何条目时也返回合法消息数组', () => {
    expect(renderMessages([], '嗯')).toEqual([{ role: 'user', content: '嗯' }])
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/messages.test.ts`
Expected: FAIL —— 找不到 `../src/messages.js`

- [ ] **Step 3: 实现渲染**

`packages/core/src/messages.ts`：

```ts
import type { InjectPosition, Message, PlannedItem } from './types/index.js'

const SYSTEM_ORDER: readonly InjectPosition[] = ['systemTop', 'afterCharacter', 'beforeSummary']

/**
 * believedBy 非空的条目必须带归属标注。ensemble 模式下一个 AI 分饰多角，
 * 它需要知道「守卫以为你是铁匠」，但不能把这条当成客观事实。
 */
function renderContent(item: PlannedItem): string {
  if (item.believedByName === null) return item.content
  return `${item.believedByName}认为：${item.content}`
}

function sortByOrder(items: PlannedItem[]): PlannedItem[] {
  return [...items].sort((left, right) => left.order - right.order)
}

export function renderMessages(selected: PlannedItem[], input: string): Message[] {
  const messages: Message[] = []

  for (const position of SYSTEM_ORDER) {
    const block = sortByOrder(selected.filter((item) => item.position === position))
    if (block.length === 0) continue
    messages.push({ role: 'system', content: block.map(renderContent).join('\n') })
  }

  messages.push({ role: 'user', content: input })

  // atDepth：按 depth 降序插入，depth 越小越靠后（越贴近当前输入）
  const atDepth = [...selected.filter((item) => item.position === 'atDepth')].sort(
    (left, right) => (right.depth ?? 0) - (left.depth ?? 0),
  )
  for (const item of atDepth) {
    const depth = Math.max(1, item.depth ?? 1)
    const insertAt = Math.max(0, messages.length - depth)
    messages.splice(insertAt, 0, { role: 'system', content: renderContent(item) })
  }

  return messages
}
```

- [ ] **Step 4: 写 assemble 的失败测试**

`packages/core/test/assemble.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { assemble } from '../src/assemble.js'
import { DEFAULT_BUDGET } from '../src/types/index.js'
import {
  makeEntity,
  makeFact,
  makeLore,
  makeState,
  makeSummary,
  makeTurn,
  resetIds,
} from './fixtures.js'

beforeEach(resetIds)

const options = {
  atSeq: 10,
  mode: 'ensemble' as const,
  viewpointEntityId: null,
  budget: DEFAULT_BUDGET,
  scanDepth: 3,
}

describe('assemble 的必选池', () => {
  it('铁律必定入选且落在 hardRules 桶', () => {
    const rule = makeLore({ hard: true, forbid: ['枪'], content: '本世界没有火器' })
    const state = makeState({ lore: [rule] })

    const plan = assemble(state, '我掏出武器', options)

    const chosen = plan.selected.find((item) => item.source === 'lore' && item.id === rule.id)
    expect(chosen?.bucket).toBe('hardRules')
    expect(chosen?.reason).toBe('hardRule')
  })

  it('always 的事实必定入选，理由记为 always', () => {
    const fact = makeFact({ always: true, keys: [] })
    const state = makeState({ facts: [fact] })

    const plan = assemble(state, '随便说点什么', options)

    expect(plan.selected.find((item) => item.id === fact.id)?.reason).toBe('always')
  })

  it('钉住的实体注入其 description', () => {
    const entity = makeEntity({ pinned: true, description: '红发，左手有旧伤' })
    const state = makeState({ entities: [entity] })

    const plan = assemble(state, '走', options)

    const chosen = plan.selected.find((item) => item.source === 'entity')
    expect(chosen?.content).toContain('红发')
  })

  it('未钉住且无 description 的实体不注入', () => {
    const state = makeState({ entities: [makeEntity({ pinned: false })] })

    const plan = assemble(state, '走', options)

    expect(plan.selected.filter((item) => item.source === 'entity')).toEqual([])
  })
})

describe('assemble 的触发与近场', () => {
  it('关键词命中的事实入选，并记录命中的词', () => {
    const fact = makeFact({ keys: ['手臂'] })
    const state = makeState({ facts: [fact] })

    const plan = assemble(state, '她的手臂怎么了', options)

    const chosen = plan.selected.find((item) => item.id === fact.id)
    expect(chosen?.reason).toBe('keyword')
    expect(chosen?.matchedKeys).toEqual(['手臂'])
  })

  it('未命中的事实既不入选也不出现在 dropped（从未进入候选池）', () => {
    const fact = makeFact({ keys: ['手臂'] })
    const state = makeState({ facts: [fact] })

    const plan = assemble(state, '天气不错', options)

    expect(plan.selected.some((item) => item.id === fact.id)).toBe(false)
    expect(plan.dropped.some((item) => item.id === fact.id)).toBe(false)
  })

  it('近场原文按 seq 倒序取，落在 recent 桶', () => {
    const state = makeState({
      turns: [makeTurn({ seq: 9, content: '门开了' }), makeTurn({ seq: 10, content: '好黑' })],
    })

    const plan = assemble(state, '继续', options)

    const recent = plan.selected.filter((item) => item.bucket === 'recent')
    expect(recent).toHaveLength(2)
  })

  it('摘要落在 summary 桶', () => {
    const state = makeState({ summaries: [makeSummary({ coversToSeq: 5 })] })

    const plan = assemble(state, '继续', options)

    expect(plan.selected.filter((item) => item.bucket === 'summary')).toHaveLength(1)
  })
})

describe('assemble 的输出契约', () => {
  it('回填 atSeq / mode / viewpointEntityId', () => {
    const plan = assemble(makeState(), '走', options)

    expect(plan.atSeq).toBe(10)
    expect(plan.mode).toBe('ensemble')
    expect(plan.viewpointEntityId).toBeNull()
  })

  it('usage 覆盖全部五个桶', () => {
    const plan = assemble(makeState(), '走', options)

    expect(Object.keys(plan.usage).sort()).toEqual(
      ['hardRules', 'lore', 'memory', 'recent', 'summary'].sort(),
    )
  })

  it('messages 最后一条是玩家输入', () => {
    const plan = assemble(makeState(), '我推开那扇门', options)

    expect(plan.messages.at(-1)).toEqual({ role: 'user', content: '我推开那扇门' })
  })

  it('预算耗尽时被砍条目进 dropped，绝不静默丢弃', () => {
    const long = 'x'.repeat(200)
    const facts = Array.from({ length: 60 }, () =>
      makeFact({ keys: ['手臂'], content: long, order: 500 }),
    )
    const state = makeState({ facts })

    const plan = assemble(state, '她的手臂', {
      ...options,
      budget: { total: 300, shares: DEFAULT_BUDGET.shares },
    })

    expect(plan.dropped.length).toBeGreaterThan(0)
  })

  it('ensemble 模式下带 believedBy 的事实入选并带上归属名', () => {
    const guard = makeEntity({ name: '守卫' })
    const fact = makeFact({ believedBy: guard.id, content: '玩家是铁匠', always: true })
    const state = makeState({ entities: [guard], facts: [fact] })

    const plan = assemble(state, '你好', options)

    expect(plan.selected.find((item) => item.id === fact.id)?.believedByName).toBe('守卫')
  })

  it('相同输入产出相同结果（纯函数）', () => {
    const state = makeState({ facts: [makeFact({ keys: ['手臂'] })] })

    const first = assemble(state, '她的手臂', options)
    const second = assemble(state, '她的手臂', options)

    expect(first).toEqual(second)
  })
})
```

- [ ] **Step 5: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/assemble.test.ts`
Expected: FAIL —— 找不到 `../src/assemble.js`

- [ ] **Step 6: 实现 assemble**

`packages/core/src/assemble.ts`：

```ts
import { allocateBudget, type Candidate } from './budget.js'
import { renderMessages } from './messages.js'
import { countTokens } from './tokens.js'
import { scanTriggers } from './trigger.js'
import { filterVisible, type VisibleState } from './visibility.js'
import type {
  BudgetConfig,
  ContextPlan,
  Entity,
  PlayMode,
  SessionState,
} from './types/index.js'

export interface AssembleOptions {
  atSeq: number
  mode: PlayMode
  viewpointEntityId: number | null
  budget: BudgetConfig
  scanDepth: number
}

function nameOf(entityById: Map<number, Entity>, entityId: number | null): string | null {
  if (entityId === null) return null
  return entityById.get(entityId)?.name ?? null
}

function collectCandidates(
  visible: VisibleState,
  input: string,
  options: AssembleOptions,
): Candidate[] {
  const entityById = new Map(visible.entities.map((entity) => [entity.id, entity]))
  const candidates: Candidate[] = []

  // 第 2 步 必选池：铁律 / 常驻设定 / always 的事实关系 / 钉住的实体
  for (const entry of visible.lore) {
    candidates.push({
      source: 'lore',
      id: entry.id,
      content: entry.content,
      tokenCount: countTokens(entry.content),
      bucket: entry.hard ? 'hardRules' : 'lore',
      reason: entry.hard ? 'hardRule' : 'always',
      matchedKeys: [],
      position: entry.position,
      depth: entry.depth,
      order: entry.order,
      believedByName: null,
    })
  }

  for (const entity of visible.entities) {
    if (!entity.pinned || entity.description === null) continue
    candidates.push({
      source: 'entity',
      id: entity.id,
      content: `${entity.name}：${entity.description}`,
      tokenCount: countTokens(entity.description),
      bucket: 'memory',
      reason: 'always',
      matchedKeys: [],
      position: 'afterCharacter',
      depth: null,
      order: 20,
      believedByName: null,
    })
  }

  const alwaysFacts = visible.facts.filter((fact) => fact.always)
  const alwaysRelations = visible.relations.filter((relation) => relation.always)

  // 第 3 步 触发池
  const hits = scanTriggers(visible, {
    atSeq: options.atSeq,
    scanDepth: options.scanDepth,
    currentInput: input,
  })
  const hitByKey = new Map(hits.map((hit) => [`${hit.source}:${hit.id}`, hit.matchedKeys]))

  const triggeredFacts = visible.facts.filter((fact) => hitByKey.has(`fact:${fact.id}`))
  const triggeredRelations = visible.relations.filter((relation) =>
    hitByKey.has(`relation:${relation.id}`),
  )

  for (const fact of [...alwaysFacts, ...triggeredFacts]) {
    candidates.push({
      source: 'fact',
      id: fact.id,
      content: fact.content,
      tokenCount: countTokens(fact.content),
      bucket: 'memory',
      reason: fact.always ? 'always' : 'keyword',
      matchedKeys: hitByKey.get(`fact:${fact.id}`) ?? [],
      position: fact.position,
      depth: fact.depth,
      order: fact.order,
      believedByName: nameOf(entityById, fact.believedBy),
    })
  }

  for (const relation of [...alwaysRelations, ...triggeredRelations]) {
    candidates.push({
      source: 'relation',
      id: relation.id,
      content: relation.content,
      tokenCount: countTokens(relation.content),
      bucket: 'memory',
      reason: relation.always ? 'always' : 'keyword',
      matchedKeys: hitByKey.get(`relation:${relation.id}`) ?? [],
      position: relation.position,
      depth: relation.depth,
      order: relation.order,
      believedByName: nameOf(entityById, relation.believedBy),
    })
  }

  // 第 4 步 近场原文：越近的 order 越小，预算不足先砍最老的
  const byRecency = [...visible.turns].sort((left, right) => right.seq - left.seq)
  byRecency.forEach((turn, index) => {
    candidates.push({
      source: 'turn',
      id: turn.id,
      content: turn.speaker === null ? turn.content : `${turn.speaker}：${turn.content}`,
      tokenCount: turn.tokenCount,
      bucket: 'recent',
      reason: 'recent',
      matchedKeys: [],
      position: 'atDepth',
      depth: index + 1,
      order: index,
      believedByName: null,
    })
  })

  // 第 5 步 摘要：从近往远，层级越高越划算
  const bySpan = [...visible.summaries].sort((left, right) => right.coversToSeq - left.coversToSeq)
  bySpan.forEach((summary, index) => {
    candidates.push({
      source: 'summary',
      id: summary.id,
      content: summary.content,
      tokenCount: summary.tokenCount,
      bucket: 'summary',
      reason: 'summary',
      matchedKeys: [],
      position: 'beforeSummary',
      depth: null,
      order: index,
      believedByName: null,
    })
  })

  return candidates
}

export function assemble(
  state: SessionState,
  input: string,
  options: AssembleOptions,
): ContextPlan {
  // 第 1 步
  const visible = filterVisible(state, {
    atSeq: options.atSeq,
    mode: options.mode,
    viewpointEntityId: options.viewpointEntityId,
  })

  const candidates = collectCandidates(visible, input, options)

  // 第 6 步
  const { selected, dropped, usage } = allocateBudget(candidates, options.budget)

  return {
    atSeq: options.atSeq,
    mode: options.mode,
    viewpointEntityId: options.viewpointEntityId,
    selected,
    dropped,
    usage,
    messages: renderMessages(selected, input),
  }
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './messages.js'
export * from './assemble.js'
```

- [ ] **Step 7: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

- [ ] **Step 8: 提交**

```bash
git add packages/core
git commit -m "feat(core): 六步管线成型，assemble 产出 ContextPlan"
```

---

### Task 7: 压缩计划

**Files:**
- Create: `packages/core/src/compression.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/compression.test.ts`

**Interfaces:**
- Consumes: `SessionState`、`BudgetConfig`、`CompressionPlan`
- Produces:
  - `interface CompressionConfig { budget: BudgetConfig; summariesPerLevel: number }`
  - `planCompression(state: SessionState, config: CompressionConfig): CompressionPlan`

**规则（PRD §5.1）：**
- 近场额度 = `floor(budget.total × budget.shares.recent)`。**这与 assemble 的 recent 桶是同一个数，不是两个配置**——否则会出现「压缩认为该滚出去、拼装却判断还有余额」的自相矛盾
- 未压缩原文（`seq` 大于所有摘要的 `coversToSeq`）的 token 总和超过近场额度时触发
- 挑最老的若干轮，压到刚好让剩余部分落回额度内
- level 1 摘要数量达到 `summariesPerLevel` 时，改为合并它们生成 level 2，`turnSeqs` 为空、`sourceSummaryIds` 非空

- [ ] **Step 1: 写失败测试**

`packages/core/test/compression.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { planCompression } from '../src/compression.js'
import { DEFAULT_BUDGET } from '../src/types/index.js'
import { makeState, makeSummary, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

// 近场额度 = 1000 × 0.5 = 500
const config = {
  budget: { total: 1000, shares: DEFAULT_BUDGET.shares },
  summariesPerLevel: 4,
}

describe('planCompression 的触发条件', () => {
  it('未压缩原文在额度内则不压缩', () => {
    const state = makeState({
      currentSeq: 3,
      turns: [
        makeTurn({ seq: 1, tokenCount: 100 }),
        makeTurn({ seq: 2, tokenCount: 100 }),
        makeTurn({ seq: 3, tokenCount: 100 }),
      ],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
    expect(plan.reason).toBe('none')
    expect(plan.turnSeqs).toEqual([])
  })

  it('超过近场额度时压缩最老的若干轮', () => {
    const state = makeState({
      currentSeq: 4,
      turns: [
        makeTurn({ seq: 1, tokenCount: 200 }),
        makeTurn({ seq: 2, tokenCount: 200 }),
        makeTurn({ seq: 3, tokenCount: 200 }),
        makeTurn({ seq: 4, tokenCount: 200 }),
      ],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(true)
    expect(plan.reason).toBe('recentOverBudget')
    expect(plan.turnSeqs).toEqual([1, 2, 3])
    expect(plan.targetLevel).toBe(1)
  })

  it('已被摘要覆盖的轮次不再参与计算', () => {
    const state = makeState({
      currentSeq: 4,
      summaries: [makeSummary({ level: 1, coversFromSeq: 1, coversToSeq: 3 })],
      turns: [
        makeTurn({ seq: 1, tokenCount: 200 }),
        makeTurn({ seq: 2, tokenCount: 200 }),
        makeTurn({ seq: 3, tokenCount: 200 }),
        makeTurn({ seq: 4, tokenCount: 200 }),
      ],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
  })

  it('按 token 触发而非轮数：一条超长独白也会触发', () => {
    const state = makeState({
      currentSeq: 1,
      turns: [makeTurn({ seq: 1, tokenCount: 900 })],
    })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(true)
  })
})

describe('planCompression 的分层', () => {
  it('level 1 摘要达到阈值时合并成 level 2', () => {
    const summaries = [1, 2, 3, 4].map((index) =>
      makeSummary({
        level: 1,
        coversFromSeq: index * 10 - 9,
        coversToSeq: index * 10,
      }),
    )
    const state = makeState({ currentSeq: 40, summaries })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(true)
    expect(plan.reason).toBe('summariesOverThreshold')
    expect(plan.targetLevel).toBe(2)
    expect(plan.turnSeqs).toEqual([])
    expect(plan.sourceSummaryIds).toEqual(summaries.map((summary) => summary.id))
  })

  it('已合并成 level 2 的 level 1 摘要不再重复合并', () => {
    const merged = [1, 2, 3, 4].map((index) =>
      makeSummary({ level: 1, coversFromSeq: index * 10 - 9, coversToSeq: index * 10 }),
    )
    const parent = makeSummary({
      level: 2,
      coversFromSeq: 1,
      coversToSeq: 40,
      sourceSummaryIds: merged.map((summary) => summary.id),
    })
    const state = makeState({ currentSeq: 40, summaries: [...merged, parent] })

    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/compression.test.ts`
Expected: FAIL —— 找不到 `../src/compression.js`

- [ ] **Step 3: 实现**

`packages/core/src/compression.ts`：

```ts
import type { BudgetConfig, CompressionPlan, SessionState, Summary } from './types/index.js'

export interface CompressionConfig {
  budget: BudgetConfig
  /** 同层摘要累积到这个数量就合并成上一层 */
  summariesPerLevel: number
}

const IDLE: CompressionPlan = {
  shouldCompress: false,
  reason: 'none',
  turnSeqs: [],
  sourceSummaryIds: [],
  targetLevel: 1,
}

/** 近场额度。与 assemble 的 recent 桶共用同一个数，见 PRD §5.1 */
function recentLimit(budget: BudgetConfig): number {
  return Math.floor(budget.total * budget.shares.recent)
}

function coveredThrough(summaries: Summary[]): number {
  return summaries.reduce((furthest, summary) => Math.max(furthest, summary.coversToSeq), 0)
}

function unmergedAtLevel(summaries: Summary[], level: number): Summary[] {
  const alreadyMerged = new Set(
    summaries.flatMap((summary) => (summary.level > level ? summary.sourceSummaryIds : [])),
  )
  return summaries
    .filter((summary) => summary.level === level && !alreadyMerged.has(summary.id))
    .sort((left, right) => left.coversFromSeq - right.coversFromSeq)
}

export function planCompression(
  state: SessionState,
  config: CompressionConfig,
): CompressionPlan {
  // 优先处理分层合并：同层摘要堆积比近场超标更划算先解决
  const level1 = unmergedAtLevel(state.summaries, 1)
  if (level1.length >= config.summariesPerLevel) {
    return {
      shouldCompress: true,
      reason: 'summariesOverThreshold',
      turnSeqs: [],
      sourceSummaryIds: level1.map((summary) => summary.id),
      targetLevel: 2,
    }
  }

  const boundary = coveredThrough(state.summaries)
  const uncovered = state.turns
    .filter((turn) => turn.seq > boundary)
    .sort((left, right) => left.seq - right.seq)

  const limit = recentLimit(config.budget)
  let total = uncovered.reduce((sum, turn) => sum + turn.tokenCount, 0)
  if (total <= limit) return IDLE

  // 从最老的往后压，压到剩余部分落回额度内
  const toCompress: number[] = []
  for (const turn of uncovered) {
    if (total <= limit) break
    toCompress.push(turn.seq)
    total -= turn.tokenCount
  }

  return {
    shouldCompress: true,
    reason: 'recentOverBudget',
    turnSeqs: toCompress,
    sourceSummaryIds: [],
    targetLevel: 1,
  }
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './compression.js'
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core
git commit -m "feat(core): 压缩计划，按 token 触发并支持分层合并"
```

---

### Task 8: 抽取落地 —— 引用校验与矛盾消解

本任务承载两条 PRD 里最重要的规则：**§9.5 引用校验拦幻觉**、**§5.3 矛盾时不删旧的**。

**Files:**
- Create: `packages/core/src/extraction.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/extraction.test.ts`

**Interfaces:**
- Consumes: `SessionState`、`StateChange`、`FactDraft`、`RelationDraft`、`EntityRef`
- Produces:
  - `interface ExtractedFact { entityName: string; content: string; keys: string[]; believedByName: string | null; sourceTurn: number; sourceQuote: string; supersedesFactId: number | null }`
  - `interface ExtractedRelation { fromEntityName: string; toEntityName: string; kind: string; content: string; keys: string[]; believedByName: string | null; sourceTurn: number; sourceQuote: string; supersedesRelationId: number | null }`
  - `interface ExtractedSummary { level: number; coversFromSeq: number; coversToSeq: number; content: string; sourceSummaryIds: number[]; tokenCount: number }`
  - `interface Extraction { summary: ExtractedSummary | null; facts: ExtractedFact[]; relations: ExtractedRelation[] }`
  - `applyExtraction(state: SessionState, extraction: Extraction, atSeq: number): StateChange[]`

**规则：**
1. **引用校验**：`sourceQuote` 必须出现在 `sourceTurn` 那一轮的原文里。找不到 → 产出 `quarantineFact`（`enabled: false`、`confidence: 'low'`），**不产出正常 insert**
2. 未知实体名 → 先产出 `insertEntity`，事实用 `{ kind: 'temp', tempId }` 引用它；同一名字在一批里只建一次
3. `supersedesFactId` 指向已有事实 → 产出 `supersedeFact`（设 `validUntil = atSeq`、`supersededByTempId` 指向新事实），**旧事实不删除**
4. `supersedesFactId` 指向不存在的 id → 忽略该取代声明，新事实照常插入（抽取器可能记错 id，不该因此丢掉内容）
5. 新事实的 `validFrom = atSeq`，`validUntil = null`
6. `tempId` 必须确定性生成（如 `fact:0`、`entity:艾莉亚`），否则违反纯函数要求

- [ ] **Step 1: 写失败测试**

`packages/core/test/extraction.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { applyExtraction, type Extraction } from '../src/extraction.js'
import { makeEntity, makeFact, makeState, makeTurn, resetIds } from './fixtures.js'

beforeEach(resetIds)

function extraction(overrides: Partial<Extraction> = {}): Extraction {
  return { summary: null, facts: [], relations: [], ...overrides }
}

const quotedTurn = makeTurn({
  seq: 81,
  content: '她活动了一下手臂，痛得皱起眉。',
})

describe('applyExtraction 的引用校验（PRD §9.5）', () => {
  it('引用能在指定轮次找到时正常入库', () => {
    resetIds()
    const turn = makeTurn({ seq: 81, content: '她活动了一下手臂，痛得皱起眉。' })
    const entity = makeEntity({ name: '艾莉亚' })
    const state = makeState({ turns: [turn], entities: [entity] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂骨裂',
            keys: ['手臂'],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const inserted = changes.filter((change) => change.op === 'insertFact')
    expect(inserted).toHaveLength(1)
    expect(changes.some((change) => change.op === 'quarantineFact')).toBe(false)
  })

  it('引用在原文里找不到时隔离，不作为正常事实入库', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '她其实是龙',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '她展开了翅膀',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'insertFact')).toBe(false)
    const quarantined = changes.find((change) => change.op === 'quarantineFact')
    expect(quarantined).toBeDefined()
  })

  it('被隔离的事实 enabled=false 且 confidence=low，永不被注入', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '她其实是龙',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '凭空编造的引用',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const quarantined = changes.find((change) => change.op === 'quarantineFact')
    if (quarantined?.op !== 'quarantineFact') throw new Error('应产出 quarantineFact')
    expect(quarantined.fact.enabled).toBe(false)
    expect(quarantined.fact.confidence).toBe('low')
    expect(quarantined.reason).toBe('quoteNotFound')
  })

  it('sourceTurn 指向不存在的轮次同样视为校验失败', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '随便',
            keys: [],
            believedByName: null,
            sourceTurn: 999,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'quarantineFact')).toBe(true)
  })
})

describe('applyExtraction 的矛盾消解（PRD §5.3）', () => {
  it('取代旧事实时旧的不删除，只设 validUntil 与 supersededBy', () => {
    const entity = makeEntity({ name: '艾莉亚' })
    const old = makeFact({ entityId: entity.id, content: '左臂骨裂' })
    const state = makeState({ turns: [quotedTurn], entities: [entity], facts: [old] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂已痊愈',
            keys: ['手臂'],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: old.id,
          },
        ],
      }),
      82,
    )

    const supersede = changes.find((change) => change.op === 'supersedeFact')
    if (supersede?.op !== 'supersedeFact') throw new Error('应产出 supersedeFact')
    expect(supersede.factId).toBe(old.id)
    expect(supersede.validUntil).toBe(82)

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(supersede.supersededByTempId).toBe(insert.tempId)
    expect(changes.some((change) => change.op === 'deleteFact')).toBe(false)
  })

  it('新事实的 validFrom 为当前句号，validUntil 为 null', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂已痊愈',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(insert.fact.validFrom).toBe(82)
    expect(insert.fact.validUntil).toBeNull()
  })

  it('supersedesFactId 指向不存在的事实时忽略取代，内容照常保留', () => {
    const state = makeState({ turns: [quotedTurn], entities: [makeEntity({ name: '艾莉亚' })] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂已痊愈',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: 9999,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'supersedeFact')).toBe(false)
    expect(changes.some((change) => change.op === 'insertFact')).toBe(true)
  })
})

describe('applyExtraction 的实体解析', () => {
  it('已有实体用 existing 引用', () => {
    const entity = makeEntity({ name: '艾莉亚' })
    const state = makeState({ turns: [quotedTurn], entities: [entity] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '艾莉亚',
            content: '左臂骨裂',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(insert.fact.entity).toEqual({ kind: 'existing', id: entity.id })
  })

  it('未知实体先建再引用，同名只建一次', () => {
    const state = makeState({ turns: [quotedTurn] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '守卫',
            content: '守在城门',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
          {
            entityName: '守卫',
            content: '佩一把长矛',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.filter((change) => change.op === 'insertEntity')).toHaveLength(1)
    const inserts = changes.filter((change) => change.op === 'insertFact')
    expect(inserts).toHaveLength(2)
  })

  it('believedByName 解析成 EntityRef，实现「守卫认为玩家是铁匠」', () => {
    const guard = makeEntity({ name: '守卫' })
    const player = makeEntity({ name: '玩家' })
    const state = makeState({ turns: [quotedTurn], entities: [guard, player] })

    const changes = applyExtraction(
      state,
      extraction({
        facts: [
          {
            entityName: '玩家',
            content: '身份是铁匠',
            keys: [],
            believedByName: '守卫',
            sourceTurn: 81,
            sourceQuote: '痛得皱起眉',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    const insert = changes.find((change) => change.op === 'insertFact')
    if (insert?.op !== 'insertFact') throw new Error('应产出 insertFact')
    expect(insert.fact.believedBy).toEqual({ kind: 'existing', id: guard.id })
  })
})

describe('applyExtraction 的摘要与纯度', () => {
  it('摘要产出 insertSummary', () => {
    const state = makeState({ turns: [quotedTurn] })

    const changes = applyExtraction(
      state,
      extraction({
        summary: {
          level: 1,
          coversFromSeq: 1,
          coversToSeq: 20,
          content: '他们进了地窖。',
          sourceSummaryIds: [],
          tokenCount: 12,
        },
      }),
      82,
    )

    expect(changes.filter((change) => change.op === 'insertSummary')).toHaveLength(1)
  })

  it('相同输入产出完全相同的变更列表（tempId 必须确定性生成）', () => {
    const state = makeState({ turns: [quotedTurn] })
    const input = extraction({
      facts: [
        {
          entityName: '守卫',
          content: '守在城门',
          keys: [],
          believedByName: null,
          sourceTurn: 81,
          sourceQuote: '痛得皱起眉',
          supersedesFactId: null,
        },
      ],
    })

    expect(applyExtraction(state, input, 82)).toEqual(applyExtraction(state, input, 82))
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/extraction.test.ts`
Expected: FAIL —— 找不到 `../src/extraction.js`

- [ ] **Step 3: 实现**

`packages/core/src/extraction.ts`：

```ts
import { countTokens } from './tokens.js'
import type {
  EntityRef,
  FactDraft,
  RelationDraft,
  SessionState,
  StateChange,
} from './types/index.js'

export interface ExtractedFact {
  entityName: string
  content: string
  keys: string[]
  believedByName: string | null
  sourceTurn: number
  /** 必须是原文里真实存在的片段，否则视为幻觉 */
  sourceQuote: string
  supersedesFactId: number | null
}

export interface ExtractedRelation {
  fromEntityName: string
  toEntityName: string
  kind: string
  content: string
  keys: string[]
  believedByName: string | null
  sourceTurn: number
  sourceQuote: string
  supersedesRelationId: number | null
}

export interface ExtractedSummary {
  level: number
  coversFromSeq: number
  coversToSeq: number
  content: string
  sourceSummaryIds: number[]
  tokenCount: number
}

export interface Extraction {
  summary: ExtractedSummary | null
  facts: ExtractedFact[]
  relations: ExtractedRelation[]
}

/** 实体解析器。已有实体返回 existing，未知实体登记为待建并返回 temp */
class EntityResolver {
  private readonly existing: Map<string, number>
  private readonly pending = new Map<string, EntityRef>()
  private readonly creations: StateChange[] = []

  constructor(state: SessionState) {
    this.existing = new Map(state.entities.map((entity) => [entity.name, entity.id]))
  }

  resolve(name: string): EntityRef {
    const found = this.existing.get(name)
    if (found !== undefined) return { kind: 'existing', id: found }

    const already = this.pending.get(name)
    if (already !== undefined) return already

    const tempId = `entity:${name}`
    const reference: EntityRef = { kind: 'temp', tempId }
    this.pending.set(name, reference)
    this.creations.push({
      op: 'insertEntity',
      tempId,
      entity: {
        name,
        kind: 'person',
        aliases: [],
        description: null,
        pinned: false,
      },
    })
    return reference
  }

  resolveOptional(name: string | null): EntityRef | null {
    return name === null ? null : this.resolve(name)
  }

  takeCreations(): StateChange[] {
    return this.creations
  }
}

/**
 * 引用校验：抽取器声称的原文片段必须真的出现在它指定的那一轮里。
 * 便宜、确定、无需再调一次模型。见 PRD §9.5
 */
function quoteExists(state: SessionState, sourceTurn: number, sourceQuote: string): boolean {
  const turn = state.turns.find((candidate) => candidate.seq === sourceTurn)
  if (turn === undefined) return false
  if (sourceQuote === '') return false
  return turn.content.includes(sourceQuote)
}

function draftFact(
  extracted: ExtractedFact,
  resolver: EntityResolver,
  atSeq: number,
  trusted: boolean,
): FactDraft {
  return {
    entity: resolver.resolve(extracted.entityName),
    content: extracted.content,
    believedBy: resolver.resolveOptional(extracted.believedByName),
    keys: extracted.keys,
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: trusted,
    validFrom: atSeq,
    validUntil: null,
    supersededBy: null,
    sourceTurn: extracted.sourceTurn,
    sourceQuote: extracted.sourceQuote,
    confidence: trusted ? 'high' : 'low',
  }
}

function draftRelation(
  extracted: ExtractedRelation,
  resolver: EntityResolver,
  atSeq: number,
): RelationDraft {
  return {
    from: resolver.resolve(extracted.fromEntityName),
    to: resolver.resolve(extracted.toEntityName),
    kind: extracted.kind,
    content: extracted.content,
    believedBy: resolver.resolveOptional(extracted.believedByName),
    keys: extracted.keys,
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: atSeq,
    validUntil: null,
    supersededBy: null,
    sourceTurn: extracted.sourceTurn,
    sourceQuote: extracted.sourceQuote,
    confidence: 'high',
  }
}

export function applyExtraction(
  state: SessionState,
  extraction: Extraction,
  atSeq: number,
): StateChange[] {
  const resolver = new EntityResolver(state)
  const factChanges: StateChange[] = []
  const relationChanges: StateChange[] = []

  const knownFactIds = new Set(state.facts.map((fact) => fact.id))
  const knownRelationIds = new Set(state.relations.map((relation) => relation.id))

  extraction.facts.forEach((extracted, index) => {
    const tempId = `fact:${index}`
    const trusted = quoteExists(state, extracted.sourceTurn, extracted.sourceQuote)

    if (!trusted) {
      factChanges.push({
        op: 'quarantineFact',
        tempId,
        fact: draftFact(extracted, resolver, atSeq, false),
        reason: 'quoteNotFound',
      })
      return
    }

    factChanges.push({
      op: 'insertFact',
      tempId,
      fact: draftFact(extracted, resolver, atSeq, true),
    })

    // 抽取器可能记错 id；指向不存在的事实时忽略取代声明，但保留内容
    if (extracted.supersedesFactId !== null && knownFactIds.has(extracted.supersedesFactId)) {
      factChanges.push({
        op: 'supersedeFact',
        factId: extracted.supersedesFactId,
        validUntil: atSeq,
        supersededByTempId: tempId,
      })
    }
  })

  extraction.relations.forEach((extracted, index) => {
    const tempId = `relation:${index}`
    if (!quoteExists(state, extracted.sourceTurn, extracted.sourceQuote)) return

    relationChanges.push({
      op: 'insertRelation',
      tempId,
      relation: draftRelation(extracted, resolver, atSeq),
    })

    if (
      extracted.supersedesRelationId !== null &&
      knownRelationIds.has(extracted.supersedesRelationId)
    ) {
      relationChanges.push({
        op: 'supersedeRelation',
        relationId: extracted.supersedesRelationId,
        validUntil: atSeq,
        supersededByTempId: tempId,
      })
    }
  })

  const summaryChanges: StateChange[] =
    extraction.summary === null
      ? []
      : [
          {
            op: 'insertSummary',
            summary: {
              level: extraction.summary.level,
              coversFromSeq: extraction.summary.coversFromSeq,
              coversToSeq: extraction.summary.coversToSeq,
              content: extraction.summary.content,
              tokenCount:
                extraction.summary.tokenCount || countTokens(extraction.summary.content),
              sourceSummaryIds: extraction.summary.sourceSummaryIds,
            },
          },
        ]

  // 实体创建必须排在引用它们的事实之前
  return [...resolver.takeCreations(), ...factChanges, ...relationChanges, ...summaryChanges]
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './extraction.js'
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/core
git commit -m "feat(core): 抽取落地，引用校验拦幻觉、矛盾时保留旧事实"
```

---

### Task 9: 铁律硬拦

**Files:**
- Create: `packages/core/src/rules.ts`
- Modify: `packages/core/src/index.ts`
- Test: `packages/core/test/rules.test.ts`

**Interfaces:**
- Consumes: `LoreEntry`、`Violation`
- Produces: `checkHardRules(reply: string, lore: LoreEntry[]): Violation[]`

**规则（PRD §4.6）：**
- 只检查 `hard === true` 且 `enabled === true` 的条目
- 逐个 `forbid` 词做字面包含检查，命中即产出一条 `Violation`
- 同一条铁律命中多个禁则词时，每个词各产出一条（便于日志显示到底哪里违规）
- `forbid` 为空的铁律不产生任何违规——这是配置疏漏，不该静默通过检查却假装拦住了，因此**额外产出一条测试断言此行为被明确覆盖**

- [ ] **Step 1: 写失败测试**

`packages/core/test/rules.test.ts`：

```ts
import { beforeEach, describe, expect, it } from 'vitest'
import { checkHardRules } from '../src/rules.js'
import { makeLore, resetIds } from './fixtures.js'

beforeEach(resetIds)

describe('checkHardRules', () => {
  it('命中禁则词时报违规，并指出是哪条铁律、哪个词、在哪个位置', () => {
    const rule = makeLore({ hard: true, forbid: ['枪'], content: '本世界没有火器' })

    const violations = checkHardRules('他掏出一把枪指着你。', [rule])

    expect(violations).toEqual([
      { loreId: rule.id, rule: '本世界没有火器', matchedTerm: '枪', atIndex: 6 },
    ])
  })

  it('未命中时返回空数组', () => {
    const rule = makeLore({ hard: true, forbid: ['枪', '子弹'] })

    expect(checkHardRules('他抽出长剑。', [rule])).toEqual([])
  })

  it('背景设定（hard=false）不参与检查', () => {
    const soft = makeLore({ hard: false, forbid: ['枪'] })

    expect(checkHardRules('他掏出一把枪。', [soft])).toEqual([])
  })

  it('被停用的铁律不参与检查', () => {
    const disabled = makeLore({ hard: true, forbid: ['枪'], enabled: false })

    expect(checkHardRules('他掏出一把枪。', [disabled])).toEqual([])
  })

  it('同一条铁律命中多个禁则词时逐个报出', () => {
    const rule = makeLore({ hard: true, forbid: ['枪', '子弹'] })

    const violations = checkHardRules('他上了子弹，举起枪。', [rule])

    expect(violations.map((violation) => violation.matchedTerm)).toEqual(['枪', '子弹'])
  })

  it('多条铁律各自独立报出', () => {
    const noGuns = makeLore({ hard: true, forbid: ['枪'], content: '没有火器' })
    const noMagic = makeLore({ hard: true, forbid: ['法术'], content: '没有魔法' })

    const violations = checkHardRules('他用法术把枪变没了。', [noGuns, noMagic])

    expect(violations.map((violation) => violation.loreId)).toEqual([noGuns.id, noMagic.id])
  })

  it('forbid 为空的铁律不产生违规（配置疏漏，不是拦截成功）', () => {
    const misconfigured = makeLore({ hard: true, forbid: [] })

    expect(checkHardRules('他掏出一把枪。', [misconfigured])).toEqual([])
  })

  it('空回复不报违规', () => {
    const rule = makeLore({ hard: true, forbid: ['枪'] })

    expect(checkHardRules('', [rule])).toEqual([])
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/core/test/rules.test.ts`
Expected: FAIL —— 找不到 `../src/rules.js`

- [ ] **Step 3: 实现**

`packages/core/src/rules.ts`：

```ts
import type { LoreEntry, Violation } from './types/index.js'

/**
 * 铁律硬拦。这是内核里的纯函数，不能调 LLM，所以只做字面检查。
 *
 * 局限（PRD §4.6 已记录）：只能拦字面违规。模型写「会喷火的铁器」
 * 会绕过去。语义级校验需要额外一次 LLM 调用，属延后项，届时落在
 * runtime 层，不破坏内核纯度。
 */
export function checkHardRules(reply: string, lore: LoreEntry[]): Violation[] {
  if (reply === '') return []

  const violations: Violation[] = []

  for (const entry of lore) {
    if (!entry.hard || !entry.enabled) continue

    for (const term of entry.forbid) {
      if (term === '') continue
      const atIndex = reply.indexOf(term)
      if (atIndex === -1) continue
      violations.push({
        loreId: entry.id,
        rule: entry.content,
        matchedTerm: term,
        atIndex,
      })
    }
  }

  return violations
}
```

追加到 `packages/core/src/index.ts`：

```ts
export * from './rules.js'
```

- [ ] **Step 4: 跑测试确认通过并核对内核完整性**

Run: `pnpm vitest run packages/core/test`
Expected: 全部 PASS

Run: `pnpm typecheck`
Expected: 无错误

此时**验收条款 1-2 应当成立**：内核四个公开函数（`assemble` / `planCompression` / `applyExtraction` / `checkHardRules`）全部可断网单测，纯度守卫测试为其背书。

- [ ] **Step 5: 提交**

```bash
git add packages/core
git commit -m "feat(core): 铁律字面硬拦，内核四函数齐备"
```

---




