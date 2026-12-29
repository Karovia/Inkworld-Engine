import type { InjectPosition, Message, PlannedItem, Turn } from './types/index.js'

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

/** 聊天接口使用真实的 user/assistant 历史，原文绝不提升成 system 指令。 */
export function renderChatMessages(
  selected: PlannedItem[],
  input: string,
  turns: readonly Turn[],
): Message[] {
  const messages: Message[] = []
  for (const position of SYSTEM_ORDER) {
    const block = sortByOrder(selected.filter(item => item.position === position))
    if (block.length) messages.push({ role: 'system', content: block.map(renderContent).join('\n') })
  }
  const byId = new Map(turns.map(turn => [turn.id, turn]))
  const history = selected.filter(item => item.source === 'turn')
    .sort((a, b) => byId.get(a.id)!.seq - byId.get(b.id)!.seq)
  const injections = sortByOrder(selected.filter(item => item.position === 'atDepth' && item.source !== 'turn'))
  const slots = new Map<number, PlannedItem[]>()
  for (const item of injections) {
    const slot = Math.max(0, history.length + 1 - Math.max(1, item.depth ?? 1))
    const bucket = slots.get(slot) ?? []
    bucket.push(item)
    slots.set(slot, bucket)
  }
  for (let i = 0; i <= history.length; i++) {
    const block = slots.get(i)
    if (block) messages.push({ role: 'system', content: block.map(renderContent).join('\n') })
    const item = history[i]
    if (item) {
      const role = byId.get(item.id)!.role === 'player' ? 'user' : 'assistant'
      messages.push({ role, content: item.content })
    }
  }
  messages.push({ role: 'user', content: input })
  return messages
}
