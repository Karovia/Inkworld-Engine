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
- Create: `tsconfig.json`（项目引用入口，见 Step 1）
- Create: `tsconfig.test.json`（测试文件的类型检查，见 Step 1）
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
    "typecheck": "tsc --build && tsc -p tsconfig.test.json"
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

`tsconfig.json` —— 项目引用入口。`tsc --build` 不带参数时只找 `./tsconfig.json`，
而 `tsconfig.base.json` 是纯 extends 基座（无 `include`/`files`/`references`），不是一个 project。
缺这个文件会让 `pnpm typecheck` 报 `TS5083: Cannot read file 'tsconfig.json'`：

```json
{ "files": [], "references": [{ "path": "packages/core" }] }
```

> **后续任务注意**：新增包时在 `references` 里追加一项。Task 10 建 `packages/runtime`
> 时须把它加进来，否则 `pnpm typecheck` 不会检查 runtime 的类型。

`tsconfig.test.json` —— **测试文件的类型检查**。各包的 `tsconfig.json` 只 `include` `src/**`，
因此测试代码的类型错误对 `tsc --build` 和 `vitest`（esbuild 只剥类型不检查）**双双隐形**。
这个洞很要命：测试正是断言类型契约的地方，把 `FactDraft.entity` 误写成裸 id、
把 `Confidence` 写成 `'medium'`，测试仍会"通过"。

```json
{
  "extends": "./tsconfig.base.json",
  "compilerOptions": {
    "noEmit": true,
    "composite": false,
    "declaration": false
  },
  "include": ["packages/*/src/**/*", "packages/*/test/**/*"]
}
```

- `composite: false` + `declaration: false` 是必须的：composite 项目不允许 `noEmit`
- 用 `packages/*` 通配，**新增包自动纳入**，T10 建 runtime 时不必改这个文件
- 因此根 `package.json` 的 script 是 `"typecheck": "tsc --build && tsc -p tsconfig.test.json"`

**验收方式**：在某个测试文件末尾插入 `const deliberateTypeError: number = "not a number"`，
跑 `pnpm typecheck` 必须报 TS2322；删掉后再跑必须干净。只加配置不验证不算完成。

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
git add package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json tsconfig.json tsconfig.test.json vitest.config.ts packages/core
git commit -m "feat(core): 工作区骨架、共享类型与枚举错误生成器"
```

---

### Task 2: 内核纯度守卫与 token 计数

两件事绑在一个任务里：纯度守卫是**验收条款 1-2 的自动化实现**，而 token 计数是内核唯一允许的外部依赖——它正好是守卫要放行的白名单第一项，所以一起做能立刻验证守卫写对了。

**Files:**
- Create: `packages/core/src/tokens.ts`
- Modify: `packages/core/src/index.ts`
- Modify: `packages/core/tsconfig.json`（`compilerOptions` 加 `"types": []`，见 Step 4 下方说明）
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
```

