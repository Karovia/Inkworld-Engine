/**
 * 黄金用例：固定输入下，引擎必须召回的记忆。
 *
 * 注意与计划接口的差异：mustRecall 用 content 而非 id 匹配 ——
 * 合成会话的 id 取决于插入顺序，按内容匹配让用例与具体存档解耦。
 */
export interface GoldenCase {
  name: string
  atSeq: number
  input: string
  mustRecall: { source: 'fact' | 'relation' | 'lore' | 'entity'; content: string; matchedKey?: string }[]
}

export const GOLDEN_CASES: GoldenCase[] = [
  {
    name: '铁律常驻：任何时刻提到武器都要带上「本世界没有火器」',
    atSeq: 1,
    input: '我掏出一把枪',
    mustRecall: [{ source: 'lore', content: '本世界没有火器' }],
  },
  {
    name: '世界观常驻：开局就能召回雨季港城',
    atSeq: 2,
    input: '这里是哪里',
    mustRecall: [{ source: 'lore', content: '故事发生在雨季的港城，连下了四十天雨' }],
  },
  {
    name: '钉住的实体：提到别名要注入其设定',
    atSeq: 3,
    input: '第0号旅人是谁',
    mustRecall: [
      { source: 'entity', content: '红发，左手有旧伤，总在码头出现' },
    ],
  },
  {
    name: '抽取的事实：晚些时候用触发词召回状态3',
    atSeq: 400,
    input: '还记得状态3的观察吗',
    mustRecall: [{ source: 'fact', content: '状态3：' }],
  },
  {
    name: '实体别名触发：提到别名召回相关事实',
    atSeq: 450,
    input: '第1号旅人在吗',
    mustRecall: [
      { source: 'entity', content: '红发，左手有旧伤，总在码头出现' },
      { source: 'fact', content: '状态1：', matchedKey: '第1号' },
    ],
  },
]
