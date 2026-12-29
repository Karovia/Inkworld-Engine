import { getEncoding } from 'js-tiktoken'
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

  /**
   * 上面四条全是关系型断言，把编码换成 o200k_base 也照样通过。
   * 而编码身份决定所有 token 数，进而决定预算与压缩时机，必须钉住确切值。
   */
  it('钉住编码身份：cl100k_base 下的确切 token 数', () => {
    expect(countTokens('门开了。')).toBe(4)
    expect(countTokens('艾莉亚推开那扇沉重的木门')).toBe(19)
  })
})


describe('与 js-tiktoken cl100k_base 逐例对照', () => {
  it('中英混排、空白、特殊标记、表情、无效代理对和重叠合并', () => {
    const reference = getEncoding('cl100k_base')
    const cases = [
      '   ', '\r\n  a\n\t😃', '她看向花园。雨还在下……', 'Café a\u0301 Z͑', '💭🏳️‍🌈',
      "We'll meet in 2026. I’M back!", 'あアaア雨  \t 3.14', '‎مرحبا', 'a'.repeat(257),
      '  雨\r\n   雨  ', 'a\ud800中\udc00', 'a<|endoftext|>b', '111111aaaaaa@@@',
      '123'.repeat(400), 'aaaaaaaaaabaaaaaaa', '走'.repeat(120), 'a\u0000b',
    ]
    let seed = 1
    const alphabet = [..."雨天先生您好𠮷🚪♥abcABC123!! +—'.\t\n\r\"    "]
    for (let i = 0; i < 500; i++) {
      let text = ''
      for (let j = 0; j < i % 70; j++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
        text += alphabet[seed % alphabet.length]
      }
      cases.push(text)
    }
    for (const text of cases) {
      expect(countTokens(text), text).toBe(reference.encode(text, [], []).length)
    }
  })

  it('大段连续英文不受函数参数长度限制，仍使用精确的八字符合并', () => {
    expect(countTokens('a'.repeat(160_000))).toBe(20_000)
  })
})
