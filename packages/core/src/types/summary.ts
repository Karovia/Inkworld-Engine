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
