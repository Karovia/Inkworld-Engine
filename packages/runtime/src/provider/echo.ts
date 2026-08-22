import { countTokens, type Extraction } from '@inkworld/core'
import type {
  ExtractionRequest,
  ModelProvider,
  ModelRequest,
  ModelResponse,
} from './types.js'

/** 测试注入的行为开关，驱动主循环的各条分支 */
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

const DEFAULT_REPLY = '你推开门，雨水扑面而来。'

/**
 * 确定性、不联网的 provider。压缩路径的抽取必须引用真实原文片段，
 * 否则每条都会被引用校验隔离，正常分支永远走不到。
 */
export class EchoProvider implements ModelProvider {
  readonly name = 'echo'

  // 内部状态用真私有字段：provider 自身的计数不该出现在宿主的序列化快照里
  #replyIndex = 0
  #completeCalls = 0
  readonly #behaviour: EchoBehaviour

  constructor(behaviour: EchoBehaviour = {}) {
    this.#behaviour = behaviour
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.#completeCalls += 1
    const failTimes = this.#behaviour.failCompleteTimes ?? 0
    if (this.#completeCalls <= failTimes) {
      throw new Error(`echo: 注入的第 ${this.#completeCalls} 次模型失败`)
    }

    const scripted = this.#behaviour.replies
    const content =
      scripted !== undefined && this.#replyIndex < scripted.length
        ? (scripted[this.#replyIndex++] ?? DEFAULT_REPLY)
        : DEFAULT_REPLY

    return {
      content,
      promptTokens: request.messages.reduce((sum, message) => sum + countTokens(message.content), 0),
      completionTokens: countTokens(content),
      model: 'echo',
    }
  }

  async summarizeAndExtract(request: ExtractionRequest): Promise<Extraction> {
    if (this.#behaviour.failExtraction) {
      throw new Error('echo: 注入的抽取失败')
    }

    const first = request.turns[0]
    // 引用必须真实存在于 sourceTurn 那一轮的原文里，否则被引用校验隔离
    const quote =
      first === undefined || this.#behaviour.useBogusQuote
        ? '这句引用原文里根本没有'
        : first.content.slice(0, Math.min(6, first.content.length))

    const facts =
      first === undefined
        ? []
        : [
            {
              entityName: '艾莉亚',
              content: '左臂骨裂',
              keys: ['手臂'],
              believedByName: null,
              sourceTurn: first.seq,
              sourceQuote: quote,
              supersedesFactId: this.#behaviour.supersedesFactId ?? null,
            },
          ]

    return {
      summary: {
        level: request.targetLevel,
        coversFromSeq: request.coversFromSeq,
        coversToSeq: request.coversToSeq,
        content: first === undefined ? '【章摘要】合并生成' : `【摘要】${first.content}`,
        sourceSummaryIds: request.sourceSummaryIds,
        tokenCount: 10,
      },
      facts,
      relations: [],
    }
  }
}