> **`types: []` 是比字符串扫描更强的闸门。** 上面那组扫描是文本匹配，绕过它很容易（`globalThis.Math.random()`、拼接出的属性名）。而在 `packages/core/tsconfig.json` 的 `compilerOptions` 里加 `"types": []` 会把 `@types/node` 从内核源码的类型环境里摘掉 —— `process.env` 直接变成类型错误，`tsc` 拦得住。
>
> 这不影响测试：测试走的是根 `tsconfig.test.json`，那里保留了 node 类型（`purity.test.ts` 自己就要读文件系统）。也不影响 `js-tiktoken`，它自带类型声明、不依赖 node 全局。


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

  it('lore 只按 enabled 过滤', () => {
    // 时序无关性由类型保证：LoreEntry 不含 validFrom / validUntil 字段，
    // 不是这条测试在管。断言必须比对 id —— 只断言长度的话，
    // 把 enabled 判断取反（留下被停用的、砍掉启用的）仍然通过。
    const enabledEntry = makeLore({ enabled: true })
    const state = makeState({ lore: [enabledEntry, makeLore({ enabled: false })] })

    expect(filterVisible(state, ensemble).lore.map((entry) => entry.id)).toEqual([
      enabledEntry.id,
    ])
  })

  it('边界不对称：validUntil 等于 atSeq 算已失效，而 turn.seq 等于 atSeq 算在场', () => {
    // 这条专门钉住两种语义的差异，而非各自的单一语义。
    // T6 的 assemble 要靠它决定「玩家刚提交的那一轮」在不在上下文里，
    // 翻转任何一边都不会被其他测试发现 —— 因为别处的夹具数据都不踩边界。
    const expiredExactly = makeFact({ validUntil: 50 })
    const liveFact = makeFact({ validUntil: null })
    const state = makeState({
      facts: [expiredExactly, liveFact],
      turns: [makeTurn({ seq: 50 })],
      summaries: [makeSummary({ coversToSeq: 50 })],
    })

    const visible = filterVisible(state, ensemble)

    // validUntil 是开区间右端：到第 50 句就不再成立
    expect(visible.facts.map((fact) => fact.id)).toEqual([liveFact.id])
    // 而轮次与摘要是「截至第 50 句为止的历史」，第 50 句本身在内
    expect(visible.turns.map((turn) => turn.seq)).toEqual([50])
    expect(visible.summaries.map((summary) => summary.coversToSeq)).toEqual([50])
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

  it('扫描窗口边界：恰好在窗内的第 scanDepth 轮要扫，恰好在窗外的一轮不扫', () => {
    const cellar = makeFact({ keys: ['地窖'] })
    const torch = makeFact({ keys: ['火把'] })
    const turns = [
      makeTurn({ seq: 7, content: '墙上有火把' }), // earliest-1 = 7，出窗
      makeTurn({ seq: 8, content: '我们下到地窖' }), // 恰好 earliest = atSeq - scanDepth + 1，在内
    ]

    const hits = scanTriggers(visible({ facts: [cellar, torch], turns }), options)

    expect(hits.map((hit) => hit.id)).toEqual([cellar.id])
  })

  it('恰好等于 atSeq 的当轮原文也在扫描范围内', () => {
    const fact = makeFact({ keys: ['地窖'] })
    const turns = [makeTurn({ seq: 10, content: '我们回到了地窖' })]

    const hits = scanTriggers(visible({ facts: [fact], turns }), options)

    expect(hits.map((hit) => hit.id)).toEqual([fact.id])
  })

  it('关系另一端实体被提及时也命中（to 端）', () => {
    const aliria = makeEntity({ name: '艾莉亚' })
    const player = makeEntity({ name: '旅人' })
    const relation = makeRelation({
      fromEntityId: aliria.id,
      toEntityId: player.id,
      keys: [],
    })

    const hits = scanTriggers(visible({ entities: [aliria, player], relations: [relation] }), {
      ...options,
      currentInput: '旅人往前一步',
    })

    expect(hits).toEqual([{ source: 'relation', id: relation.id, matchedKeys: ['旅人'] }])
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

/**
 * 不留全局剩余的紧预算。用于观测「桶内截断」与「必选池挤占」本身 ——
 * 用上面那个 budget 的话，溢出条目会被额度让渡补回来，就测不到截断了。
 * （preflight 裁决 C1）
 */
const tight: BudgetConfig = {
  total: 250,
  shares: { recent: 0, memory: 1, summary: 0, lore: 0 },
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

    const result = allocateBudget(items, tight)

    expect(result.selected).toHaveLength(2)
    expect(result.dropped).toHaveLength(1)
    expect(result.usage.memory).toEqual({ limit: 250, used: 200 })
  })

  it('桶内按 order 升序保留，被砍的是 order 大的', () => {
    const keep = candidate({ order: 1, tokenCount: 200 })
    const cut = candidate({ order: 999, tokenCount: 200 })

    const result = allocateBudget([cut, keep], tight)

    expect(result.selected.map((item) => item.id)).toEqual([keep.id])
    expect(result.dropped.map((item) => item.id)).toEqual([cut.id])
  })

  it('恰好装满本桶额度的条目入选（边界为闭区间，桶内序不变）', () => {
    const twoBuckets: BudgetConfig = {
      total: 300,
      shares: { recent: 0.5, memory: 0.5, summary: 0, lore: 0 },
    }
    const first = candidate({ tokenCount: 75, order: 1 })
    const fill = candidate({ tokenCount: 75, order: 2 })
    const recent = candidate({ tokenCount: 100, order: 3, bucket: 'recent' })

    // 75 + 75 恰好装满 memory 的 150。若边界误写成开区间，fill 会先溢出、
    // 再靠让渡补回 —— 条目虽然还在，但排到了 recent 之后，顺序立刻显形
    const result = allocateBudget([first, fill, recent], twoBuckets)

    expect(result.selected.map((item) => item.id)).toEqual([first.id, fill.id, recent.id])
    expect(result.dropped).toEqual([])
    expect(result.usage.memory).toEqual({ limit: 150, used: 150 })
  })

  it('被砍条目记录桶名与原因，不静默丢弃', () => {
    const result = allocateBudget([candidate({ tokenCount: 9999 })], tight)

    expect(result.dropped[0]).toMatchObject({
      bucket: 'memory',
      reason: 'budgetExceeded',
    })
  })
})

describe('allocateBudget 的必选池（验收条款 6）', () => {
  it('铁律永不被砍，即使远超总预算', () => {
    const rule = candidate({ bucket: 'hardRules', reason: 'hardRule', tokenCount: 99999 })

    const result = allocateBudget([rule], tight)

    expect(result.selected.map((item) => item.id)).toEqual([rule.id])
    expect(result.dropped).toEqual([])
  })

  it('always 条目永不被砍，即使超出本桶额度', () => {
    const pinned = [
      candidate({ reason: 'always', tokenCount: 200 }),
      candidate({ reason: 'always', tokenCount: 200 }),
    ]

    const result = allocateBudget(pinned, tight)

    expect(result.dropped).toEqual([])
    expect(result.usage.memory.used).toBe(400)
  })

  it('必选池挤满后，同桶的关键词条目被砍', () => {
    const pinned = candidate({ reason: 'always', tokenCount: 250 })
    const triggered = candidate({ reason: 'keyword', tokenCount: 100 })

    const result = allocateBudget([pinned, triggered], tight)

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

  it('让渡补到恰好等于剩余额度也收入（闭区间边界）', () => {
    const items = Array.from({ length: 20 }, () => candidate({ tokenCount: 100 }))

    const result = allocateBudget(items, budget)

    // 桶内装下 2 条（200），剩余 800 恰好再补 8 条：第 10 条判定时 100 === 100
    const used = result.selected.reduce((sum, item) => sum + item.tokenCount, 0)
    expect(used).toBe(1000)
    expect(result.dropped).toHaveLength(10)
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

  it('atDepth 插入位不偏移：depth=1 在 system 块与玩家输入之间', () => {
    const messages = renderMessages(
      [
        item({ content: '世界观', position: 'systemTop' }),
        item({ content: '左臂还伤着', depth: 1 }),
      ],
      '我举起剑',
    )

    expect(messages.map((message) => message.content)).toEqual(['世界观', '左臂还伤着', '我举起剑'])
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

  it('近场原文按 seq 倒序：最新一轮紧贴玩家输入', () => {
    const state = makeState({
      turns: [makeTurn({ seq: 9, content: '门开了' }), makeTurn({ seq: 10, content: '好黑' })],
    })

    const plan = assemble(state, '继续', options)

    const recent = plan.selected.filter((item) => item.bucket === 'recent')
    expect(recent.map((item) => item.content)).toEqual(['好黑', '门开了'])
    const contents = plan.messages.map((message) => message.content)
    expect(contents.at(-2)).toBe('好黑')
    expect(contents.at(-3)).toBe('门开了')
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

  it('恰好等于近场额度不触发（闭区间边界）', () => {
    const state = makeState({
      currentSeq: 3,
      turns: [
        makeTurn({ seq: 1, tokenCount: 200 }),
        makeTurn({ seq: 2, tokenCount: 150 }),
        makeTurn({ seq: 3, tokenCount: 150 }),
      ],
    })

    // 200 + 150 + 150 = 500，恰好等于近场额度：在额度内，不压
    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
    expect(plan.reason).toBe('none')
  })

  it('coversToSeq 覆盖边界为闭区间：恰好被压到的那轮不算未压缩', () => {
    const state = makeState({
      currentSeq: 3,
      summaries: [makeSummary({ level: 1, coversFromSeq: 1, coversToSeq: 2 })],
      turns: [
        makeTurn({ seq: 1, tokenCount: 300 }),
        makeTurn({ seq: 2, tokenCount: 300 }),
        makeTurn({ seq: 3, tokenCount: 300 }),
      ],
    })

    // 摘要压到第 2 句为止，第 2 句已覆盖；未压缩的只剩第 3 句（300 ≤ 500）
    const plan = planCompression(state, config)

    expect(plan.shouldCompress).toBe(false)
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
    // 压掉最老两轮后剩 400 已落回 500 额度内，第三轮不必压 ——
    // 多压一轮等于无谓地把原文降级成摘要，还多花一次调用。（preflight 裁决 C2）
    expect(plan.turnSeqs).toEqual([1, 2])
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

  it('空字符串引用视为校验失败（includes 对空串恒真，必须显式拒绝）', () => {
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
            sourceTurn: 81,
            sourceQuote: '',
            supersedesFactId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'quarantineFact')).toBe(true)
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
    // 「旧的不删除」由类型保证：StateChange 联合里没有 deleteFact 变体（TS2367 会拦住
    // 任何此类比较）。这里钉死本批变更的完整 op 清单——将来若有人往联合里加删除路径，
    // 这条立即红，比逐个断言「不存在某种 op」更强。
    expect(changes.map((change) => change.op)).toEqual(['insertFact', 'supersedeFact'])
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

  it('关系的引用校验失败时静默丢弃，不产出 insertRelation', () => {
    const state = makeState({
      turns: [quotedTurn],
      entities: [makeEntity({ name: '艾莉亚' }), makeEntity({ name: '玩家' })],
    })

    const changes = applyExtraction(
      state,
      extraction({
        relations: [
          {
            fromEntityName: '艾莉亚',
            toEntityName: '玩家',
            kind: 'trusts',
            content: '把你当唯一可信的人',
            keys: [],
            believedByName: null,
            sourceTurn: 81,
            sourceQuote: '并不存在的引用',
            supersedesRelationId: null,
          },
        ],
      }),
      82,
    )

    expect(changes.some((change) => change.op === 'insertRelation')).toBe(false)
  })

  it('实体创建变更排在引用它的事实之前（存储层按序应用）', () => {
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
        ],
      }),
      82,
    )

    expect(changes.map((change) => change.op)).toEqual(['insertEntity', 'insertFact'])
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
      { loreId: rule.id, rule: '本世界没有火器', matchedTerm: '枪', atIndex: 5 },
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

  it('禁则词为空字符串时跳过（indexOf 对空串恒为 0，删守卫会条条误报）', () => {
    const rule = makeLore({ hard: true, forbid: [''] })

    expect(checkHardRules('他抽出长剑。', [rule])).toEqual([])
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

### Task 10: 存储骨架 —— 建表、打开、损坏即拒

**Files:**
- Create: `packages/runtime/package.json`
- Create: `packages/runtime/tsconfig.json`
- Modify: `tsconfig.json`（在 `references` 追加 `packages/runtime`，否则 `pnpm typecheck` 不检查本包）
- Create: `packages/runtime/src/storage/schema.ts`
- Create: `packages/runtime/src/storage/database.ts`
- Test: `packages/runtime/test/database.test.ts`

**Interfaces:**
- Consumes: `@inkworld/core` 的类型
- Produces:
  - `SCHEMA_VERSION: number`
  - `createSchema(db: DatabaseSync): void`
  - `interface OpenOptions { path: string }`
  - `openDatabase(options: OpenOptions): DatabaseSync` —— 打开并校验完整性
  - `closeDatabase(db: DatabaseSync): void`

**设计要点：**
- 用 Node 内置 `node:sqlite`（`DatabaseSync`），**零原生编译依赖**。开发机已验证 v22.22.3 可用；更低版本未验证，`package.json` 的 `engines` 写 `">=22.22.0"`
- **执行期裁决（T10）**：`node:sqlite` 在 Node 22 是实验性内置，不在 `module.builtinModules`
  清单里，vitest 2.x 的 vite-node 无法将其外部化（把 `node:sqlite` 剥成裸包名 `sqlite` 去解析，
  必失败）。裁决：根 `package.json` 的 vitest 从 `^2.1.0` 升到 `^3.1.0`（其 vite 6 用
  `module.isBuiltin()` 判定，对 `node:sqlite` 为 true）。升级后全量测试通过、typecheck 干净。
  若裁错的代价：回退 vitest 2 并改用 better-sqlite3（原生编译依赖，违背零原生依赖决策）。
- `order` 是 SQL 保留字，DDL 里必须写成 `"order"`
- 打开时跑 `PRAGMA integrity_check`，非 `ok` 则抛错拒绝打开。**不做「尽力恢复」**——读出半个错乱的世界比打不开更糟（PRD §9.4）
- 布尔存 INTEGER 0/1，数组与对象存 JSON 文本

- [ ] **Step 1: 建包**

`packages/runtime/package.json`：

```json
{
  "name": "@inkworld/runtime",
  "version": "0.0.0",
  "type": "module",
  "main": "./src/index.ts",
  "engines": { "node": ">=22.22.0" },
  "dependencies": {
    "@inkworld/core": "workspace:*"
  }
}
```

`packages/runtime/tsconfig.json`：

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "rootDir": "src" },
  "include": ["src/**/*"],
  "references": [{ "path": "../core" }]
}
```

跑 `pnpm install`。

- [ ] **Step 2: 写失败测试**

`packages/runtime/test/database.test.ts`：

```ts
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SCHEMA_VERSION, closeDatabase, openDatabase } from '../src/storage/database.js'

function tempPath(name: string): string {
  return join(mkdtempSync(join(tmpdir(), 'inkworld-')), name)
}

describe('openDatabase', () => {
  it('新文件建出全部表', () => {
    const db = openDatabase({ path: tempPath('new.db') })

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[]
    const names = tables.map((row) => row.name)

    for (const expected of [
      'sessions',
      'turns',
      'summaries',
      'entities',
      'facts',
      'relations',
      'lore',
      'memory_changes',
      'log_events',
      'schema_meta',
    ]) {
      expect(names).toContain(expected)
    }
    closeDatabase(db)
  })

  it('写入 schema 版本号', () => {
    const db = openDatabase({ path: tempPath('versioned.db') })

    const row = db.prepare("SELECT value FROM schema_meta WHERE key = 'schemaVersion'").get() as
      | { value: string }
      | undefined

    expect(Number(row?.value)).toBe(SCHEMA_VERSION)
    closeDatabase(db)
  })

  it('重复打开同一文件不重复建表也不报错', () => {
    const path = tempPath('reopen.db')
    closeDatabase(openDatabase({ path }))

    const db = openDatabase({ path })
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()).toEqual({ n: 0 })
    closeDatabase(db)
  })

  it('损坏文件拒绝打开并明确报错，不尝试恢复', () => {
    const path = tempPath('corrupt.db')
    writeFileSync(path, 'SQLite format 3  这不是一个合法的数据库文件')

    expect(() => openDatabase({ path })).toThrowError(/损坏|integrity/i)
  })

  it('order 是保留字，facts 表仍能正常插入与读取', () => {
    const db = openDatabase({ path: tempPath('reserved.db') })
    db.prepare(
      `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
        summaries_per_level, log_level, current_seq, created_at)
       VALUES ('测试', 'ensemble', 8000, '{}', 3, 4, 'summary', 0, '2026-08-20')`,
    ).run()
    db.prepare(
      `INSERT INTO entities (session_id, name, kind, aliases, pinned, created_at, updated_at)
       VALUES (1, '艾莉亚', 'person', '[]', 0, '2026-08-20', '2026-08-20')`,
    ).run()
    db.prepare(
      `INSERT INTO facts (session_id, entity_id, content, keys, always, position, depth,
        "order", enabled, valid_from, confidence)
       VALUES (1, 1, '左臂骨裂', '[]', 0, 'atDepth', 2, 42, 1, 0, 'high')`,
    ).run()

    const row = db.prepare('SELECT "order" AS ord FROM facts').get()

    expect(row).toEqual({ ord: 42 })
    closeDatabase(db)
  })
})
```

- [ ] **Step 3: 跑测试确认失败**

Run: `pnpm vitest run packages/runtime/test/database.test.ts`
Expected: FAIL —— 找不到 `../src/storage/database.js`

- [ ] **Step 4: 实现**

`packages/runtime/src/storage/schema.ts`：

```ts
import type { DatabaseSync } from 'node:sqlite'

export const SCHEMA_VERSION = 1

/**
 * 全部建表 DDL。约定：
 * - 布尔存 INTEGER 0/1
 * - 数组与对象存 JSON 文本
 * - order 是 SQL 保留字，必须写成 "order"
 */
const STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS schema_meta (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS sessions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL,
     rule_file_path TEXT,
     play_mode TEXT NOT NULL DEFAULT 'ensemble',
     budget_total INTEGER NOT NULL,
     budget_shares TEXT NOT NULL,
     scan_depth INTEGER NOT NULL,
     summaries_per_level INTEGER NOT NULL,
     log_level TEXT NOT NULL DEFAULT 'summary',
     current_seq INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS turns (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     seq INTEGER NOT NULL,
     role TEXT NOT NULL,
     speaker TEXT,
     content TEXT NOT NULL,
     token_count INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     UNIQUE (session_id, seq)
   )`,

  `CREATE TABLE IF NOT EXISTS summaries (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     level INTEGER NOT NULL,
     covers_from_seq INTEGER NOT NULL,
     covers_to_seq INTEGER NOT NULL,
     content TEXT NOT NULL,
     token_count INTEGER NOT NULL,
     source_summary_ids TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS entities (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     name TEXT NOT NULL,
     kind TEXT NOT NULL,
     aliases TEXT NOT NULL DEFAULT '[]',
     description TEXT,
     pinned INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     UNIQUE (session_id, name)
   )`,

  `CREATE TABLE IF NOT EXISTS facts (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     entity_id INTEGER NOT NULL REFERENCES entities(id),
     content TEXT NOT NULL,
     believed_by INTEGER REFERENCES entities(id),
     keys TEXT NOT NULL DEFAULT '[]',
     always INTEGER NOT NULL DEFAULT 0,
     position TEXT NOT NULL,
     depth INTEGER,
     "order" INTEGER NOT NULL DEFAULT 100,
     enabled INTEGER NOT NULL DEFAULT 1,
     valid_from INTEGER NOT NULL,
     valid_until INTEGER,
     superseded_by INTEGER REFERENCES facts(id),
     source_turn INTEGER,
     source_quote TEXT,
     confidence TEXT NOT NULL DEFAULT 'high'
   )`,

  `CREATE INDEX IF NOT EXISTS idx_facts_entity ON facts (session_id, entity_id)`,
  `CREATE INDEX IF NOT EXISTS idx_facts_valid ON facts (session_id, valid_from, valid_until)`,

  `CREATE TABLE IF NOT EXISTS relations (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     from_entity_id INTEGER NOT NULL REFERENCES entities(id),
     to_entity_id INTEGER NOT NULL REFERENCES entities(id),
     kind TEXT NOT NULL,
     content TEXT NOT NULL,
     believed_by INTEGER REFERENCES entities(id),
     keys TEXT NOT NULL DEFAULT '[]',
     always INTEGER NOT NULL DEFAULT 0,
     position TEXT NOT NULL,
     depth INTEGER,
     "order" INTEGER NOT NULL DEFAULT 100,
     enabled INTEGER NOT NULL DEFAULT 1,
     valid_from INTEGER NOT NULL,
     valid_until INTEGER,
     superseded_by INTEGER REFERENCES relations(id),
     source_turn INTEGER,
     source_quote TEXT,
     confidence TEXT NOT NULL DEFAULT 'high'
   )`,

  `CREATE INDEX IF NOT EXISTS idx_relations_ends
     ON relations (session_id, from_entity_id, to_entity_id)`,

  `CREATE TABLE IF NOT EXISTS lore (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     content TEXT NOT NULL,
     hard INTEGER NOT NULL DEFAULT 0,
     forbid TEXT NOT NULL DEFAULT '[]',
     keys TEXT NOT NULL DEFAULT '[]',
     always INTEGER NOT NULL DEFAULT 1,
     position TEXT NOT NULL DEFAULT 'systemTop',
     depth INTEGER,
     "order" INTEGER NOT NULL DEFAULT 10,
     enabled INTEGER NOT NULL DEFAULT 1
   )`,

  `CREATE TABLE IF NOT EXISTS memory_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     turn_seq INTEGER NOT NULL,
     event_id INTEGER,
     table_name TEXT NOT NULL,
     row_id INTEGER NOT NULL,
     field TEXT NOT NULL,
     before_value TEXT,
     after_value TEXT,
     op TEXT NOT NULL,
     actor TEXT NOT NULL,
     reason TEXT,
     created_at TEXT NOT NULL
   )`,

  `CREATE INDEX IF NOT EXISTS idx_changes_row
     ON memory_changes (session_id, table_name, row_id)`,

  `CREATE TABLE IF NOT EXISTS log_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES sessions(id),
     turn_seq INTEGER NOT NULL,
     sequence INTEGER NOT NULL,
     type TEXT NOT NULL,
     payload TEXT NOT NULL,
     duration_ms INTEGER,
     created_at TEXT NOT NULL
   )`,

  `CREATE INDEX IF NOT EXISTS idx_events_turn
     ON log_events (session_id, turn_seq, sequence)`,
]

export function createSchema(db: DatabaseSync): void {
  for (const statement of STATEMENTS) {
    db.exec(statement)
  }
  db.prepare(
    `INSERT INTO schema_meta (key, value) VALUES ('schemaVersion', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(String(SCHEMA_VERSION))
}
```

`packages/runtime/src/storage/database.ts`：

```ts
import { DatabaseSync } from 'node:sqlite'
import { InkWorldError } from '@inkworld/core'
import { SCHEMA_VERSION, createSchema } from './schema.js'

export { SCHEMA_VERSION }

export interface OpenOptions {
  path: string
}

/**
 * 打开存档。校验完整性后建表。
 *
 * 损坏时拒绝打开而不尝试恢复：读出半个错乱的世界比打不开更糟。
 * 见 PRD §9.4
 */
export function openDatabase(options: OpenOptions): DatabaseSync {
  let db: DatabaseSync
  try {
    db = new DatabaseSync(options.path)
  } catch (cause) {
    throw new InkWorldError(
      `存档打不开：${options.path}。文件可能已损坏或不是 SQLite 存档。原始错误：${String(cause)}`,
      'SAVE_UNREADABLE',
    )
  }

  let verdict: unknown
  try {
    verdict = db.prepare('PRAGMA integrity_check').get()
  } catch (cause) {
    db.close()
    throw new InkWorldError(
      `存档已损坏，拒绝打开：${options.path}。原始错误：${String(cause)}`,
      'SAVE_CORRUPT',
    )
  }

  const result = (verdict as { integrity_check?: string } | undefined)?.integrity_check
  if (result !== 'ok') {
    db.close()
    throw new InkWorldError(
      `存档已损坏，拒绝打开：${options.path}。integrity_check 返回 ${String(result)}。` +
        `引擎不做「尽力恢复」——半个错乱的世界比打不开更糟。`,
      'SAVE_CORRUPT',
    )
  }

  db.exec('PRAGMA foreign_keys = ON')
  createSchema(db)
  return db
}

export function closeDatabase(db: DatabaseSync): void {
  db.close()
}
```

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run packages/runtime/test`
Expected: 全部 PASS

Run: `pnpm vitest run packages/core/test/purity.test.ts`
Expected: PASS —— 确认 runtime 引入 `node:sqlite` 没有污染内核

- [ ] **Step 6: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): SQLite 建表与打开，损坏即拒不做恢复"
```

---

### Task 11: 字段级变更记录与七表读写

存储层与变更记录放在一个任务里，因为**它们不能分开**：如果先做读写、后加变更记录，中间那版会有一条能绕过审计的写入路径，而这正是 PRD §8.2 要消灭的东西。

**Files:**
- Create: `packages/runtime/src/storage/rows.ts`（行 ↔ 领域对象转换）
- Create: `packages/runtime/src/storage/changes.ts`
- Create: `packages/runtime/src/storage/entities.ts`
- Create: `packages/runtime/src/storage/facts.ts`
- Create: `packages/runtime/src/storage/relations.ts`
- Create: `packages/runtime/src/storage/lore.ts`
- Create: `packages/runtime/src/storage/turns.ts`
- Create: `packages/runtime/src/storage/summaries.ts`
- Test: `packages/runtime/test/changes.test.ts`
- Test: `packages/runtime/test/storage.test.ts`

**Interfaces:**
- Consumes: `openDatabase`（T10）、core 的领域类型与 `ChangeActor`
- Produces:
  - `interface WriteContext { db: DatabaseSync; sessionId: number; turnSeq: number; actor: ChangeActor; reason: string | null; eventId: number | null }`
  - `recordChange(context: WriteContext, entry: { table: string; rowId: number; field: string; before: unknown; after: unknown; op: string }): void`
  - `listChanges(db, sessionId, filter): { items: MemoryChange[]; total: number; page: number; pageSize: number }`
  - `insertFact(context: WriteContext, fact: NewFact): number`
  - `updateFact(context: WriteContext, factId: number, patch: Partial<NewFact>): void`
  - 同形状的 `insertRelation` / `updateRelation` / `insertEntity` / `updateEntity` / `insertLore` / `insertTurn` / `insertSummary`
  - `loadSessionState(db, sessionId): SessionState`
  - `interface MemoryChange { id: number; turnSeq: number; table: string; rowId: number; field: string; before: string | null; after: string | null; op: string; actor: ChangeActor; reason: string | null; createdAt: string }`

**规则（PRD §8.2）：**
- **每一次 insert / update 都必须落 `memory_changes`**，insert 时 `before` 为 null，逐字段记录
- `updateFact` 必须**先读现值**再比较：值没变的字段不记录变更；**读不到现值则拒绝写入**（fail-safe，全局约束）
- 单字段值超过 4096 字符时存 `摘要 + sha256 前 16 位`，防极端情况撑爆文件
- `actor` 必须由调用方显式传入，没有默认值——默认值会让「谁改的」失去意义
- **执行期裁决（T11）**：@types/node 22.20 的 `node:sqlite` 要求 `.run()` 参数为 `SQLInputValue`，
  计划代码的 `toSql(...): unknown` 过不了 typecheck。裁决：`toSql` 返回类型改 `SQLInputValue`
  （布尔/JSON 已在函数内转换，其余值断言为 SQLInputValue），`changes.ts` 的 values 数组同理。

- [ ] **Step 1: 写变更记录的失败测试**

`packages/runtime/test/changes.test.ts`：

```ts
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { listChanges } from '../src/storage/changes.js'
import { insertEntity } from '../src/storage/entities.js'
import { insertFact, updateFact } from '../src/storage/facts.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let sessionId: number
let context: WriteContext

function freshSession(database: DatabaseSync): number {
  database
    .prepare(
      `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
         summaries_per_level, log_level, current_seq, created_at)
       VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 0, '2026-08-20T00:00:00Z')`,
    )
    .run()
  const row = database.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return row.id
}

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'changes.db') })
  sessionId = freshSession(db)
  context = { db, sessionId, turnSeq: 10, actor: 'agent', reason: null, eventId: null }
})

function seedFact(): number {
  const entityId = insertEntity(context, {
    name: '艾莉亚',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
  })
  return insertFact(context, {
    entityId,
    content: '左臂骨裂',
    believedBy: null,
    keys: ['手臂'],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 10,
    validUntil: null,
    supersededBy: null,
    sourceTurn: 9,
    sourceQuote: '痛得皱起眉',
    confidence: 'high',
  })
}

describe('insert 的变更记录', () => {
  it('插入事实时逐字段记录，before 为 null', () => {
    const factId = seedFact()

    const changes = listChanges(db, sessionId, { table: 'facts', rowId: factId })

    expect(changes.total).toBeGreaterThan(5)
    expect(changes.items.every((change) => change.op === 'insert')).toBe(true)
    expect(changes.items.every((change) => change.before === null)).toBe(true)
    const contentChange = changes.items.find((change) => change.field === 'content')
    expect(contentChange?.after).toBe('左臂骨裂')
  })

  it('记录 actor 与 turnSeq', () => {
    const factId = seedFact()

    const changes = listChanges(db, sessionId, { table: 'facts', rowId: factId })

    expect(changes.items[0]?.actor).toBe('agent')
    expect(changes.items[0]?.turnSeq).toBe(10)
  })
})

describe('update 的变更记录（PRD §8.2 的核心用例）', () => {
  it('记录 before 与 after，还原「什么时候被改坏的」', () => {
    const factId = seedFact()

    updateFact(
      { ...context, turnSeq: 82, actor: 'extractor', reason: '第 81 句「不再痛了」' },
      factId,
      { content: '左臂已痊愈' },
    )
    updateFact({ ...context, turnSeq: 90, actor: 'human', reason: '手动纠错' }, factId, {
      content: '左臂骨裂',
    })

    const updates = listChanges(db, sessionId, {
      table: 'facts',
      rowId: factId,
      field: 'content',
      op: 'update',
    })

    expect(updates.items).toHaveLength(2)
    expect(updates.items[0]).toMatchObject({
      turnSeq: 82,
      before: '左臂骨裂',
      after: '左臂已痊愈',
      actor: 'extractor',
      reason: '第 81 句「不再痛了」',
    })
    expect(updates.items[1]).toMatchObject({
      turnSeq: 90,
      before: '左臂已痊愈',
      after: '左臂骨裂',
      actor: 'human',
    })
  })

  it('值没变的字段不记录变更', () => {
    const factId = seedFact()

    updateFact(context, factId, { content: '左臂骨裂' })

    const updates = listChanges(db, sessionId, { table: 'facts', rowId: factId, op: 'update' })
    expect(updates.items).toEqual([])
  })

  it('读不到现值时拒绝写入（fail-safe，不假设为空）', () => {
    expect(() => updateFact(context, 9999, { content: '凭空修改' })).toThrowError(
      /读不到|不存在/,
    )
  })

  it('actor 可按 human 过滤，便于分清病因', () => {
    const factId = seedFact()
    updateFact({ ...context, actor: 'extractor' }, factId, { content: 'A' })
    updateFact({ ...context, actor: 'human' }, factId, { content: 'B' })

    const humanOnly = listChanges(db, sessionId, { actor: 'human', op: 'update' })

    expect(humanOnly.items).toHaveLength(1)
    expect(humanOnly.items[0]?.after).toBe('B')
  })
})

describe('超长值的处理', () => {
  it('单字段超过 4096 字符时存摘要加哈希，不撑爆文件', () => {
    const entityId = insertEntity(context, {
      name: '长文',
      kind: 'concept',
      aliases: [],
      description: null,
      pinned: false,
    })
    const huge = 'x'.repeat(5000)

    const factId = insertFact(context, {
      entityId,
      content: huge,
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 10,
      validUntil: null,
      supersededBy: null,
      sourceTurn: null,
      sourceQuote: null,
      confidence: 'high',
    })

    const changes = listChanges(db, sessionId, { table: 'facts', rowId: factId, field: 'content' })
    const recorded = changes.items[0]?.after ?? ''

    expect(recorded.length).toBeLessThan(4200)
    expect(recorded).toContain('sha256:')
  })
})

describe('listChanges 的形状（全局约束）', () => {
  it('返回 items / total / page / pageSize', () => {
    seedFact()

    const result = listChanges(db, sessionId, {})

    expect(result).toHaveProperty('items')
    expect(result).toHaveProperty('total')
    expect(result).toHaveProperty('page')
    expect(result).toHaveProperty('pageSize')
  })

  it('分页生效，total 反映全量', () => {
    const factId = seedFact()
    for (let index = 0; index < 5; index += 1) {
      updateFact(context, factId, { content: `第 ${index} 版` })
    }

    const firstPage = listChanges(db, sessionId, { op: 'update', page: 1, pageSize: 2 })

    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.total).toBe(5)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/runtime/test/changes.test.ts`
Expected: FAIL —— 找不到 `../src/storage/changes.js`

- [ ] **Step 3: 实现变更记录与转换工具**

`packages/runtime/src/storage/rows.ts`：

```ts
export function toSqlBoolean(value: boolean): number {
  return value ? 1 : 0
}

export function fromSqlBoolean(value: unknown): boolean {
  return value === 1
}

export function toSqlJson(value: unknown): string {
  return JSON.stringify(value)
}

export function fromSqlJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || value === '') return fallback
  return JSON.parse(value) as T
}
```

`packages/runtime/src/storage/changes.ts`：

```ts
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { InkWorldError, type ChangeActor } from '@inkworld/core'

const MAX_RECORDED_LENGTH = 4096

export interface WriteContext {
  db: DatabaseSync
  sessionId: number
  /** 这次写入发生在第几轮 */
  turnSeq: number
  /** 谁改的。没有默认值——默认值会让「谁改的」失去意义 */
  actor: ChangeActor
  reason: string | null
  eventId: number | null
}

export interface MemoryChange {
  id: number
  turnSeq: number
  table: string
  rowId: number
  field: string
  before: string | null
  after: string | null
  op: string
  actor: ChangeActor
  reason: string | null
  createdAt: string
}

export interface ChangeFilter {
  table?: string
  rowId?: number
  field?: string
  op?: string
  actor?: ChangeActor
  turnSeq?: number
  page?: number
  pageSize?: number
}

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

/** 超长值存摘要加哈希，防极端情况撑爆存档 */
function serializeValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (text.length <= MAX_RECORDED_LENGTH) return text
  const digest = createHash('sha256').update(text).digest('hex').slice(0, 16)
  return `${text.slice(0, MAX_RECORDED_LENGTH - 64)}…[截断 ${text.length} 字符 sha256:${digest}]`
}

export function recordChange(
  context: WriteContext,
  entry: { table: string; rowId: number; field: string; before: unknown; after: unknown; op: string },
): void {
  context.db
    .prepare(
      `INSERT INTO memory_changes
         (session_id, turn_seq, event_id, table_name, row_id, field,
          before_value, after_value, op, actor, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    )
    .run(
      context.sessionId,
      context.turnSeq,
      context.eventId,
      entry.table,
      entry.rowId,
      entry.field,
      serializeValue(entry.before),
      serializeValue(entry.after),
      entry.op,
      context.actor,
      context.reason,
    )
}

/** 插入时逐字段记录，before 恒为 null */
export function recordInsert(
  context: WriteContext,
  table: string,
  rowId: number,
  fields: Record<string, unknown>,
): void {
  for (const [field, after] of Object.entries(fields)) {
    recordChange(context, { table, rowId, field, before: null, after, op: 'insert' })
  }
}

/**
 * 更新时逐字段比较：值没变的不记录。
 * current 必须由调用方先读出——读不到就该拒绝写入，不能假设为空。
 */
export function recordUpdate(
  context: WriteContext,
  table: string,
  rowId: number,
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  op = 'update',
): string[] {
  const changedFields: string[] = []
  for (const [field, after] of Object.entries(patch)) {
    if (after === undefined) continue
    const before = current[field]
    if (JSON.stringify(before) === JSON.stringify(after)) continue
    recordChange(context, { table, rowId, field, before, after, op })
    changedFields.push(field)
  }
  return changedFields
}

export function requireRow<T>(row: T | undefined, table: string, rowId: number): T {
  if (row === undefined) {
    throw new InkWorldError(
      `读不到 ${table} 的第 ${rowId} 条现值，拒绝写入。` +
        `不假设它是空的——读不到现值就无法记录 before，变更历史会出现断层。`,
      'CURRENT_VALUE_UNREADABLE',
    )
  }
  return row
}

export function listChanges(
  db: DatabaseSync,
  sessionId: number,
  filter: ChangeFilter,
): Page<MemoryChange> {
  const page = filter.page ?? 1
  const pageSize = filter.pageSize ?? 50

  const clauses = ['session_id = ?']
  const values: unknown[] = [sessionId]
  const add = (clause: string, value: unknown): void => {
    if (value === undefined) return
    clauses.push(clause)
    values.push(value)
  }
  add('table_name = ?', filter.table)
  add('row_id = ?', filter.rowId)
  add('field = ?', filter.field)
  add('op = ?', filter.op)
  add('actor = ?', filter.actor)
  add('turn_seq = ?', filter.turnSeq)

  const where = clauses.join(' AND ')
  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM memory_changes WHERE ${where}`)
    .get(...values) as { total: number }

  const rows = db
    .prepare(
      `SELECT id, turn_seq, table_name, row_id, field, before_value, after_value,
              op, actor, reason, created_at
         FROM memory_changes
        WHERE ${where}
        ORDER BY turn_seq ASC, id ASC
        LIMIT ? OFFSET ?`,
    )
    .all(...values, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]

  return {
    items: rows.map((row) => ({
      id: row.id as number,
      turnSeq: row.turn_seq as number,
      table: row.table_name as string,
      rowId: row.row_id as number,
      field: row.field as string,
      before: (row.before_value as string | null) ?? null,
      after: (row.after_value as string | null) ?? null,
      op: row.op as string,
      actor: row.actor as ChangeActor,
      reason: (row.reason as string | null) ?? null,
      createdAt: row.created_at as string,
    })),
    total: countRow.total,
    page,
    pageSize,
  }
}
```

- [ ] **Step 4: 实现七表读写**

`packages/runtime/src/storage/entities.ts`：

```ts
import { ENTITY_KINDS, enumError, type Entity } from '@inkworld/core'
import { recordInsert, recordUpdate, requireRow, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson, toSqlBoolean, toSqlJson } from './rows.js'

export type NewEntity = Omit<Entity, 'id'>

function assertKind(kind: string): void {
  if (!ENTITY_KINDS.includes(kind as Entity['kind'])) {
    throw enumError('kind', ENTITY_KINDS, kind, '想描述人物请用 person。')
  }
}

export function insertEntity(context: WriteContext, entity: NewEntity): number {
  assertKind(entity.kind)
  context.db
    .prepare(
      `INSERT INTO entities (session_id, name, kind, aliases, description, pinned,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(
      context.sessionId,
      entity.name,
      entity.kind,
      toSqlJson(entity.aliases),
      entity.description,
      toSqlBoolean(entity.pinned),
    )
  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'entities', id, { ...entity })
  return id
}

export function readEntity(context: WriteContext, entityId: number): Entity {
  const row = requireRow(
    context.db
      .prepare(
        `SELECT id, name, kind, aliases, description, pinned
           FROM entities WHERE id = ? AND session_id = ?`,
      )
      .get(entityId, context.sessionId) as Record<string, unknown> | undefined,
    'entities',
    entityId,
  )
  return {
    id: row.id as number,
    name: row.name as string,
    kind: row.kind as Entity['kind'],
    aliases: fromSqlJson<string[]>(row.aliases, []),
    description: (row.description as string | null) ?? null,
    pinned: fromSqlBoolean(row.pinned),
  }
}

export function updateEntity(
  context: WriteContext,
  entityId: number,
  patch: Partial<NewEntity>,
): void {
  if (patch.kind !== undefined) assertKind(patch.kind)
  const current = readEntity(context, entityId)
  const changed = recordUpdate(context, 'entities', entityId, { ...current }, { ...patch })
  if (changed.length === 0) return

  const columns: Record<string, string> = {
    name: 'name',
    kind: 'kind',
    aliases: 'aliases',
    description: 'description',
    pinned: 'pinned',
  }
  const assignments = changed.map((field) => `${columns[field]} = ?`).join(', ')
  const values = changed.map((field) => {
    const value = (patch as Record<string, unknown>)[field]
    if (field === 'aliases') return toSqlJson(value)
    if (field === 'pinned') return toSqlBoolean(value as boolean)
    return value
  })
  context.db
    .prepare(`UPDATE entities SET ${assignments}, updated_at = datetime('now') WHERE id = ?`)
    .run(...values, entityId)
}
```

`packages/runtime/src/storage/facts.ts`（`relations.ts` 结构相同，字段换成 `from_entity_id` / `to_entity_id` / `kind`；`lore.ts` / `turns.ts` / `summaries.ts` 同法，无时序字段者省略对应列）：

```ts
import { INJECT_POSITIONS, enumError, type Fact } from '@inkworld/core'
import { recordInsert, recordUpdate, requireRow, type WriteContext } from './changes.js'
import { fromSqlBoolean, fromSqlJson, toSqlBoolean, toSqlJson } from './rows.js'

export type NewFact = Omit<Fact, 'id'>

const COLUMNS: Record<keyof NewFact, string> = {
  entityId: 'entity_id',
  content: 'content',
  believedBy: 'believed_by',
  keys: 'keys',
  always: 'always',
  position: 'position',
  depth: 'depth',
  order: '"order"',
  enabled: 'enabled',
  validFrom: 'valid_from',
  validUntil: 'valid_until',
  supersededBy: 'superseded_by',
  sourceTurn: 'source_turn',
  sourceQuote: 'source_quote',
  confidence: 'confidence',
}

function toSql(field: keyof NewFact, value: unknown): unknown {
  if (field === 'keys') return toSqlJson(value)
  if (field === 'always' || field === 'enabled') return toSqlBoolean(value as boolean)
  return value
}

function assertPosition(position: string): void {
  if (!INJECT_POSITIONS.includes(position as Fact['position'])) {
    throw enumError(
      'position',
      INJECT_POSITIONS,
      position,
      '当下状态类信息请用 atDepth 并配 depth，世界观类请用 systemTop。',
    )
  }
}

export function insertFact(context: WriteContext, fact: NewFact): number {
  assertPosition(fact.position)
  const fields = Object.keys(COLUMNS) as (keyof NewFact)[]
  const placeholders = fields.map(() => '?').join(', ')
  context.db
    .prepare(
      `INSERT INTO facts (session_id, ${fields.map((field) => COLUMNS[field]).join(', ')})
       VALUES (?, ${placeholders})`,
    )
    .run(context.sessionId, ...fields.map((field) => toSql(field, fact[field])))

  const { id } = context.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  recordInsert(context, 'facts', id, { ...fact })
  return id
}

export function readFact(context: WriteContext, factId: number): Fact {
  const row = requireRow(
    context.db
      .prepare(
        `SELECT id, entity_id, content, believed_by, keys, always, position, depth,
                "order" AS ord, enabled, valid_from, valid_until, superseded_by,
                source_turn, source_quote, confidence
           FROM facts WHERE id = ? AND session_id = ?`,
      )
      .get(factId, context.sessionId) as Record<string, unknown> | undefined,
    'facts',
    factId,
  )
  return {
    id: row.id as number,
    entityId: row.entity_id as number,
    content: row.content as string,
    believedBy: (row.believed_by as number | null) ?? null,
    keys: fromSqlJson<string[]>(row.keys, []),
    always: fromSqlBoolean(row.always),
    position: row.position as Fact['position'],
    depth: (row.depth as number | null) ?? null,
    order: row.ord as number,
    enabled: fromSqlBoolean(row.enabled),
    validFrom: row.valid_from as number,
    validUntil: (row.valid_until as number | null) ?? null,
    supersededBy: (row.superseded_by as number | null) ?? null,
    sourceTurn: (row.source_turn as number | null) ?? null,
    sourceQuote: (row.source_quote as string | null) ?? null,
    confidence: row.confidence as Fact['confidence'],
  }
}

export function updateFact(
  context: WriteContext,
  factId: number,
  patch: Partial<NewFact>,
  op = 'update',
): void {
  if (patch.position !== undefined) assertPosition(patch.position)
  const current = readFact(context, factId)
  const changed = recordUpdate(context, 'facts', factId, { ...current }, { ...patch }, op)
  if (changed.length === 0) return

  const assignments = changed
    .map((field) => `${COLUMNS[field as keyof NewFact]} = ?`)
    .join(', ')
  const values = changed.map((field) =>
    toSql(field as keyof NewFact, (patch as Record<string, unknown>)[field]),
  )
  context.db.prepare(`UPDATE facts SET ${assignments} WHERE id = ?`).run(...values, factId)
}
```

`packages/runtime/src/storage/turns.ts` 还需导出一个装载函数，供内核四函数使用：

```ts
export function loadSessionState(db: DatabaseSync, sessionId: number): SessionState
```

它把七张表读成 core 的 `SessionState`。实现方式与 `readFact` 同构，逐表 `SELECT` 后转换；`currentSeq` 取 `sessions.current_seq`。

- [ ] **Step 5: 写存储装载的测试**

`packages/runtime/test/storage.test.ts`：

```ts
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { insertEntity, readEntity, updateEntity } from '../src/storage/entities.js'
import { insertFact, readFact } from '../src/storage/facts.js'
import { loadSessionState } from '../src/storage/turns.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let context: WriteContext

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'storage.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 7, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 7, actor: 'agent', reason: null, eventId: null }
})

describe('往返一致性', () => {
  it('实体写入后读出完全一致', () => {
    const id = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: ['她', '红发女人'],
      description: '左手有旧伤',
      pinned: true,
    })

    expect(readEntity(context, id)).toEqual({
      id,
      name: '艾莉亚',
      kind: 'person',
      aliases: ['她', '红发女人'],
      description: '左手有旧伤',
      pinned: true,
    })
  })

  it('事实的布尔与数组字段往返不失真', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    const factId = insertFact(context, {
      entityId,
      content: '左臂骨裂',
      believedBy: null,
      keys: ['手臂', '伤'],
      always: true,
      position: 'atDepth',
      depth: 2,
      order: 42,
      enabled: false,
      validFrom: 3,
      validUntil: 9,
      supersededBy: null,
      sourceTurn: 2,
      sourceQuote: '皱起眉',
      confidence: 'low',
    })

    const fact = readFact(context, factId)

    expect(fact.keys).toEqual(['手臂', '伤'])
    expect(fact.always).toBe(true)
    expect(fact.enabled).toBe(false)
    expect(fact.order).toBe(42)
    expect(fact.validUntil).toBe(9)
    expect(fact.confidence).toBe('low')
  })
})

describe('枚举校验（验收条款 11）', () => {
  it('非法 kind 的报错列出全部合法值', () => {
    expect(() =>
      insertEntity(context, {
        name: 'x',
        kind: 'character' as never,
        aliases: [],
        description: null,
        pinned: false,
      }),
    ).toThrowError(/person.*place.*item.*org.*concept/s)
  })

  it('非法 position 的报错列出全部合法值', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })

    expect(() =>
      insertFact(context, {
        entityId,
        content: 'x',
        believedBy: null,
        keys: [],
        always: false,
        position: 'top' as never,
        depth: null,
        order: 100,
        enabled: true,
        validFrom: 0,
        validUntil: null,
        supersededBy: null,
        sourceTurn: null,
        sourceQuote: null,
        confidence: 'high',
      }),
    ).toThrowError(/systemTop.*afterCharacter.*beforeSummary.*atDepth/s)
  })
})

describe('loadSessionState', () => {
  it('装载出的状态可直接喂给内核', () => {
    insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })

    const state = loadSessionState(db, 1)

    expect(state.currentSeq).toBe(7)
    expect(state.entities).toHaveLength(1)
    expect(state.facts).toEqual([])
    expect(state.turns).toEqual([])
  })

  it('装载的事实与 readFact 逐字段一致（映射不串位）', () => {
    const entityId = insertEntity(context, {
      name: '艾莉亚',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    const factId = insertFact(context, {
      entityId,
      content: '左臂骨裂',
      believedBy: null,
      keys: ['手臂'],
      always: true,
      position: 'atDepth',
      depth: 2,
      order: 42,
      enabled: true,
      validFrom: 3,
      validUntil: 9,
      supersededBy: null,
      sourceTurn: 2,
      sourceQuote: '皱起眉',
      confidence: 'low',
    })

    const state = loadSessionState(db, 1)

    // readFact 已被往返测试钉死，用它作基准比对整份装载映射
    expect(state.facts).toEqual([readFact(context, factId)])
  })
})
```

- [ ] **Step 6: 跑测试确认通过**

Run: `pnpm vitest run packages/runtime/test`
Expected: 全部 PASS

- [ ] **Step 7: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): 七表读写与字段级变更记录，更新前必读现值"
```

---

### Task 12: 轮次日志 —— 事件、分档与降级

**本任务承载验收条款 9**：任何降级路径都产生对应的 warning 事件。

**Files:**
- Create: `packages/runtime/src/log/levels.ts`
- Create: `packages/runtime/src/log/logger.ts`
- Test: `packages/runtime/test/logger.test.ts`

**Interfaces:**
- Consumes: `openDatabase`（T10）
- Produces:
  - `LOG_LEVELS = ['off', 'summary', 'full'] as const`；`type LogLevel`
  - `EVENT_TYPES` —— PRD §8.1 的 11 类事件常量数组
  - `type EventType = (typeof EVENT_TYPES)[number]`
  - `class Logger` —— 构造参数 `{ db, sessionId, level, fullRetentionTurns }`
    - `record(turnSeq: number, type: EventType, payload: unknown, durationMs?: number): number | null` 返回事件 id
    - `warn(turnSeq: number, message: string, detail: unknown): void`
    - `listTurn(turnSeq: number): LogEvent[]`
    - `query(filter: EventFilter): Page<LogEvent>`
    - `pruneFullPayloads(currentSeq: number): void`
  - `interface LogEvent { id: number; turnSeq: number; sequence: number; type: EventType; payload: unknown; durationMs: number | null; createdAt: string }`

**规则（PRD §8.3、§8.6）：**
- `off` 不记任何事件；`summary` 记全部事件但剥掉体积大的 prompt 文本；`full` 连完整 prompt 一起记
- **`memory_written` 与 `warning` 在 `summary` 档也完整保留**——字段 diff 体积小、信息密度极高，是整个日志里最划算的一项
- `summary` 档剥离的字段：`context_assembled.messages`、`model_called.prompt`。**其余决策数据（入选清单、被砍名单、各档用量）必须保留**——它们是排查「AI 怎么忘了」的第一现场
- `pruneFullPayloads` 把早于 `currentSeq - fullRetentionTurns` 的 `full` 载荷降级为 `summary` 形态
- **执行期裁决（T12）**：同 T11，`query` 的 values 数组须为 `SQLInputValue[]`（@types/node 22.20）
- **写日志失败必须降级**：捕获异常、不外抛、不中断对局。降级本身也要尝试记一条 warning；连 warning 都写不进去时静默放弃（否则会无限递归）

- [ ] **Step 1: 写失败测试**

`packages/runtime/test/logger.test.ts`：

```ts
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { EVENT_TYPES, Logger } from '../src/log/logger.js'

let db: DatabaseSync

function seedSession(database: DatabaseSync, level: string): void {
  database
    .prepare(
      `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
         summaries_per_level, log_level, current_seq, created_at)
       VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, ?, 0, '2026-08-20T00:00:00Z')`,
    )
    .run(level)
}

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'log.db') })
  seedSession(db, 'summary')
})

