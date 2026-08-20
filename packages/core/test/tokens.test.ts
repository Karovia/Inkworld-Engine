import { describe, expect, it } from 'vitest'
import { countTokens } from '../src/tokens.js'

describe('countTokens', () => {
  it('空字符串是 0', () => {
    expect(countTokens('')).toBe(0)
  })

  it('相同输入必得相同输出（纯函数）', () => {
    const text = '她活动了一下手臂，痛得皱起眉。'
    expect(countTokens(text)).toBe(countTokens(text))
  })

  it('更长的文本 token 更多', () => {
    expect(countTokens('门开了。门开了。门开了。')).toBeGreaterThan(countTokens('门开了。'))
  })

  it('中文不按字符数计（验证真的走了 BPE 而非 length）', () => {
    const text = '艾莉亚推开那扇沉重的木门'
    expect(countTokens(text)).not.toBe(text.length)
  })
})
