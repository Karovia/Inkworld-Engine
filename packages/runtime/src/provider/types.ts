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
  /** 要压缩的原文。分层合并时为空，靠 sourceSummaryIds 合并 */
  turns: Turn[]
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
  complete(request: ModelRequest): Promise<ModelResponse>
  /** 压缩与抽取合并成一次调用，见 PRD §5.2 */
  summarizeAndExtract(request: ExtractionRequest): Promise<Extraction>
}
