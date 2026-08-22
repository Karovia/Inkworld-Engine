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
