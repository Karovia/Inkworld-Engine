import type { Extraction, HistoryMode, Message, Summary, Turn } from '@inkworld/core'

export interface ModelRequest {
  messages: Message[]
  signal?: AbortSignal
}

export interface ModelResponse {
  content: string
  promptTokens: number
  /** 模型服务报告的缓存命中量。缺失表示未知，0 代表服务明确报告未命中。 */
  cachedPromptTokens?: number
  completionTokens: number
  model: string
  /** 本次调用的实际费用；未返回时不臆测价格 */
  costUsd?: number
}

export interface ExtractionRequest {
  signal?: AbortSignal
  /** 要压缩的原文。分层合并时为空，改用 sourceSummaries */
  turns: Turn[]
  /** 合并时附带真正的来源摘要，供无状态 provider 使用 */
  sourceSummaries?: Summary[]
  /** 已有实体名，供抽取器复用而不重复创建 */
  knownEntityNames: string[]
  coversFromSeq: number
  coversToSeq: number
  /** 请求产出的摘要层级：1 = 段摘要，2+ = 更高层合并。provider 必须照此产出 */
  targetLevel: number
  /** 分层合并时被合并的摘要 id，产出物必须原样记录，否则合并永不生效 */
  sourceSummaryIds: number[]
}

export interface ModelProvider {
  readonly name: string
  readonly historyMode?: HistoryMode
  complete(request: ModelRequest): Promise<ModelResponse>
  /** 压缩与抽取合并成一次调用，见 PRD §5.2 */
  summarizeAndExtract(request: ExtractionRequest): Promise<Extraction>
}