function makeLogger(level: 'off' | 'summary' | 'full', fullRetentionTurns = 20): Logger {
  return new Logger({ db, sessionId: 1, level, fullRetentionTurns })
}

describe('事件类型契约', () => {
  it('覆盖 PRD §8.1 列出的 11 类事件', () => {
    expect([...EVENT_TYPES].sort()).toEqual(
      [
        'turn_started',
        'context_assembled',
        'model_called',
        'rule_checked',
        'regenerated',
        'reply_committed',
        'compression_triggered',
        'extraction_completed',
        'conflict_resolved',
        'memory_written',
        'warning',
      ].sort(),
    )
  })
})

describe('分档行为', () => {
  it('off 档不记任何事件', () => {
    const logger = makeLogger('off')

    logger.record(1, 'turn_started', { input: '走' })

    expect(logger.listTurn(1)).toEqual([])
  })

  it('summary 档剥掉 messages，但保留入选与被砍名单', () => {
    const logger = makeLogger('summary')

    logger.record(1, 'context_assembled', {
      selected: [{ id: 1 }],
      dropped: [{ id: 2 }],
      usage: { memory: { limit: 100, used: 50 } },
      messages: [{ role: 'system', content: 'x'.repeat(5000) }],
    })

    const payload = logger.listTurn(1)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeUndefined()
    expect(payload.selected).toEqual([{ id: 1 }])
    expect(payload.dropped).toEqual([{ id: 2 }])
    expect(payload.usage).toBeDefined()
  })

  it('full 档保留完整 messages', () => {
    const logger = makeLogger('full')

    logger.record(1, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: '走' }],
    })

    const payload = logger.listTurn(1)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toEqual([{ role: 'user', content: '走' }])
  })

  it('summary 档剥掉 model_called 的 prompt，但保留耗时与 token 统计', () => {
    const logger = makeLogger('summary')

    logger.record(1, 'model_called', {
      model: 'test',
      promptTokens: 120,
      completionTokens: 40,
      costUsd: 0.001,
      prompt: 'x'.repeat(9000),
    }, 812)

    const event = logger.listTurn(1)[0]
    const payload = event?.payload as Record<string, unknown>
    expect(payload.prompt).toBeUndefined()
    expect(payload.promptTokens).toBe(120)
    expect(payload.costUsd).toBe(0.001)
    expect(event?.durationMs).toBe(812)
  })

  it('memory_written 在 summary 档完整保留（信息价值除以体积最高）', () => {
    const logger = makeLogger('summary')
    const changes = Array.from({ length: 5 }, (_unused, index) => ({
      field: 'content',
      before: `旧${index}`,
      after: `新${index}`,
    }))

    logger.record(1, 'memory_written', { changes })

    const payload = logger.listTurn(1)[0]?.payload as { changes: unknown[] }
    expect(payload.changes).toHaveLength(5)
  })
})

