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

function byOrder(left: PlannedItem, right: PlannedItem): number {
  return left.order - right.order
}

function splitMessages(selected: PlannedItem[]) {
  const blocks: Record<InjectPosition, PlannedItem[]> = {
    systemTop: [], afterCharacter: [], beforeSummary: [], atDepth: [],
  }
  for (const item of selected) blocks[item.position].push(item)
  const messages: Message[] = []
  for (const position of SYSTEM_ORDER) {
    const block = blocks[position]
    if (block.length === 0) continue
    block.sort(byOrder)
    messages.push({ role: 'system', content: block.map(renderContent).join('\n') })
  }
  return { messages, atDepth: blocks.atDepth }
}

export function renderMessages(selected: PlannedItem[], input: string): Message[] {
  const { messages, atDepth } = splitMessages(selected)
  messages.push({ role: 'user', content: input })

  if (!atDepth.length) return messages
  // 深度从大到小，插入位置只会向右移动。已确定的前缀直接写入结果，
  // 尾部倒序存放，每条消息只入栈、出栈一次，避免逐次 splice 搬移长对话。
  atDepth.sort((left, right) => (right.depth ?? 0) - (left.depth ?? 0))
  const tail = messages.reverse()
  const result: Message[] = []
  for (const item of atDepth) {
    const depth = Math.max(1, Math.ceil(item.depth ?? 1))
    while (tail.length > depth) result.push(tail.pop()!)
    tail.push({ role: 'system', content: renderContent(item) })
  }
  while (tail.length) result.push(tail.pop()!)
  return result
}

function prefixBlocks(selected: PlannedItem[]) {
  const fixed: PlannedItem[] = []
  const variable: PlannedItem[] = []
  for (const item of selected) {
    if (item.position === 'atDepth' || item.reason === 'hardRule' || item.reason === 'always') {
      fixed.push(item)
    } else {
      variable.push(item)
    }
  }
  const blocks = splitMessages(fixed)
  if (variable.length) blocks.messages.push(...splitMessages(variable).messages)
  return blocks
}

/** 聊天接口使用真实的 user/assistant 历史，原文绝不提升成 system 指令。 */
export function renderChatMessages(
  selected: PlannedItem[],
  input: string,
  turns: readonly Turn[],
  stablePrefix = false,
): Message[] {
  // 仅在显式允许时把易变内容排在常驻块之后。原文角色、atDepth 槽和块内顺序不变。
  // 前缀按本轮入选项重新构造，删除、改写或切换视角后不会发送旧设定。
  const { messages, atDepth } = stablePrefix ? prefixBlocks(selected) : splitMessages(selected)
  const byId = new Map(turns.map(turn => [turn.id, turn]))
  const history = atDepth.filter(item => item.source === 'turn')
    .sort((a, b) => byId.get(a.id)!.seq - byId.get(b.id)!.seq)
  const injections = atDepth.filter(item => item.source !== 'turn').sort(byOrder)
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
