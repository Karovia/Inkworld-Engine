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
})
