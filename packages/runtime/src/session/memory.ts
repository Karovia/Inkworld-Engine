import type { DatabaseSync } from 'node:sqlite'
import {
  CHANGE_ACTORS,
  CONFIDENCE_LEVELS,
  InkWorldError,
  enumError,
  type ChangeActor,
  type NewEntity,
  type NewFact,
  type NewRelation,
} from '@inkworld/core'
import type { Logger } from '../log/logger.js'
import { listChanges, type WriteContext } from '../storage/changes.js'
import { insertEntity, readEntity, updateEntity } from '../storage/entities.js'
import { insertFact, readFact, updateFact } from '../storage/facts.js'
import { insertLore, readLore, updateLore, type NewLoreEntry } from '../storage/lore.js'
import { insertRelation, readRelation, updateRelation } from '../storage/relations.js'
import { statement, transaction } from '../storage/sqlite.js'
import { importSillyTavernLorebook } from './import-sillytavern.js'
import { loadLoreFile } from './lore-loader.js'
import { graphRelations, queryFacts, type FactFilter, type GraphFilter } from './read-api.js'

export interface WriteOptions {
  actor?: ChangeActor
  reason?: string
}

type WithDefaults<T, K extends keyof T> = Pick<T, K> & Partial<Omit<T, K>>
export type EntityInput = WithDefaults<NewEntity, 'name' | 'kind'>
export type FactInput = WithDefaults<NewFact, 'entityId' | 'content'>
export type RelationInput = WithDefaults<NewRelation, 'fromEntityId' | 'toEntityId' | 'kind' | 'content'>
export type LoreInput = WithDefaults<NewLoreEntry, 'content'>

function invalid(message: string): never {
  throw new InkWorldError(message, 'INVALID_MEMORY')
}

function validateText(field: string, value: string): void {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    invalid(`${field} 必须是非空字符串，不能包含 NUL 字符。`)
  }
}

function validateList(field: string, values: string[]): void {
  if (!Array.isArray(values)) invalid(`${field} 必须是字符串数组。`)
  for (const value of values) validateText(field, value)
}

function validateEntry(entry: NewLoreEntry | NewFact | NewRelation): void {
  validateText('content', entry.content)
  validateList('keys', entry.keys)
  if (!Number.isSafeInteger(entry.order) ||
      (entry.depth !== null && (!Number.isSafeInteger(entry.depth) || entry.depth < 0))) {
    invalid('order 必须是整数，depth 需要非负整数或 null。')
  }
  if (typeof entry.enabled !== 'boolean' || typeof entry.always !== 'boolean') {
    invalid('enabled 和 always 只接受 true 或 false。')
  }
  if ('hard' in entry) {
    validateList('forbid', entry.forbid)
    if (entry.hard && !entry.forbid.length) {
      throw new InkWorldError('铁律必须指定非空的 forbid 禁则词数组。', 'HARD_RULE_WITHOUT_FORBID')
    }
    return
  }
  if (!CONFIDENCE_LEVELS.includes(entry.confidence)) {
    throw enumError('confidence', CONFIDENCE_LEVELS, entry.confidence, '不确定时请用 low。')
  }
  if (!Number.isSafeInteger(entry.validFrom) || entry.validFrom < 0 ||
      (entry.validUntil !== null &&
       (!Number.isSafeInteger(entry.validUntil) || entry.validUntil < entry.validFrom))) {
    invalid('validFrom 须为非负整数，validUntil 不能早于 validFrom。')
  }
}

function memoryDefaults(atSeq: number) {
  return {
    believedBy: null, keys: [], always: false, position: 'atDepth' as const,
    depth: 2, order: 100, enabled: true, validFrom: atSeq, validUntil: null,
    supersededBy: null, sourceTurn: null, sourceQuote: null, confidence: 'high' as const,
  }
}

