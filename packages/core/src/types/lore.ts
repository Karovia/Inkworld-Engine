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