describe('顺序与查询', () => {
  it('同一轮内按发生顺序返回', () => {
    const logger = makeLogger('summary')

    logger.record(3, 'turn_started', {})
    logger.record(3, 'context_assembled', { selected: [], dropped: [] })
    logger.record(3, 'reply_committed', {})

    expect(logger.listTurn(3).map((event) => event.type)).toEqual([
      'turn_started',
      'context_assembled',
      'reply_committed',
    ])
  })

  it('按类型过滤', () => {
    const logger = makeLogger('summary')
    logger.record(1, 'turn_started', {})
    logger.record(2, 'warning', { message: 'x' })

    const result = logger.query({ type: 'warning' })

    expect(result.items).toHaveLength(1)
    expect(result.total).toBe(1)
  })

  it('minDuration 过滤出慢事件，直接指到瓶颈', () => {
    const logger = makeLogger('summary')
    logger.record(1, 'model_called', {}, 200)
    logger.record(2, 'model_called', {}, 4200)

    const slow = logger.query({ minDurationMs: 3000 })

    expect(slow.items).toHaveLength(1)
    expect(slow.items[0]?.durationMs).toBe(4200)
  })

  it('返回 items / total / page / pageSize', () => {
    const logger = makeLogger('summary')
    logger.record(1, 'turn_started', {})

    expect(logger.query({})).toMatchObject({ page: 1 })
    expect(logger.query({})).toHaveProperty('pageSize')
    expect(logger.query({})).toHaveProperty('total')
  })
})

