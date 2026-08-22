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
