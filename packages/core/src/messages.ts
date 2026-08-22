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
