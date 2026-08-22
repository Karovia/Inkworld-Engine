import { beforeEach, describe, expect, it } from 'vitest'
import { checkHardRules } from '../src/rules.js'
import { makeLore, resetIds } from './fixtures.js'

beforeEach(resetIds)

describe('checkHardRules', () => {
  it('命中禁则词时报违规，并指出是哪条铁律、哪个词、在哪个位置', () => {
    const rule = makeLore({ hard: true, forbid: ['枪'], content: '本世界没有火器' })

    const violations = checkHardRules('他掏出一把枪指着你。', [rule])

    expect(violations).toEqual([
      { loreId: rule.id, rule: '本世界没有火器', matchedTerm: '枪', atIndex: 5 },
    ])
  })

  it('未命中时返回空数组', () => {
    const rule = makeLore({ hard: true, forbid: ['枪', '子弹'] })

    expect(checkHardRules('他抽出长剑。', [rule])).toEqual([])
  })

  it('背景设定（hard=false）不参与检查', () => {
    const soft = makeLore({ hard: false, forbid: ['枪'] })

    expect(checkHardRules('他掏出一把枪。', [soft])).toEqual([])
  })

  it('被停用的铁律不参与检查', () => {
    const disabled = makeLore({ hard: true, forbid: ['枪'], enabled: false })

    expect(checkHardRules('他掏出一把枪。', [disabled])).toEqual([])
  })

  it('同一条铁律命中多个禁则词时逐个报出', () => {
    const rule = makeLore({ hard: true, forbid: ['枪', '子弹'] })

    const violations = checkHardRules('他上了子弹，举起枪。', [rule])

    expect(violations.map((violation) => violation.matchedTerm)).toEqual(['枪', '子弹'])
  })

  it('多条铁律各自独立报出', () => {
    const noGuns = makeLore({ hard: true, forbid: ['枪'], content: '没有火器' })
    const noMagic = makeLore({ hard: true, forbid: ['法术'], content: '没有魔法' })

    const violations = checkHardRules('他用法术把枪变没了。', [noGuns, noMagic])

    expect(violations.map((violation) => violation.loreId)).toEqual([noGuns.id, noMagic.id])
  })

  it('forbid 为空的铁律不产生违规（配置疏漏，不是拦截成功）', () => {
    const misconfigured = makeLore({ hard: true, forbid: [] })

    expect(checkHardRules('他掏出一把枪。', [misconfigured])).toEqual([])
  })

  it('禁则词为空字符串时跳过（indexOf 对空串恒为 0，删守卫会条条误报）', () => {
    const rule = makeLore({ hard: true, forbid: [''] })

    expect(checkHardRules('他抽出长剑。', [rule])).toEqual([])
  })

  it('空回复不报违规', () => {
    const rule = makeLore({ hard: true, forbid: ['枪'] })

    expect(checkHardRules('', [rule])).toEqual([])
  })
})
