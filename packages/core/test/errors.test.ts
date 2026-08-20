import { describe, expect, it } from 'vitest'
import { ENTITY_KINDS } from '../src/types/entity.js'
import { InkWorldError, enumError } from '../src/errors.js'

describe('enumError', () => {
  it('把全部合法取值列进报错信息', () => {
    const error = enumError('kind', ENTITY_KINDS, 'character', '想描述人物请用 person。')

    expect(error).toBeInstanceOf(InkWorldError)
    expect(error.code).toBe('INVALID_ENUM')
    for (const kind of ENTITY_KINDS) {
      expect(error.message).toContain(kind)
    }
  })

  it('回显收到的非法值，并附上纠正指引', () => {
    const error = enumError('kind', ENTITY_KINDS, 'character', '想描述人物请用 person。')

    expect(error.message).toContain('"character"')
    expect(error.message).toContain('想描述人物请用 person。')
  })

  it('非字符串的非法值也能安全回显，不抛异常', () => {
    const error = enumError('kind', ENTITY_KINDS, undefined, '请传一个字符串。')

    expect(error.message).toContain('undefined')
  })

  it('整句报错逐字等于规范格式', () => {
    const error = enumError('kind', ENTITY_KINDS, 'character', '想描述人物请用 person。')

    expect(error.message).toBe(
      '`kind` 只接受 person / place / item / org / concept，你传的是 "character"。想描述人物请用 person。',
    )
  })

  it('换字段名与枚举同样逐字吻合：字段名在开头且被反引号包住', () => {
    const error = enumError(
      'position',
      ['systemTop', 'atDepth'],
      'top',
      '想贴到指定深度请用 atDepth。',
    )

    expect(error.message).toBe(
      '`position` 只接受 systemTop / atDepth，你传的是 "top"。想贴到指定深度请用 atDepth。',
    )
  })
})
