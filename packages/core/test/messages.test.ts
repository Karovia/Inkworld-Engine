import { describe, expect, it } from 'vitest'
import { renderMessages } from '../src/messages.js'
import type { PlannedItem } from '../src/types/index.js'

function item(overrides: Partial<PlannedItem> = {}): PlannedItem {
  return {
    source: 'fact',
    id: 1,
    content: '左臂骨裂',
    tokenCount: 10,
    bucket: 'memory',
    reason: 'keyword',
    matchedKeys: [],
    position: 'atDepth',
    depth: 1,
    order: 100,
    believedByName: null,
    ...overrides,
  }
}

describe('renderMessages', () => {
  it('玩家输入是最后一条 user 消息', () => {
    const messages = renderMessages([], '我推开那扇门')

    expect(messages.at(-1)).toEqual({ role: 'user', content: '我推开那扇门' })
  })

  it('systemTop 排在 afterCharacter 之前', () => {
    const messages = renderMessages(
      [
        item({ id: 2, content: '角色设定', position: 'afterCharacter' }),
        item({ id: 1, content: '世界观', position: 'systemTop' }),
      ],
      '走',
    )

    const systemText = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n')
    expect(systemText.indexOf('世界观')).toBeLessThan(systemText.indexOf('角色设定'))
  })

  it('atDepth 且 depth=1 的条目紧贴玩家输入之前', () => {
    const messages = renderMessages([item({ content: '左臂还伤着', depth: 1 })], '我举起剑')

    expect(messages.at(-2)?.content).toContain('左臂还伤着')
    expect(messages.at(-1)?.content).toBe('我举起剑')
  })

  it('atDepth 插入位不偏移：depth=1 在 system 块与玩家输入之间', () => {
    const messages = renderMessages(
      [
        item({ content: '世界观', position: 'systemTop' }),
        item({ content: '左臂还伤着', depth: 1 }),
      ],
      '我举起剑',
    )

    expect(messages.map((message) => message.content)).toEqual(['世界观', '左臂还伤着', '我举起剑'])
  })

  it('believedByName 非空时渲染成归属标注', () => {
    const messages = renderMessages(
      [item({ content: '玩家是铁匠', believedByName: '守卫' })],
      '你好',
    )

    const rendered = messages.map((message) => message.content).join('\n')
    expect(rendered).toContain('守卫认为：玩家是铁匠')
  })

  it('客观条目不加归属前缀', () => {
    const messages = renderMessages([item({ content: '玩家是王子' })], '你好')

    const rendered = messages.map((message) => message.content).join('\n')
    expect(rendered).toContain('玩家是王子')
    expect(rendered).not.toContain('认为：')
  })

  it('没有任何条目时也返回合法消息数组', () => {
    expect(renderMessages([], '嗯')).toEqual([{ role: 'user', content: '嗯' }])
  })
})
