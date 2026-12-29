import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { countTokens, DEFAULT_BUDGET, type BudgetConfig, type Extraction } from '@inkworld/core'
import {
  InkWorld,
  type ExtractionRequest,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type Session,
} from '@inkworld/runtime'

export interface SyntheticOptions {
  turns: number
  entityCount: number
  seed: number
  compressionTargetRatio?: number
}

/** 合成会话用的预算：recent 1000 token，让 500 轮内多次触发压缩与分层合并 */
export const SYNTHETIC_BUDGET: BudgetConfig = {
  total: 2000,
  shares: DEFAULT_BUDGET.shares,
}

export const entityName = (index: number): string => `旅人${index}`
export const entityAlias = (index: number): string => `第${index}号`

/** 线性同余伪随机。内核禁用 Math.random，合成器自带确定性随机源 */
class Lcg {
  private state: number

  constructor(seed: number) {
    this.state = seed >>> 0
  }

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0
    return this.state / 0x1_0000_0000
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length) % items.length] as T
  }
}

/**
 * 确定性 provider：回复由模板 + seed 派生，不联网。
 * 抽取引用真实原文片段以通过引用校验；每第 11 次抽取故意用假引用，
 * 检验隔离路径。事实的语义键（冒号前的部分）每次抽取唯一，
 * 未消解矛盾指标因此可以归零 —— 冲突场景由 runSyntheticSession 主动注入。
 */
class SyntheticProvider implements ModelProvider {
  readonly name = 'synthetic'

  #random: Lcg
  #replyCount = 0
  #extractionCount = 0

  constructor(seed: number, private readonly names: string[]) {
    this.#random = new Lcg(seed)
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.#replyCount += 1
    const who = this.names.length > 0 ? this.#random.pick(this.names) : '旅人0'
    const other = this.names.length > 1 ? this.#random.pick(this.names) : '旅人1'
    const scene = this.#random.pick(['码头', '教堂', '巷口', '城墙下', '酒馆'])
    const filler = this.#random.pick([
      '雨还在下，屋檐的水线连成了帘。',
      '远处的钟声被雷声盖过去了一半。',
      '石板路上的积水映着灯笼的红光。',
      '风从海面上压过来，带着咸味。',
      '有人在暗处低声数着硬币。',
    ])
    const content = `${who}在${scene}遇到${other}。${filler}${who}压低声音说了一句什么，然后消失在雨幕深处。这是第${this.#replyCount}个场景。`

    return {
      content,
      promptTokens: request.messages.reduce((sum, message) => sum + countTokens(message.content), 0),
      completionTokens: countTokens(content),
      model: 'synthetic',
    }
  }

  async summarizeAndExtract(request: ExtractionRequest): Promise<Extraction> {
    const index = this.#extractionCount
    this.#extractionCount += 1

    const first = request.turns[0]
    if (first === undefined) {
      return {
        summary: {
          level: request.targetLevel,
          coversFromSeq: request.coversFromSeq,
          coversToSeq: request.coversToSeq,
          content: `【摘要${index}】这一段在雨里过去了。`,
          sourceSummaryIds: request.sourceSummaryIds,
          tokenCount: 12,
        },
        facts: [],
        relations: [],
      }
    }

    // 每 11 次抽取里有一次引用不实，走隔离路径
    const bogus = index % 11 === 10
    const quote = bogus
      ? '这句引用在任何一轮原文里都不存在'
      : first.content.slice(0, Math.min(8, first.content.length))

    const entityNameAtIndex = this.names[index % Math.max(1, this.names.length)] ?? '旅人0'

    return {
      summary: {
        level: request.targetLevel,
        coversFromSeq: request.coversFromSeq,
        coversToSeq: request.coversToSeq,
        content: `【摘要${index}】第${request.coversFromSeq}到${request.coversToSeq}句：他们在雨里周旋，信任与警惕交替增长。`,
        sourceSummaryIds: request.sourceSummaryIds,
        tokenCount: 16,
      },
      facts: [
        {
          entityName: entityNameAtIndex,
          content: `状态${index}：第${index}次观察，警惕程度${index % 7}`,
          keys: [`状态${index}`],
          believedByName: null,
          sourceTurn: first.seq,
          sourceQuote: quote,
          supersedesFactId: null,
        },
      ],
      relations: [],
    }
  }
}


