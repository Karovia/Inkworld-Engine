import { readFileSync } from 'node:fs'
import { InkWorldError } from '@inkworld/core'
import { insertLore } from '../storage/lore.js'
import type { WriteContext } from '../storage/changes.js'

export interface ParsedLore {
  content: string
  hard: boolean
  forbid: string[]
  keys: string[]
}

const HARD_SECTION = '铁律'
const COMMENT = /<!--\s*(forbid|keys)\s*:\s*([^>]*?)\s*-->/g

function splitList(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
}

export function parseLoreMarkdown(markdown: string): ParsedLore[] {
  const entries: ParsedLore[] = []
  let hard = false

  for (const line of markdown.split('\n')) {
    const trimmed = line.trim()

    const heading = /^##\s+(.+)$/.exec(trimmed)
    if (heading !== null) {
      hard = heading[1]?.trim() === HARD_SECTION
      continue
    }

    const item = /^-\s+(.+)$/.exec(trimmed)
    if (item === null) continue

    const raw = item[1] ?? ''
    const forbid: string[] = []
    const keys: string[] = []

    COMMENT.lastIndex = 0
    for (const match of raw.matchAll(COMMENT)) {
      const values = splitList(match[2] ?? '')
      if (match[1] === 'forbid') forbid.push(...values)
      else keys.push(...values)
    }

    const content = raw.replace(COMMENT, '').trim()
    if (content === '') continue

    if (hard && forbid.length === 0) {
      throw new InkWorldError(
        `铁律「${content}」没有写 forbid，无法硬拦。铁律靠字面禁则检查生效，` +
          `没有 forbid 的铁律拦不住任何东西，会让人误以为世界观受保护了。\n` +
          `改法：- ${content} <!-- forbid: 关键词1, 关键词2 -->\n` +
          `若这条本意是背景氛围而非硬约束，请把它移到「## 背景设定」段下。`,
        'HARD_RULE_WITHOUT_FORBID',
      )
    }

    entries.push({ content, hard, forbid, keys })
  }

  return entries
}

export function loadLoreFile(context: WriteContext, path: string): number {
  const entries = parseLoreMarkdown(readFileSync(path, 'utf8'))

  for (const entry of entries) {
    insertLore(context, {
      content: entry.content,
      hard: entry.hard,
      forbid: entry.forbid,
      keys: entry.keys,
      always: entry.hard || entry.keys.length === 0,
      position: 'systemTop',
      depth: null,
      order: entry.hard ? 1 : 10,
      enabled: true,
    })
  }

  return entries.length
}