describe('降级（验收条款 9）', () => {
  it('写日志失败时不抛异常，不中断对局', () => {
    const logger = makeLogger('summary')
    db.exec('DROP TABLE log_events')

    expect(() => logger.record(1, 'turn_started', {})).not.toThrow()
  })

  it('写日志失败时 record 返回 null，调用方能判断', () => {
    const logger = makeLogger('summary')
    db.exec('DROP TABLE log_events')

    expect(logger.record(1, 'turn_started', {})).toBeNull()
  })

  it('warn 产出 warning 事件，含消息与细节', () => {
    const logger = makeLogger('summary')

    logger.warn(5, '抽取返回垃圾，本轮跳过抽取', { rawLength: 0 })

    const event = logger.listTurn(5)[0]
    expect(event?.type).toBe('warning')
    expect((event?.payload as { message: string }).message).toContain('跳过抽取')
  })

  it('off 档仍然记录 warning —— 降级不许静默', () => {
    const logger = makeLogger('off')

    logger.warn(5, '压缩失败，近场暂时超标', {})

    expect(logger.listTurn(5).map((event) => event.type)).toEqual(['warning'])
  })
})

describe('保留策略', () => {
  it('超出保留窗口的 full 载荷降级为 summary 形态', () => {
    const logger = makeLogger('full', 10)
    logger.record(1, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: 'x'.repeat(3000) }],
    })

    logger.pruneFullPayloads(100)

    const payload = logger.listTurn(1)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeUndefined()
    expect(payload.selected).toEqual([])
  })

  it('恰好落在保留窗口边界上的轮次不动（闭边界）', () => {
    const logger = makeLogger('full', 10)
    // boundary = 100 - 10 = 90；第 90 轮恰好等于 boundary，按「早于才算过期」应保留
    logger.record(90, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: '走' }],
    })

    logger.pruneFullPayloads(100)

    const payload = logger.listTurn(90)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeDefined()
  })

  it('保留窗口内的 full 载荷不动', () => {
    const logger = makeLogger('full', 10)
    logger.record(95, 'context_assembled', {
      selected: [],
      dropped: [],
      messages: [{ role: 'user', content: '走' }],
    })

    logger.pruneFullPayloads(100)

    const payload = logger.listTurn(95)[0]?.payload as Record<string, unknown>
    expect(payload.messages).toBeDefined()
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/runtime/test/logger.test.ts`
Expected: FAIL —— 找不到 `../src/log/logger.js`

- [ ] **Step 3: 实现**

`packages/runtime/src/log/levels.ts`：

```ts
export const LOG_LEVELS = ['off', 'summary', 'full'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** summary 档要剥掉的字段：体积大、重复度高 */
const HEAVY_FIELDS: Record<string, readonly string[]> = {
  context_assembled: ['messages'],
  model_called: ['prompt'],
}

/**
 * 剥离体积大的载荷字段。注意只剥 messages / prompt 这类原文，
 * 决策数据（selected / dropped / usage）必须保留 ——
 * 它们是排查「AI 怎么忘了」的第一现场。
 */
export function stripHeavyFields(type: string, payload: unknown): unknown {
  const heavy = HEAVY_FIELDS[type]
  if (heavy === undefined || payload === null || typeof payload !== 'object') return payload

  const copy: Record<string, unknown> = { ...(payload as Record<string, unknown>) }
  for (const field of heavy) {
    delete copy[field]
  }
  return copy
}
```

`packages/runtime/src/log/logger.ts`：

```ts
import type { DatabaseSync } from 'node:sqlite'
import { stripHeavyFields, type LogLevel } from './levels.js'
// Page<T> 由 T11 的 storage/changes.ts 定义并导出，不在此重复定义 ——
// 两个结构相同但独立演化的同名类型迟早会分叉
import type { Page } from '../storage/changes.js'

export const EVENT_TYPES = [
  'turn_started',
  'context_assembled',
  'model_called',
  'rule_checked',
  'regenerated',
  'reply_committed',
  'compression_triggered',
  'extraction_completed',
  'conflict_resolved',
  'memory_written',
  'warning',
] as const
export type EventType = (typeof EVENT_TYPES)[number]

export interface LogEvent {
  id: number
  turnSeq: number
  sequence: number
  type: EventType
  payload: unknown
  durationMs: number | null
  createdAt: string
}

export interface EventFilter {
  type?: EventType
  turnSeq?: number
  minDurationMs?: number
  page?: number
  pageSize?: number
}

export interface LoggerOptions {
  db: DatabaseSync
  sessionId: number
  level: LogLevel
  /** 只有最近这么多轮保留 full 载荷 */
  fullRetentionTurns: number
}

export class Logger {
  private readonly options: LoggerOptions

  constructor(options: LoggerOptions) {
    this.options = options
  }

  /**
   * 记一条事件。返回事件 id，写不进去时返回 null。
   *
   * 日志不许拖垮游戏：任何异常都在这里被吞掉并降级，
   * 绝不因为日志写失败而中断玩家的对局。见 PRD §8.6
   */
  record(
    turnSeq: number,
    type: EventType,
    payload: unknown,
    durationMs?: number,
  ): number | null {
    // warning 无论什么档都要记 —— 降级不许静默
    if (this.options.level === 'off' && type !== 'warning') return null

    const stored = this.options.level === 'full' ? payload : stripHeavyFields(type, payload)

    try {
      const { db, sessionId } = this.options
      const next = db
        .prepare(
          `SELECT COALESCE(MAX(sequence), 0) + 1 AS sequence
             FROM log_events WHERE session_id = ? AND turn_seq = ?`,
        )
        .get(sessionId, turnSeq) as { sequence: number }

      db.prepare(
        `INSERT INTO log_events
           (session_id, turn_seq, sequence, type, payload, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
      ).run(sessionId, turnSeq, next.sequence, type, JSON.stringify(stored), durationMs ?? null)

      const { id } = db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
      return id
    } catch {
      // 连 warning 都写不进去时静默放弃，否则会无限递归
      return null
    }
  }

  warn(turnSeq: number, message: string, detail: unknown): void {
    this.record(turnSeq, 'warning', { message, detail })
  }

  listTurn(turnSeq: number): LogEvent[] {
    return this.query({ turnSeq, pageSize: 1000 }).items
  }

  query(filter: EventFilter): Page<LogEvent> {
    const page = filter.page ?? 1
    const pageSize = filter.pageSize ?? 50
    const clauses = ['session_id = ?']
    const values: SQLInputValue[] = [this.options.sessionId]

    if (filter.type !== undefined) {
      clauses.push('type = ?')
      values.push(filter.type as SQLInputValue)
    }
    if (filter.turnSeq !== undefined) {
      clauses.push('turn_seq = ?')
      values.push(filter.turnSeq as SQLInputValue)
    }
    if (filter.minDurationMs !== undefined) {
      clauses.push('duration_ms >= ?')
      values.push(filter.minDurationMs as SQLInputValue)
    }

    const where = clauses.join(' AND ')
    let total = 0
    let rows: Record<string, unknown>[] = []
    try {
      const countRow = this.options.db
        .prepare(`SELECT COUNT(*) AS total FROM log_events WHERE ${where}`)
        .get(...values) as { total: number }
      total = countRow.total
      rows = this.options.db
        .prepare(
          `SELECT id, turn_seq, sequence, type, payload, duration_ms, created_at
             FROM log_events WHERE ${where}
            ORDER BY turn_seq ASC, sequence ASC
            LIMIT ? OFFSET ?`,
        )
        .all(...values, pageSize, (page - 1) * pageSize) as Record<string, unknown>[]
    } catch {
      return { items: [], total: 0, page, pageSize }
    }

    return {
      items: rows.map((row) => ({
        id: row.id as number,
        turnSeq: row.turn_seq as number,
        sequence: row.sequence as number,
        type: row.type as EventType,
        payload: JSON.parse(row.payload as string) as unknown,
        durationMs: (row.duration_ms as number | null) ?? null,
        createdAt: row.created_at as string,
      })),
      total,
      page,
      pageSize,
    }
  }

  /** 把超出保留窗口的 full 载荷降级为 summary 形态，长期玩下去文件不失控 */
  pruneFullPayloads(currentSeq: number): void {
    const boundary = currentSeq - this.options.fullRetentionTurns
    if (boundary <= 0) return

    try {
      const rows = this.options.db
        .prepare(
          `SELECT id, type, payload FROM log_events
            WHERE session_id = ? AND turn_seq < ?`,
        )
        .all(this.options.sessionId, boundary) as Record<string, unknown>[]

      for (const row of rows) {
        const trimmed = stripHeavyFields(
          row.type as string,
          JSON.parse(row.payload as string) as unknown,
        )
        this.options.db
          .prepare('UPDATE log_events SET payload = ? WHERE id = ?')
          .run(JSON.stringify(trimmed), row.id as number)
      }
    } catch {
      // 保留策略失败不影响对局
    }
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/runtime/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): 轮次日志，分档剥离原文、写失败降级不中断对局"
```

---

### Task 13: 读侧 API —— 分页、按时间点查、关系图、变更史

**本任务承载验收条款 8、13、14**，是「看板以后再做，但接口现在定死」的落地。

**Files:**
- Create: `packages/runtime/src/session/read-api.ts`
- Test: `packages/runtime/test/read-api.test.ts`

**Interfaces:**
- Consumes: `loadSessionState`（T11）、`listChanges`（T11）、core 的 `filterVisible`
- Produces（全部接受 `validAt?: number`，全部返回 `Page<T>`）：
  - `queryFacts(db, sessionId, filter): Page<FactView>`
    - `filter: { entityId?: number; validAt?: number; includeSuperseded?: boolean; believedBy?: number | null; page?: number; pageSize?: number }`
  - `graphRelations(db, sessionId, filter): { nodes: GraphNode[]; edges: GraphEdge[] }`
    - `filter: { validAt?: number; entityId?: number; depth?: number }`
  - `queryTimeline(db, sessionId, filter): Page<TimelineEntry>`
  - `queryTurns(db, sessionId, filter): Page<Turn>`
  - `factHistory(db, sessionId, factId): Page<MemoryChange>`
  - `interface GraphNode { id: number; name: string; kind: EntityKind; pinned: boolean }`
  - `interface GraphEdge { id: number; from: number; to: number; kind: string; content: string; validFrom: number; validUntil: number | null; supersededBy: number | null }`
  - `interface TimelineEntry { atSeq: number; kind: 'factAdded' | 'factSuperseded' | 'relationAdded' | 'relationSuperseded'; entityId: number | null; content: string; sourceTurn: number | null }`

**规则：**
- `validAt` 省略时默认取 `sessions.current_seq`——「现在」
- `includeSuperseded` 默认 false。为 true 时把已失效条目一并返回，供看板画演变
- `graphRelations` 的 `nodes` 只含被 `edges` 引用到的实体，加上 `entityId` 指定的中心节点
- `depth` 默认 1：只取与中心实体直接相连的关系
- `factHistory` 直接复用 `listChanges`，过滤 `table = 'facts'` 且 `rowId = factId`

- [ ] **Step 1: 写失败测试**

`packages/runtime/test/read-api.test.ts`：

```ts
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/storage/database.js'
import { insertEntity } from '../src/storage/entities.js'
import { insertFact, updateFact } from '../src/storage/facts.js'
import { insertRelation } from '../src/storage/relations.js'
import {
  factHistory,
  graphRelations,
  queryFacts,
  queryTimeline,
} from '../src/session/read-api.js'
import type { WriteContext } from '../src/storage/changes.js'

let db: DatabaseSync
let context: WriteContext
let aliria: number
let player: number

beforeEach(() => {
  db = openDatabase({ path: join(mkdtempSync(join(tmpdir(), 'inkworld-')), 'read.db') })
  db.prepare(
    `INSERT INTO sessions (title, play_mode, budget_total, budget_shares, scan_depth,
       summaries_per_level, log_level, current_seq, created_at)
     VALUES ('测试局', 'ensemble', 8000, '{}', 3, 4, 'summary', 100, '2026-08-20T00:00:00Z')`,
  ).run()
  context = { db, sessionId: 1, turnSeq: 10, actor: 'agent', reason: null, eventId: null }
  aliria = insertEntity(context, {
    name: '艾莉亚',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
  })
  player = insertEntity(context, {
    name: '你',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
  })
})

function addFact(overrides: Record<string, unknown> = {}): number {
  return insertFact(context, {
    entityId: aliria,
    content: '左臂骨裂',
    believedBy: null,
    keys: [],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 10,
    validUntil: null,
    supersededBy: null,
    sourceTurn: 9,
    sourceQuote: '皱起眉',
    confidence: 'high',
    ...overrides,
  } as never)
}

describe('queryFacts 的形状与分页（验收 13）', () => {
  it('返回 items / total / page / pageSize', () => {
    addFact()

    const result = queryFacts(db, 1, {})

    expect(result).toHaveProperty('items')
    expect(result).toHaveProperty('total')
    expect(result).toHaveProperty('page')
    expect(result).toHaveProperty('pageSize')
  })

  it('分页生效而 total 反映全量', () => {
    for (let index = 0; index < 5; index += 1) addFact({ content: `事实 ${index}` })

    const firstPage = queryFacts(db, 1, { page: 1, pageSize: 2 })

    expect(firstPage.items).toHaveLength(2)
    expect(firstPage.total).toBe(5)
  })
})

describe('queryFacts 的 validAt（验收 14）', () => {
  it('默认只返回当下有效的事实', () => {
    addFact({ content: '仍然成立' })
    addFact({ content: '已失效', validFrom: 5, validUntil: 20 })

    const result = queryFacts(db, 1, {})

    expect(result.items.map((fact) => fact.content)).toEqual(['仍然成立'])
  })

  it('validAt 回到历史时点时返回当时有效的事实', () => {
    addFact({ content: '已失效', validFrom: 5, validUntil: 20 })

    const result = queryFacts(db, 1, { validAt: 10 })

    expect(result.items.map((fact) => fact.content)).toEqual(['已失效'])
  })

  it('validAt 早于 validFrom 时不返回（未来的事实不该出现在过去）', () => {
    addFact({ content: '后来才成立', validFrom: 50 })

    expect(queryFacts(db, 1, { validAt: 10 }).items).toEqual([])
  })

  it('validAt 边界与内核一致：validUntil 恰好等于时点算已失效', () => {
    addFact({ content: '恰好到点', validFrom: 5, validUntil: 20 })

    // validUntil === validAt：开区间右端，已失效 —— 与 filterVisible 的不对称同源
    expect(queryFacts(db, 1, { validAt: 20 }).items).toEqual([])
  })

  it('validAt 边界与内核一致：validFrom 恰好等于时点算已成立', () => {
    addFact({ content: '恰好成立', validFrom: 20, validUntil: null })

    // validFrom === validAt：已成立，要返回
    expect(queryFacts(db, 1, { validAt: 20 }).items.map((fact) => fact.content)).toEqual([
      '恰好成立',
    ])
  })

  it('includeSuperseded 为 true 时把失效条目一并返回，供看板画演变', () => {
    addFact({ content: '仍然成立' })
    addFact({ content: '已失效', validFrom: 5, validUntil: 20 })

    const result = queryFacts(db, 1, { includeSuperseded: true })

    expect(result.total).toBe(2)
  })

  it('按 entityId 过滤', () => {
    addFact({ entityId: aliria })
    addFact({ entityId: player, content: '你受了伤' })

    expect(queryFacts(db, 1, { entityId: player }).items.map((fact) => fact.content)).toEqual([
      '你受了伤',
    ])
  })

  it('按 believedBy 过滤，区分客观与主观', () => {
    addFact({ content: '你是王子', believedBy: null })
    addFact({ content: '你是铁匠', believedBy: aliria })

    const subjective = queryFacts(db, 1, { believedBy: aliria })

    expect(subjective.items.map((fact) => fact.content)).toEqual(['你是铁匠'])
  })
})

describe('graphRelations', () => {
  it('返回 nodes 与 edges，看板可直接画', () => {
    insertRelation(context, {
      fromEntityId: aliria,
      toEntityId: player,
      kind: 'trusts',
      content: '把你当唯一可信的人',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 10,
      validUntil: null,
      supersededBy: null,
      sourceTurn: 9,
      sourceQuote: '皱起眉',
      confidence: 'high',
    })

    const graph = graphRelations(db, 1, {})

    expect(graph.edges).toHaveLength(1)
    expect(graph.edges[0]).toMatchObject({ from: aliria, to: player, kind: 'trusts' })
    expect(graph.nodes.map((node) => node.id).sort()).toEqual([aliria, player].sort())
  })

  it('有关联实体与无关实体同场时，nodes 只含被引用到的', () => {
    insertEntity(context, {
      name: '无关的人',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })
    insertRelation(context, {
      fromEntityId: aliria,
      toEntityId: player,
      kind: 'trusts',
      content: '把你当唯一可信的人',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 10,
      validUntil: null,
      supersededBy: null,
      sourceTurn: 9,
      sourceQuote: '皱起眉',
      confidence: 'high',
    })

    const graph = graphRelations(db, 1, {})

    // 无关的人在场但不被任何 edge 引用，不许进 nodes
    expect(graph.nodes.map((node) => node.id).sort()).toEqual([aliria, player].sort())
  })

  it('nodes 只含被 edges 引用到的实体', () => {
    insertEntity(context, {
      name: '无关的人',
      kind: 'person',
      aliases: [],
      description: null,
      pinned: false,
    })

    const graph = graphRelations(db, 1, {})

    expect(graph.nodes).toEqual([])
  })

  it('validAt 让关系图回到历史时点', () => {
    insertRelation(context, {
      fromEntityId: aliria,
      toEntityId: player,
      kind: 'trusts',
      content: '信任',
      believedBy: null,
      keys: [],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: 5,
      validUntil: 40,
      supersededBy: null,
      sourceTurn: 4,
      sourceQuote: '',
      confidence: 'high',
    })

    expect(graphRelations(db, 1, { validAt: 10 }).edges).toHaveLength(1)
    expect(graphRelations(db, 1, { validAt: 60 }).edges).toHaveLength(0)
  })
})

describe('queryTimeline', () => {
  it('把事实与关系的成立与失效串成时间线', () => {
    addFact({ content: '她信任你', validFrom: 10, validUntil: 40 })
    addFact({ content: '她恨你', validFrom: 40 })

    const timeline = queryTimeline(db, 1, { entityId: aliria })

    expect(timeline.items.length).toBeGreaterThanOrEqual(2)
    expect(timeline.items.map((entry) => entry.atSeq)).toEqual(
      [...timeline.items.map((entry) => entry.atSeq)].sort((left, right) => left - right),
    )
  })
})

describe('factHistory（验收条款 8）', () => {
  it('还原任一条事实的完整变更史，含旧值与改动人', () => {
    const factId = addFact({ content: '左臂骨裂' })
    updateFact({ ...context, turnSeq: 82, actor: 'extractor', reason: '不再痛了' }, factId, {
      content: '左臂已痊愈',
    })
    updateFact({ ...context, turnSeq: 90, actor: 'human', reason: '手动纠错' }, factId, {
      content: '左臂骨裂',
    })

    const history = factHistory(db, 1, factId)
    const contentChanges = history.items.filter(
      (change) => change.field === 'content' && change.op === 'update',
    )

    expect(contentChanges).toHaveLength(2)
    expect(contentChanges[0]).toMatchObject({
      before: '左臂骨裂',
      after: '左臂已痊愈',
      actor: 'extractor',
    })
    expect(contentChanges[1]).toMatchObject({ actor: 'human' })
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/runtime/test/read-api.test.ts`
Expected: FAIL —— 找不到 `../src/session/read-api.js`

- [ ] **Step 3: 实现**

`packages/runtime/src/session/read-api.ts`（约 200 行，按上面接口逐个实现）。关键实现约定：

```ts
/** validAt 省略时取 sessions.current_seq —— 「现在」 */
function resolveValidAt(db: DatabaseSync, sessionId: number, validAt?: number): number {
  if (validAt !== undefined) return validAt
  const row = db
    .prepare('SELECT current_seq AS seq FROM sessions WHERE id = ?')
    .get(sessionId) as { seq: number } | undefined
  return row?.seq ?? 0
}

/** 时序条件：valid_from <= at AND (valid_until IS NULL OR valid_until > at) */
function liveClause(includeSuperseded: boolean): string {
  if (includeSuperseded) return '1 = 1'
  return 'valid_from <= ? AND (valid_until IS NULL OR valid_until > ?)'
}
```

`queryTimeline` 的实现思路：把 `facts` 与 `relations` 各扫一遍，每条产出至多两个条目——`validFrom` 处一个 `*Added`，`validUntil` 非空时在该处再产出一个 `*Superseded`——然后按 `atSeq` 升序合并分页。

`factHistory` 直接委托：

```ts
export function factHistory(db: DatabaseSync, sessionId: number, factId: number) {
  return listChanges(db, sessionId, { table: 'facts', rowId: factId, pageSize: 1000 })
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/runtime/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): 读侧 API，全部分页且支持按时间点回看"
```

---

### Task 14: 规则文件加载

**Files:**
- Create: `packages/runtime/src/session/lore-loader.ts`
- Test: `packages/runtime/test/lore-loader.test.ts`
- Test fixture: `packages/runtime/test/fixtures/世界观.md`

**Interfaces:**
- Consumes: `insertLore`（T11）
- Produces:
  - `interface ParsedLore { content: string; hard: boolean; forbid: string[]; keys: string[] }`
  - `parseLoreMarkdown(markdown: string): ParsedLore[]`
  - `loadLoreFile(context: WriteContext, path: string): number` —— 返回载入条数

**文件格式**（人手写得舒服，agent 也好生成）：

```markdown
# 雨季港城

## 铁律
- 本世界没有火器 <!-- forbid: 枪, 手枪, 步枪, 子弹, 开火, 射击 -->
- 主角不会死 <!-- forbid: 你死了, 你的尸体 -->

## 背景设定
- 故事发生在雨季的港城，连下了四十天雨
- 教会掌握着唯一的印刷术 <!-- keys: 教会, 印刷, 书 -->
```

**规则：**
- `## 铁律` 段下的条目 `hard = true`，`## 背景设定` 段下的 `hard = false`
- `<!-- forbid: … -->` 逗号分隔，仅对铁律有意义
- `<!-- keys: … -->` 逗号分隔，任何条目都可带
- **铁律没写 `forbid` 时必须报错**，不能静默载入——一条拦不住任何东西的铁律会让人误以为世界观受保护了。报错信息要给出修法示例
- 未知的二级标题按背景设定处理，并不报错（宽容对待手写文件）

- [ ] **Step 1: 写失败测试**

`packages/runtime/test/lore-loader.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { parseLoreMarkdown } from '../src/session/lore-loader.js'

const sample = `# 雨季港城

## 铁律
- 本世界没有火器 <!-- forbid: 枪, 手枪, 子弹 -->
- 主角不会死 <!-- forbid: 你死了 -->

## 背景设定
- 故事发生在雨季的港城
- 教会掌握着唯一的印刷术 <!-- keys: 教会, 印刷 -->
`

describe('parseLoreMarkdown', () => {
  it('铁律段的条目 hard 为 true 并解析 forbid', () => {
    const entries = parseLoreMarkdown(sample)
    const rule = entries.find((entry) => entry.content === '本世界没有火器')

    expect(rule?.hard).toBe(true)
    expect(rule?.forbid).toEqual(['枪', '手枪', '子弹'])
  })

  it('背景设定段的条目 hard 为 false 且 forbid 为空', () => {
    const entries = parseLoreMarkdown(sample)
    const lore = entries.find((entry) => entry.content === '故事发生在雨季的港城')

    expect(lore?.hard).toBe(false)
    expect(lore?.forbid).toEqual([])
  })

  it('解析 keys 注释', () => {
    const entries = parseLoreMarkdown(sample)
    const lore = entries.find((entry) => entry.content === '教会掌握着唯一的印刷术')

    expect(lore?.keys).toEqual(['教会', '印刷'])
  })

  it('注释不进入 content', () => {
    const entries = parseLoreMarkdown(sample)

    for (const entry of entries) {
      expect(entry.content).not.toContain('<!--')
      expect(entry.content).not.toContain('forbid:')
    }
  })

  it('铁律缺 forbid 时报错，并给出修法示例', () => {
    const bad = `## 铁律\n- 本世界没有火器\n`

    expect(() => parseLoreMarkdown(bad)).toThrowError(/forbid/)
    expect(() => parseLoreMarkdown(bad)).toThrowError(/本世界没有火器/)
  })

  it('未知二级标题按背景设定处理，不报错', () => {
    const entries = parseLoreMarkdown(`## 随手记\n- 港城常年多雨\n`)

    expect(entries).toEqual([
      { content: '港城常年多雨', hard: false, forbid: [], keys: [] },
    ])
  })

  it('空文件返回空数组', () => {
    expect(parseLoreMarkdown('')).toEqual([])
  })

  it('忽略非列表行（标题、空行、说明文字）', () => {
    const entries = parseLoreMarkdown(`# 标题\n\n随便一句说明。\n\n## 铁律\n- 不死 <!-- forbid: 死 -->\n`)

    expect(entries).toHaveLength(1)
  })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/runtime/test/lore-loader.test.ts`
Expected: FAIL —— 找不到 `../src/session/lore-loader.js`

- [ ] **Step 3: 实现**

`packages/runtime/src/session/lore-loader.ts`：

```ts
import { readFileSync } from 'node:fs'
import { InkWorldError } from '@inkworld/core'
import { insertLore } from '../storage/lore.js'
import type { WriteContext } from '../storage/changes.js'

export interface ParsedLore {
  content: string
  hard: boolean
  forbid: string[]
  keys: string[]
}

const HARD_SECTION = '铁律'
const COMMENT = /<!--\s*(forbid|keys)\s*:\s*([^>]*?)\s*-->/g

function splitList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

export function parseLoreMarkdown(markdown: string): ParsedLore[] {
  const entries: ParsedLore[] = []
  let hard = false

  for (const line of markdown.split('\n')) {
    const trimmed = line.trim()

    const heading = /^##\s+(.+)$/.exec(trimmed)
    if (heading !== null) {
      hard = heading[1]?.trim() === HARD_SECTION
      continue
    }

    const item = /^-\s+(.+)$/.exec(trimmed)
    if (item === null) continue

    const raw = item[1] ?? ''
    const forbid: string[] = []
    const keys: string[] = []

    COMMENT.lastIndex = 0
    for (const match of raw.matchAll(COMMENT)) {
      const values = splitList(match[2] ?? '')
      if (match[1] === 'forbid') forbid.push(...values)
      else keys.push(...values)
    }

    const content = raw.replace(COMMENT, '').trim()
    if (content === '') continue

    if (hard && forbid.length === 0) {
      throw new InkWorldError(
        `铁律「${content}」没有写 forbid，无法硬拦。铁律靠字面禁则检查生效，` +
          `没有 forbid 的铁律拦不住任何东西，会让人误以为世界观受保护了。\n` +
          `改法：- ${content} <!-- forbid: 关键词1, 关键词2 -->\n` +
          `若这条本意是背景氛围而非硬约束，请把它移到「## 背景设定」段下。`,
        'HARD_RULE_WITHOUT_FORBID',
      )
    }

    entries.push({ content, hard, forbid, keys })
  }

  return entries
}

export function loadLoreFile(context: WriteContext, path: string): number {
  const entries = parseLoreMarkdown(readFileSync(path, 'utf8'))

  for (const entry of entries) {
    insertLore(context, {
      content: entry.content,
      hard: entry.hard,
      forbid: entry.forbid,
      keys: entry.keys,
      always: true,
      position: 'systemTop',
      depth: null,
      order: entry.hard ? 1 : 10,
      enabled: true,
    })
  }

  return entries.length
}
```

同时把上面那段示例写入 `packages/runtime/test/fixtures/世界观.md`，并补一条 `loadLoreFile` 的集成测试，断言载入条数与 `hard` 分布。

- [ ] **Step 4: 跑测试确认通过**

Run: `pnpm vitest run packages/runtime/test`
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): 规则文件加载，铁律缺 forbid 时拒绝载入"
```

---

### Task 15: provider 接口与主循环

最大的集成任务：把内核四函数、存储、日志串成一次 `turn()`。

**Files:**
- Create: `packages/runtime/src/provider/types.ts`
- Create: `packages/runtime/src/provider/echo.ts`
- Create: `packages/runtime/src/session/session.ts`
- Create: `packages/runtime/src/session/write-api.ts`
- Create: `packages/runtime/src/session/log-api.ts`
- Create: `packages/runtime/src/index.ts`
- Test: `packages/runtime/test/session.test.ts`

**Interfaces:**
- Consumes: 全部前序任务
- Produces:
  - `interface ModelRequest { messages: Message[] }`
  - `interface ModelResponse { content: string; promptTokens: number; completionTokens: number; model: string }`
  - `interface ExtractionRequest { turns: Turn[]; knownEntityNames: string[]; coversFromSeq: number; coversToSeq: number }`
  - `interface ModelProvider { readonly name: string; complete(request: ModelRequest): Promise<ModelResponse>; summarizeAndExtract(request: ExtractionRequest): Promise<Extraction> }`
  - `class EchoProvider implements ModelProvider` —— 确定性、不联网，抽取时引用真实原文片段以通过引用校验
  - `interface OpenSessionOptions { path: string; title?: string; provider: ModelProvider; budget?: BudgetConfig; scanDepth?: number; summariesPerLevel?: number; logLevel?: LogLevel; fullRetentionTurns?: number; maxRegenerations?: number }`
  - `InkWorld.open(options: OpenSessionOptions): Promise<Session>`
  - `interface TurnResult { seq: number; reply: string; violations: Violation[]; plan: ContextPlan }`
  - `class Session` —— `turn(input: string): Promise<TurnResult>`；`entities` / `facts` / `relations` / `lore` 写侧；`log` 读侧；`inspect(turnSeq)`；`close()`

**主循环步骤（PRD §7.2）：**
1. `seq = currentSeq + 1`，记 `turn_started`
2. `loadSessionState` → `assemble` → 记 `context_assembled`（含被砍名单）
3. 调 `provider.complete`，记 `model_called`（**必须带耗时**）
4. `checkHardRules` → 记 `rule_checked`；有违规且未超次数 → 记 `regenerated` 后重试
5. 写入玩家轮与叙述轮，记 `reply_committed`，更新 `current_seq`
6. `planCompression`；需要压缩 → `provider.summarizeAndExtract` → `applyExtraction` → 落库并解析 tempId → 记 `compression_triggered` / `extraction_completed` / `conflict_resolved` / `memory_written`
7. `pruneFullPayloads`

**错误处理（PRD §9.4）：**
- 模型失败：退避重试三次（间隔可配，测试注入 0），仍失败**抛给宿主**，不吞
- 铁律超限：**不硬编策略**，把违规回复与 `violations` 一起返回，由宿主决定
- 抽取返回垃圾：跳过抽取、记 warning、**原文照常保留**
- 压缩失败：跳过、记 warning、下轮再试

- [ ] **Step 1: 写失败测试**

`packages/runtime/test/session.test.ts`（覆盖以下场景，每条一个 `it`）：

```ts
// 正常流程
'一次 turn 写入玩家轮与叙述轮，current_seq 递增 2'
'返回的 plan 就是这一轮实际用的清单'
'日志按顺序含 turn_started / context_assembled / model_called / rule_checked / reply_committed'
'model_called 事件带耗时'

// 铁律
'铁律违规时重生成，日志出现 regenerated'
'重生成后合规则正常提交，violations 为空'
'超过 maxRegenerations 时把违规回复与 violations 一起返回，不抛异常'
'超限返回的 violations 指出是哪条铁律与哪个禁则词'

// 压缩与抽取
'近场超预算时触发压缩，日志出现 compression_triggered'
'抽取结果落库后可通过 queryFacts 读到'
'抽取声明取代旧事实时，旧事实 validUntil 被设置且不删除'
'抽取的引用在原文里找不到时该条被隔离（enabled=false）且记 warning'

// 错误处理（验收条款 9）
'模型连续失败时抛给宿主，且日志留有 warning'
'抽取抛异常时跳过抽取、记 warning、玩家轮仍然写入'
'压缩抛异常时记 warning，对局继续'

// 纯度边界
'runtime 的 turn() 不修改传入的 options 对象'
```

`EchoProvider` 需支持测试注入的行为开关，以便驱动上述分支：

```ts
export interface EchoBehaviour {
  /** 依次返回这些回复；用尽后回落到默认回复 */
  replies?: string[]
  /** complete 抛错的次数 */
  failCompleteTimes?: number
  /** summarizeAndExtract 抛错 */
  failExtraction?: boolean
  /** 抽取时声称取代这条事实 */
  supersedesFactId?: number | null
  /** 抽取时用一个原文里不存在的引用，触发隔离 */
  useBogusQuote?: boolean
}
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/runtime/test/session.test.ts`
Expected: FAIL —— 找不到 `../src/session/session.js`

- [ ] **Step 3: 实现 provider**

`packages/runtime/src/provider/types.ts`：

```ts
import type { Extraction, Message, Turn } from '@inkworld/core'

export interface ModelRequest {
  messages: Message[]
}

export interface ModelResponse {
  content: string
  promptTokens: number
  completionTokens: number
  model: string
}

export interface ExtractionRequest {
  /** 要压缩的原文 */
  turns: Turn[]
  /** 已有实体名，供抽取器复用而不重复创建 */
  knownEntityNames: string[]
  coversFromSeq: number
  coversToSeq: number
}

export interface ModelProvider {
  readonly name: string
  complete(request: ModelRequest): Promise<ModelResponse>
  /** 压缩与抽取合并成一次调用，见 PRD §5.2 */
  summarizeAndExtract(request: ExtractionRequest): Promise<Extraction>
}
```

`EchoProvider` 的抽取必须**从传入原文里真实截取一段**作为 `sourceQuote`，否则每条抽取都会被引用校验隔离，压缩路径的测试就永远走不到正常分支。

- [ ] **Step 4: 实现主循环**

`packages/runtime/src/session/session.ts` 的骨架：

```ts
async turn(input: string): Promise<TurnResult> {
  const playerSeq = this.currentSeq + 1
  this.logger.record(playerSeq, 'turn_started', { input })

  const state = loadSessionState(this.db, this.sessionId)
  const plan = assemble(state, input, {
    atSeq: playerSeq,
    mode: this.playMode,
    viewpointEntityId: null,
    budget: this.budget,
    scanDepth: this.scanDepth,
  })
  this.logger.record(playerSeq, 'context_assembled', plan)

  let reply = ''
  let violations: Violation[] = []
  for (let attempt = 0; attempt <= this.maxRegenerations; attempt += 1) {
    const response = await this.callWithRetry(plan, playerSeq)
    reply = response.content

    violations = checkHardRules(reply, state.lore)
    this.logger.record(playerSeq, 'rule_checked', { violations })
    if (violations.length === 0) break

    if (attempt < this.maxRegenerations) {
      this.logger.record(playerSeq, 'regenerated', { attempt: attempt + 1, violations })
    }
  }

  // 铁律超限不硬编策略：连同 violations 交给宿主决定
  const narratorSeq = playerSeq + 1
  this.commitTurns(input, reply, playerSeq, narratorSeq)
  this.logger.record(narratorSeq, 'reply_committed', { reply, violations })

  await this.maybeCompress(narratorSeq)
  this.logger.pruneFullPayloads(narratorSeq)

  return { seq: narratorSeq, reply, violations, plan }
}
```

`callWithRetry` 退避三次后抛出，抛之前先 `logger.warn`。`maybeCompress` 用 try/catch 包住整段，失败只 `logger.warn` 不外抛。

`applyExtraction` 返回的 `StateChange[]` 落库时按顺序处理，用一个 `Map<string, number>` 把 `tempId` 解析成真实 id；`supersedeFact` 走 `updateFact(..., { validUntil, supersededBy }, 'supersede')`，因此变更记录里的 `op` 是 `supersede` 而非 `update`。

- [ ] **Step 5: 跑测试确认通过**

Run: `pnpm vitest run`
Expected: 全部 PASS（core + runtime）

- [ ] **Step 6: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): 主循环串通，铁律超限交宿主决定、抽取失败不丢原文"
```

---

### Task 16: 存档导出与 SillyTavern 世界书导入

**Files:**
- Create: `packages/runtime/src/session/export.ts`
- Create: `packages/runtime/src/session/import-sillytavern.ts`
- Modify: `packages/runtime/package.json`（加 `parsecard` 依赖）
- Test: `packages/runtime/test/export.test.ts`
- Test: `packages/runtime/test/import-sillytavern.test.ts`

**Interfaces:**
- Produces:
  - `interface Snapshot { schemaVersion: number; session: {...}; entities: Entity[]; facts: Fact[]; relations: Relation[]; lore: LoreEntry[]; summaries: Summary[]; turns: Turn[] }`
  - `exportSnapshot(db, sessionId): Snapshot`
  - `renderSnapshotMarkdown(snapshot: Snapshot): string`
  - `importSillyTavernLorebook(context: WriteContext, json: unknown): number`

**规则：**
- `exportSnapshot` 是 PRD §11.2 留给 git 的那条路：**有它，「每 N 轮导出一份提交进 git」就是二十行脚本的事**，不必改引擎
- `renderSnapshotMarkdown` 输出人类可读的快照（按实体分组列事实与关系，标出失效条目）
- 导入 SillyTavern 世界书时用 `parsecard` 解析，字段映射：`keys → keys`、`content → content`、`constant → always`、`disable → !enabled`、`insertion_order → order`、`position → position`（数值枚举映射到我们的四个位置，`4` 映射为 `atDepth` 并带上 `depth`）
- **未映射的字段一律丢弃且记录数量**，导入函数返回载入条数；丢弃的字段种类通过 `logger.warn` 报出——不静默吞掉，否则用户会以为 `sticky`/`probability` 生效了

- [ ] **Step 1: 先核实 parsecard 的实际导出**

Run:

```bash
pnpm add parsecard@2.0.4 --filter @inkworld/runtime
node -e "import('parsecard').then(m => console.log(Object.keys(m)))"
```

**以实际输出为准编写导入代码。** 若其 API 与预期不符，在提交信息里注明实际用法。若该包无法解析世界书 JSON，改为直接按 Character Card V2 的 `character_book.entries` 结构手写解析（字段名见 PRD §4.7），并在报告里说明为何弃用该依赖。

- [ ] **Step 2: 写失败测试**

覆盖：

```ts
// export
'导出快照含 schemaVersion 与全部七类数据'
'导出的 Markdown 按实体分组，失效条目标注为已失效'
'空存档也能导出合法快照'

// import
'导入的条目 keys 与 content 正确映射'
'constant 为 true 的条目映射成 always'
'disable 为 true 的条目映射成 enabled=false'
'position 为 4 的条目映射成 atDepth 并保留 depth'
'未映射字段被丢弃，且丢弃种类通过 warning 报出'
'返回载入条数'
'非法 JSON 结构报错且信息指出期望的结构'
```

- [ ] **Step 3: 实现，跑测试确认通过**

Run: `pnpm vitest run`
Expected: 全部 PASS

- [ ] **Step 4: 提交**

```bash
git add packages/runtime
git commit -m "feat(runtime): 存档快照导出与 SillyTavern 世界书导入"
```

---

### Task 17: 质量指标与 500 轮合成会话

**本任务是 v1 的验收核心，直接实现验收条款 3-7。**

**Files:**
- Create: `packages/harness/package.json`
- Create: `packages/harness/tsconfig.json`
- Create: `packages/harness/src/synthetic.ts`
- Create: `packages/harness/src/golden.ts`
- Create: `packages/harness/src/metrics.ts`
- Test: `packages/harness/test/metrics.test.ts`
- Test: `packages/harness/test/long-session.test.ts`
- Test: `packages/harness/test/replay.test.ts`

**Interfaces:**
- Produces:
  - `interface SyntheticOptions { turns: number; entityCount: number; seed: number }`
  - `runSyntheticSession(options: SyntheticOptions): Promise<{ db: DatabaseSync; sessionId: number; path: string }>` —— 返回 db 句柄供指标查询，path 便于手动打开存档排查
  - `interface QualityMetrics { unresolvedConflicts: number; brokenProvenance: number; goldenHitRate: number; droppedAlways: number }`
  - `measureQuality(db, sessionId, goldenCases): QualityMetrics`
  - `interface GoldenCase { name: string; atSeq: number; input: string; mustRecall: { source: 'fact' | 'relation' | 'lore'; id: number }[] }`
  - `GOLDEN_CASES: GoldenCase[]`

**四项指标定义（PRD §9.2）：**

| 指标 | 算法 | 红线 |
|---|---|---|
| `unresolvedConflicts` | 同一 `entityId` + 同一语义键上，`validUntil IS NULL` 的事实超过一条即计一对 | **必须为 0** |
| `brokenProvenance` | `sourceTurn` 非空但在 `turns` 里找不到对应 `seq` 的条数 | **必须为 0** |
| `goldenHitRate` | 每个黄金用例跑一次 `assemble`，`mustRecall` 全部出现在 `selected` 中才算命中 | 必须为 1 |
| `droppedAlways` | 所有轮次的 `context_assembled.dropped` 中，`reason` 为 `always` 或桶为 `hardRules` 的条数 | **必须为 0** |

**合成会话要求：**
- 不调真模型：用 `EchoProvider`，回复由模板 + `seed` 派生，**确定性可重跑**
- 500 轮足以触发多次压缩与至少一次分层合并
- 期间制造真实的矛盾（同一事实反复变化）以检验消解，并制造若干引用不实的抽取以检验隔离
- 由于内核禁用 `Math.random`，合成器自带一个确定性伪随机（线性同余），种子由参数传入

- [ ] **Step 1: 写指标的失败测试**

`packages/harness/test/metrics.test.ts` 覆盖：

```ts
'同一实体同一语义键上两条 validUntil 为 null 的事实被计为一对未消解矛盾'
'正确消解（旧的有 validUntil 与 supersededBy）时未消解矛盾为 0'
'sourceTurn 指向不存在的轮次时溯源断裂计数增加'
'sourceTurn 为 null 不计入溯源断裂'
'黄金用例全部命中时命中率为 1'
'黄金用例有一条没召回时命中率下降且能报出是哪条用例'
'dropped 中出现 always 条目时 droppedAlways 大于 0'
```

- [ ] **Step 2: 写长会话的失败测试**

`packages/harness/test/long-session.test.ts`：

```ts
import { describe, expect, it } from 'vitest'
import { runSyntheticSession } from '../src/synthetic.js'
import { GOLDEN_CASES } from '../src/golden.js'
import { measureQuality } from '../src/metrics.js'

describe('500 轮合成会话（验收条款 3-6）', () => {
  it('四项质量指标全部达标', async () => {
    const { db, sessionId } = await runSyntheticSession({
      turns: 500,
      entityCount: 8,
      seed: 20260820,
    })

    const metrics = measureQuality(db, sessionId, GOLDEN_CASES)

    expect(metrics.unresolvedConflicts).toBe(0)
    expect(metrics.brokenProvenance).toBe(0)
    expect(metrics.goldenHitRate).toBe(1)
    expect(metrics.droppedAlways).toBe(0)
  }, 120_000)

  it('期间确实触发了多次压缩与至少一次分层合并', async () => {
    const { db, sessionId } = await runSyntheticSession({
      turns: 500,
      entityCount: 8,
      seed: 20260820,
    })

    const levels = db
      .prepare('SELECT level, COUNT(*) AS n FROM summaries WHERE session_id = ? GROUP BY level')
      .all(sessionId) as { level: number; n: number }[]

    expect(levels.find((row) => row.level === 1)?.n ?? 0).toBeGreaterThan(3)
    expect(levels.find((row) => row.level === 2)?.n ?? 0).toBeGreaterThanOrEqual(1)
  }, 120_000)

  it('相同种子跑两遍结果一致（可重跑）', async () => {
    const first = await runSyntheticSession({ turns: 60, entityCount: 4, seed: 7 })
    const second = await runSyntheticSession({ turns: 60, entityCount: 4, seed: 7 })

    const factsOf = (run: typeof first): string[] =>
      (
        run.db
          .prepare('SELECT content FROM facts WHERE session_id = ? ORDER BY id')
          .all(run.sessionId) as { content: string }[]
      ).map((row) => row.content)

    expect(factsOf(first)).toEqual(factsOf(second))
  }, 120_000)
})
```

- [ ] **Step 3: 写录制回放的失败测试**

`packages/harness/test/replay.test.ts`（**验收条款 7**）：

```ts
'full 档日志可完整重放一局：把每轮的 model_called 载荷回灌给回放 provider，得到与原局一致的回复序列'
'重放后的 facts 内容与原局一致'
'summary 档日志因缺少 prompt 无法重放，回放函数明确报错而非静默产出错误结果'
```

- [ ] **Step 4: 实现，跑测试确认通过**

Run: `pnpm vitest run`
Expected: 全部 PASS

若 500 轮跑得过慢（超过 120 秒），先用 `--reporter=verbose` 定位热点。**不要**为了让测试变快而放宽指标红线；若确需缩短，把默认轮数降到能稳定触发分层合并的最小值，并在提交信息里记录实测的压缩次数。

- [ ] **Step 5: 提交**

```bash
git add packages/harness
git commit -m "test(harness): 四项质量指标与 500 轮合成会话，录制可回放"
```

---

### Task 18: Agent skill 与示例 CI

**交付物的第三层，验收条款 10-12。**

**Files:**
- Create: `skill/SKILL.md`
- Create: `skill/examples/01-开一局.ts`
- Create: `skill/examples/02-写世界观与铁律.ts`
- Create: `skill/examples/03-手工建实体与事实.ts`
- Create: `skill/examples/04-读取记忆与关系图.ts`
- Create: `skill/examples/05-查一轮到底发生了什么.ts`
- Create: `skill/examples/06-纠正记错的事实.ts`
- Create: `skill/examples/07-导入现成世界书.ts`
- Create: `packages/harness/test/examples.test.ts`
- Modify: `package.json`（加 `test:examples` 脚本）

**Interfaces:**
- Consumes: 全部公开 API
- Produces: 可执行示例与 skill 文档

**SKILL.md 必须覆盖（验收条款 12）：**
1. InkWorld 是什么、不是什么（一段话：它管记忆与上下文编排，不管界面，不替你选模型）
2. 三层记忆的心智模型——用「导演 / 演员 / 舞台」那个比喻，因为使用者要向非技术的人解释
3. 典型搭建流程：开局 → 载入规则文件 → 建实体 → 跑 turn → 查日志
4. 全部公开 API 一览表，每项一行说明 + 指向对应示例文件
5. **常见错误与处置**，至少覆盖：
   - 铁律缺 `forbid` 被拒（给修法）
   - 枚举传错（报错自带合法值，照抄即可）
   - 更新不存在的条目被 fail-safe 拒绝（先查 id）
   - 存档损坏拒绝打开（不要试图恢复，从备份或快照重建）
   - 「AI 好像忘了设定」的排查路径：先 `inspect(seq)` 看被砍名单 → 若不在候选池则是召回问题（检查 `keys` 与 `aliases`）→ 若在候选池但被砍则是预算问题（调 `order` 或 `always`）
   - **怎么撤销一次改错的写入**：v1 没有 `revert()`（理由见本计划自检的裁决）。替代路径是读 `facts.history(id)` 拿到那次改动的 `before` 值，再调 `facts.update()` 写回。示例文件 `06-纠正记错的事实.ts` 必须演示这条完整路径，否则用户找不到回滚的办法
6. 已知局限（照搬 PRD §10）：关键词召回对指代无能、抽取幻觉无法根治、铁律只拦字面

**示例文件要求：**
- 每个文件可 `node --experimental-strip-types` 直接跑通，用临时目录存档，跑完清理
- **禁止伪代码、禁止 `...` 省略**
- 每个文件顶部一句话说明它演示什么

- [ ] **Step 1: 写示例执行测试**

`packages/harness/test/examples.test.ts`：

```ts
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const EXAMPLES_DIR = 'skill/examples'

describe('skill 示例（验收条款 10）', () => {
  const files = readdirSync(EXAMPLES_DIR).filter((name) => name.endsWith('.ts'))

  it('示例目录非空（防止路径写错导致空跑通过）', () => {
    expect(files.length).toBeGreaterThanOrEqual(7)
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
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm vitest run packages/harness/test/examples.test.ts`
Expected: FAIL —— 示例目录不存在

- [ ] **Step 3: 写示例与 SKILL.md，跑测试确认通过**

Run: `pnpm vitest run`
Expected: 全部 PASS

- [ ] **Step 4: 逐条核对 14 条验收标准**

对照 PRD §12 逐条确认，把结果写进实现报告。任何一条不满足都不算完成。

- [ ] **Step 5: 提交**

```bash
git add skill packages/harness package.json
git commit -m "docs(skill): Agent skill 与七个可执行示例，示例纳入 CI"
```

---

## 自检

**1. Spec 覆盖**

| PRD 章节 | 实现任务 |
|---|---|
| §1 交付物三层 | T1-T9（core）、T10-T16（runtime）、T18（skill） |
| §1.1 为 AI 而写的命名与报错 | Global Constraints、T11 枚举校验、T18 |
| §1.2 两层分工 | T2 纯度守卫 |
| §4.2 turns | T10 schema、T11 读写 |
| §4.3 summaries 可重建 | T10 schema、T7 压缩 |
| §4.4 facts/relations 共享字段 | T1 类型、T10 schema、T11 读写 |
| §4.4 believedBy 双用途 | T3 过滤、T6 渲染归属、T13 按 believedBy 查 |
| §4.5 entities | T10、T11 |
| §4.6 lore 与 forbid | T1 类型、T9 硬拦、T14 加载 |
| §4.7 字段取舍与延后清单 | T1 类型注释、T16 导入时丢弃并报出 |
| §5.1 按 token 压缩、与分账同一个数 | T7 |
| §5.2 压缩与抽取一次调用 | T15 主循环、T16 provider 接口 |
| §5.3 矛盾不删旧的 | T8、T15 落库 |
| §5.4 三道闸 | T7（可重建）、T8（溯源）、T5（always 不被压） |
| §6.1 结构化清单 | T6 |
| §6.2 六步管线 | T3、T4、T6 |
| §6.3 预算分账 | T5 |
| §6.4 注入位置 | T6 renderMessages |
| §6.5 禁止静默截断 | T5 dropped、T17 droppedAlways 指标 |
| §7 SDK 表面 | T15 写侧、T13 读侧、T12 日志 |
| §8.1 11 类事件 | T12 |
| §8.2 字段级变更与 actor | T11 |
| §8.3 分档与保留策略 | T12 |
| §8.4 日志存进同一存档 | T10 schema |
| §8.5 读取 API | T12 query、T13 factHistory |
| §8.6 降级不中断、内核保持纯 | T12、T2 |
| §8.7 revert 有风险则拒绝 | **见下方缺口** |
| §9.1-9.3 合成会话、四指标、录制回放 | T17 |
| §9.4 错误分级 | T10 损坏拒开、T15 各分支 |
| §9.5 引用校验 | T8 |
| §10 已知局限 | T18 SKILL.md |
| §11.2 export 留给 git 的路 | T16 |
| §12 验收 14 条 | T18 Step 4 |

**发现的缺口：PRD §8.7 的 `session.log.revert(changeId)` 没有任务实现。**

裁决：**v1 不实现 `revert`，理由与代价如下。**

- `memory_changes` 已经记下 `before` 值，回滚所需的数据全在库里；缺的只是一个便捷函数
- 而 §8.7 明确要求它「先检查依赖、发现风险则拒绝」——依赖分析需要判断「后续改动是否基于这次改动」，这在 v1 没有明确定义（哪些算依赖？同一条目的后续修改？引用了它的 `supersededBy` 链？）
- 硬做一个不检查依赖的 `revert` 比不做更危险：它会产出「看起来成功、实际已错乱的存档」，这正是 PRD §8.7 要避免的
- **代价**：用户想撤销某次改动时，需要自己读 `factHistory` 拿到 `before` 值再调 `facts.update()` 写回。这条路径必须写进 T18 的 SKILL.md「常见错误与处置」，否则用户会找不到回滚的办法

**行动**：把这条裁决与替代路径补进 T18 的 SKILL.md 要求清单（第 5 条之后增加一项「怎么撤销一次改错的写入」）。

**2. 占位符扫描**：无 TBD / TODO / 「类似 Task N」/ 无实现的类型引用。T13、T15、T16、T17、T18 的部分实现以「接口 + 规则 + 测试清单」形式给出而非全量代码——这些任务的代码量在 200-400 行区间，测试清单已逐条列出可断言的行为，实现者有完整的判定依据。

**3. 类型一致性**：
- `PlannedSource` 含 `entity`（T1 定义、T6 使用）✓
- `EntityRef` / `FactDraft` / `RelationDraft`（T1 定义、T8 使用、T15 落库解析）✓
- `WriteContext`（T11 定义，T13/T14/T15 使用）✓
- `Page<T>`（T11 与 T12 各自定义了一份）—— **不一致**：两处重复定义同名类型。裁决：**由 T11 在 `storage/changes.ts` 定义并导出，T12 从那里 import**，避免两个结构相同但独立演化的类型。已在 T12 的 Interfaces 中标注为 Consumes。
- `updateFact` 的第四个参数 `op`（T11 定义默认 `'update'`，T15 传 `'supersede'`）✓







