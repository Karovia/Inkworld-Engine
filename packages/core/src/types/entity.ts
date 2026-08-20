export const ENTITY_KINDS = ['person', 'place', 'item', 'org', 'concept'] as const
export type EntityKind = (typeof ENTITY_KINDS)[number]

export interface Entity {
  id: number
  name: string
  kind: EntityKind
  /** 承担关键词命中：「她」「红发女人」「艾莉亚」指同一人 */
  aliases: string[]
  description: string | null
  /** 钉住：永不参与压缩 */
  pinned: boolean
}
