export interface Violation {
  loreId: number
  /** 被违反的铁律原文 */
  rule: string
  /** 命中的禁则词 */
  matchedTerm: string
  /** 在回复中的字符位置 */
  atIndex: number
}
