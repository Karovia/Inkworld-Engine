import { WorldBook } from 'parsecard'
import { InkWorldError } from '@inkworld/core'
import { insertLore } from '../storage/lore.js'
import type { WriteContext } from '../storage/changes.js'
import type { Logger } from '../log/logger.js'

export interface ImportOptions {
  /** 丢弃字段的警告走这里；不给就静默丢弃（脚本批处理场景） */
  logger?: Pick<Logger, 'warn'>
  turnSeq?: number
}

/** SillyTavern position 数值 → 我们的四个注入位置。4 = atDepth 并保留 depth */
function mapPosition(position: number): { position: 'systemTop' | 'afterCharacter' | 'beforeSummary' | 'atDepth'; useDepth: boolean } {
  if (position === 0) return { position: 'systemTop', useDepth: false }
  if (position === 1) return { position: 'afterCharacter', useDepth: false }
  if (position === 4) return { position: 'atDepth', useDepth: true }
  // 2/3（作者注释区）、5-7（示例消息区）都归到摘要区
  return { position: 'beforeSummary', useDepth: false }
}

/** 已映射的字段名（含独立格式与内嵌格式两套命名） */
const MAPPED_FIELDS = new Set([
  'uid',
  'id',
  'key',
  'keys',
  'keysecondary',
  'secondary_keys',
  'comment',
  'content',
  'constant',
  'selective',
  'selective_logic',
  'selectiveLogic',
  'insertion_order',
  'order',
  'position',
  'disable',
  'enabled',
  'depth',
  'role',
  'extensions',
  'useRegex',
  'vectorized',
])

/** 统计原始条目里出现、但本引擎不消费的字段。不静默吞掉 —— 用户会以为 sticky 生效了 */
function collectDroppedFields(json: unknown): Map<string, number> {
  const dropped = new Map<string, number>()

  let rawEntries: unknown[] = []
  if (json !== null && typeof json === 'object') {
    const record = json as Record<string, unknown>
    const book =
      (record.character_book as Record<string, unknown> | undefined) ?? record
    const entries = book.entries
    if (Array.isArray(entries)) rawEntries = entries
    else if (entries !== null && typeof entries === 'object') {
      rawEntries = Object.values(entries as Record<string, unknown>)
    }
  }

  for (const entry of rawEntries) {
    if (entry === null || typeof entry !== 'object') continue
    for (const field of Object.keys(entry as Record<string, unknown>)) {
      if (!MAPPED_FIELDS.has(field)) {
        dropped.set(field, (dropped.get(field) ?? 0) + 1)
      }
    }
  }
  return dropped
}

/**
 * 导入 SillyTavern 世界书。接受独立世界书 JSON 或含 character_book 的角色卡 JSON。
 * 未映射的字段一律丢弃并记数量 —— 不静默吞掉。
 */
export function importSillyTavernLorebook(
  context: WriteContext,
  json: unknown,
  options: ImportOptions = {},
): number {
  // parsecard 对垃圾输入返回空书而非报错，这里先做显式结构检查
  const looksLikeWorldBook =
    json !== null &&
    typeof json === 'object' &&
    ((json as Record<string, unknown>).entries !== undefined ||
      (json as Record<string, unknown>).character_book !== undefined)
  if (!looksLikeWorldBook) {
    throw new InkWorldError(
      `这个 JSON 不是可识别的 SillyTavern 世界书。期望的结构是 ` +
        `{ entries: { ... } }（独立世界书）或 { character_book: { entries: [...] } }（角色卡内嵌世界书），` +
        `你给的${json === null || typeof json !== 'object' ? `是 ${typeof json}` : '对象里两者都没有'}。`,
      'LOREBOOK_UNREADABLE',
    )
  }

  const book = WorldBook.fromJSON(json)

  const dropped = collectDroppedFields(json)
  if (dropped.size > 0 && options.logger !== undefined) {
    const summary = [...dropped.entries()]
      .map(([field, count]) => `${field}×${count}`)
      .join('、')
    options.logger.warn(
      options.turnSeq ?? context.turnSeq,
      `导入世界书：${dropped.size} 种字段本引擎不消费，已丢弃（${summary}）`,
      { dropped: Object.fromEntries(dropped) },
    )
  }

  for (const entry of book.entries) {
    const mapped = mapPosition(entry.position)
    insertLore(context, {
      content: entry.content,
      hard: false,
      forbid: [],
      keys: entry.keys,
      always: entry.constant,
      position: mapped.position,
      depth: mapped.useDepth ? entry.depth : null,
      order: entry.insertionOrder,
      enabled: entry.enabled,
    })
  }

  return book.entries.length
}