/** 一次 SDK 操作的业务行与字段级审计始终在同一个事务中。 */
export function memoryApi(db: DatabaseSync, sessionId: number, logger: Logger) {
  const read: WriteContext = { db, sessionId, turnSeq: 0, actor: 'agent', reason: null, eventId: null }
  function write<T>(
    options: WriteOptions | undefined,
    perform: (context: WriteContext) => T,
    reason: string | null = null,
  ): T {
    const actor = options?.actor ?? 'agent'
    if (!CHANGE_ACTORS.includes(actor)) {
      throw enumError('actor', CHANGE_ACTORS, actor, '人工纠错请用 human。')
    }
    return transaction(db, () => {
      const row = statement(db, 'SELECT current_seq FROM sessions WHERE id = ?').get(sessionId)
      if (!row) throw new InkWorldError('找不到存档对应的会话。', 'SESSION_NOT_FOUND')
      return perform({ ...read, actor, reason: options?.reason ?? reason, turnSeq: Number(row.current_seq) })
    })
  }

  const entities = {
    add(input: EntityInput, options?: WriteOptions) {
      validateText('name', input.name)
      validateList('aliases', input.aliases ?? [])
      return write(options, context => insertEntity(context, {
        aliases: [], description: null, pinned: false, ...input,
      }))
    },
    get(id: number) {
      return readEntity(read, id)
    },
    update(id: number, patch: Partial<NewEntity>, options?: WriteOptions) {
      if (patch.name !== undefined) validateText('name', patch.name)
      if (patch.aliases !== undefined) validateList('aliases', patch.aliases)
      write(options, context => updateEntity(context, id, patch))
    },
    pin(id: number, description?: string) {
      entities.update(id, description === undefined ? { pinned: true } : { pinned: true, description },
        { reason: '钉住实体' })
    },
  }

  const facts = {
    add(input: FactInput, options?: WriteOptions) {
      return write(options, context => {
        const entry = { ...memoryDefaults(context.turnSeq), ...input }
        validateEntry(entry)
        return insertFact(context, entry)
      })
    },
    get(id: number) {
      return readFact(read, id)
    },
    update(id: number, patch: Partial<NewFact>, options?: WriteOptions) {
      write(options, context => {
        validateEntry({ ...readFact(context, id), ...patch })
        updateFact(context, id, patch)
      })
    },
    disable(id: number, options?: WriteOptions) {
      write(options, context => updateFact(context, id, { enabled: false }), '停用')
    },
    query(filter: FactFilter = {}) {
      return queryFacts(db, sessionId, filter)
    },
    history(id: number, page: { page?: number; pageSize?: number } = {}) {
      return listChanges(db, sessionId, { pageSize: 1000, ...page, table: 'facts', rowId: id })
    },
  }

  const relations = {
    add(input: RelationInput, options?: WriteOptions) {
      return write(options, context => {
        const entry = { ...memoryDefaults(context.turnSeq), ...input }
        validateText('kind', entry.kind)
        validateEntry(entry)
        return insertRelation(context, entry)
      })
    },
    get(id: number) {
      return readRelation(read, id)
    },
    update(id: number, patch: Partial<NewRelation>, options?: WriteOptions) {
      write(options, context => {
        if (patch.kind !== undefined) validateText('kind', patch.kind)
        validateEntry({ ...readRelation(context, id), ...patch })
        updateRelation(context, id, patch)
      })
    },
    disable(id: number, options?: WriteOptions) {
      write(options, context => updateRelation(context, id, { enabled: false }), '停用')
    },
    graph(filter: GraphFilter = {}) {
      return graphRelations(db, sessionId, filter)
    },
  }

  const lore = {
    add(input: LoreInput, options?: WriteOptions) {
      const entry: NewLoreEntry = {
        hard: false, forbid: [], keys: [], always: !input.keys?.length, position: 'systemTop',
        depth: null, order: input.hard ? 1 : 10, enabled: true, ...input,
      }
      validateEntry(entry)
      return write(options, context => insertLore(context, entry), '载入规则')
    },
    get(id: number) {
      return readLore(read, id)
    },
    update(id: number, patch: Partial<NewLoreEntry>, options?: WriteOptions) {
      write(options, context => {
        validateEntry({ ...readLore(context, id), ...patch })
        updateLore(context, id, patch)
      })
    },
    disable(id: number, options?: WriteOptions) {
      write(options, context => updateLore(context, id, { enabled: false }), '停用')
    },
    load(path: string, options?: WriteOptions) {
      return write(options, context => loadLoreFile(context, path), '载入规则文件')
    },
    importSillyTavern(json: unknown, options?: WriteOptions) {
      return write(options, context => importSillyTavernLorebook(context, json, { logger }), '导入世界书')
    },
  }

  return { entities, facts, relations, lore }
}