export interface SyntheticRun {
  db: DatabaseSync
  sessionId: number
  path: string
}

/** 跑一局确定性的合成会话。不调真模型，同种子可重跑 */
export async function runSyntheticSession(options: SyntheticOptions): Promise<SyntheticRun> {
  const names = Array.from({ length: options.entityCount }, (_unused, index) => entityName(index))
  const path = join(mkdtempSync(join(tmpdir(), 'inkworld-harness-')), 'synthetic.db')
  const provider = new SyntheticProvider(options.seed, names)

  const session = await InkWorld.open({
    path,
    title: `合成会话 seed=${options.seed}`,
    provider,
    budget: SYNTHETIC_BUDGET,
    compressionTargetRatio: options.compressionTargetRatio ?? 1,
    logLevel: 'full',
    retryDelayMs: 0,
  })

  for (const [index, name] of names.entries()) {
    const entityId = session.entities.add({
      name,
      kind: 'person',
      aliases: [entityAlias(index)],
      description: index === 0 ? `${name}：红发，左手有旧伤，总在码头出现` : null,
      pinned: index === 0,
    })
    void entityId
  }
  session.lore.add({
    content: '本世界没有火器',
    hard: true,
    forbid: ['枪', '手枪', '子弹'],
    keys: [],
    always: true,
    position: 'systemTop',
    depth: null,
    order: 1,
    enabled: true,
  })
  session.lore.add({
    content: '故事发生在雨季的港城，连下了四十天雨',
    hard: false,
    forbid: [],
    keys: ['港城', '雨季'],
    always: true,
    position: 'systemTop',
    depth: null,
    order: 10,
    enabled: true,
  })

  for (let turn = 1; turn <= options.turns; turn += 1) {
    const speakerIndex = turn % Math.max(1, options.entityCount)
    const input =
      turn % 20 === 0
        ? `第${turn}句：${entityAlias(speakerIndex)}提起港城的传闻，状况怎么样了`
        : `第${turn}句：${entityName(speakerIndex)}往前走了一步`

    await session.turn(input)
    // 让出事件循环：500 轮同步 SQLite 操作会长时间占住 worker，
    // 不让出的话 vitest 主进程的 RPC 调用会超时报 unhandled error
    await new Promise<void>((resolve) => setImmediate(resolve))

    // 每 40 轮注入一次真实矛盾：同一实体同一语义键换值，正确消解（旧的设置 validUntil）
    if (turn % 40 === 0) {
      injectResolvedConflict(session, speakerIndex, turn)
    }
  }

  return { db: session.database, sessionId: session.id, path }
}

function injectResolvedConflict(session: Session, entityIndex: number, turn: number): void {
  const entityId = session.entities.get(entityIndex + 1).id
  const semanticKey = `心结${entityIndex}`
  const existing = session.facts
    .query({ entityId, includeSuperseded: false })
    .items.filter((fact) => fact.content.startsWith(`${semanticKey}：`))

  const newValue = `${semanticKey}：第${turn}轮时值发生了变化`
  if (existing.length === 0) {
    session.facts.add({
      entityId,
      content: newValue,
      believedBy: null,
      keys: [semanticKey],
      always: false,
      position: 'atDepth',
      depth: 2,
      order: 100,
      enabled: true,
      validFrom: turn * 2,
      validUntil: null,
      supersededBy: null,
      sourceTurn: turn * 2 - 1,
      sourceQuote: null,
      confidence: 'high',
    })
    return
  }

  // 正确消解：旧的设 validUntil 与 supersededBy，两条都保留
  const newId = session.facts.add({
    entityId,
    content: newValue,
    believedBy: null,
    keys: [semanticKey],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: turn * 2,
    validUntil: null,
    supersededBy: null,
    sourceTurn: turn * 2 - 1,
    sourceQuote: null,
    confidence: 'high',
  })
  const oldest = existing[0]
  if (oldest !== undefined) {
    session.facts.update(
      oldest.id,
      { validUntil: turn * 2, supersededBy: newId },
      { actor: 'extractor', reason: '矛盾消解：新观察取代旧值' },
    )
  }
}
