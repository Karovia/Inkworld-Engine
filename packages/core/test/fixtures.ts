import type {
  Entity,
  Fact,
  LoreEntry,
  Relation,
  SessionState,
  Summary,
  Turn,
} from '../src/types/index.js'

let nextId = 1
/** 每个测试开头调用，保证 id 可预测 */
export function resetIds(): void {
  nextId = 1
}
function takeId(): number {
  return nextId++
}

export function makeEntity(overrides: Partial<Entity> = {}): Entity {
  return {
    id: takeId(),
    name: '艾莉亚',
    kind: 'person',
    aliases: [],
    description: null,
    pinned: false,
    ...overrides,
  }
}

export function makeFact(overrides: Partial<Fact> = {}): Fact {
  return {
    id: takeId(),
    entityId: 1,
    content: '左臂骨裂',
    believedBy: null,
    keys: [],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 0,
    validUntil: null,
    supersededBy: null,
    sourceTurn: null,
    sourceQuote: null,
    confidence: 'high',
    ...overrides,
  }
}

export function makeRelation(overrides: Partial<Relation> = {}): Relation {
  return {
    id: takeId(),
    fromEntityId: 1,
    toEntityId: 2,
    kind: 'trusts',
    content: '把你当唯一可信的人',
    believedBy: null,
    keys: [],
    always: false,
    position: 'atDepth',
    depth: 2,
    order: 100,
    enabled: true,
    validFrom: 0,
    validUntil: null,
    supersededBy: null,
    sourceTurn: null,
    sourceQuote: null,
    confidence: 'high',
    ...overrides,
  }
}

export function makeLore(overrides: Partial<LoreEntry> = {}): LoreEntry {
  return {
    id: takeId(),
    content: '本世界没有火器',
    hard: false,
    forbid: [],
    keys: [],
    always: true,
    position: 'systemTop',
    depth: null,
    order: 10,
    enabled: true,
    ...overrides,
  }
}

export function makeTurn(overrides: Partial<Turn> = {}): Turn {
  return {
    id: takeId(),
    seq: 1,
    role: 'player',
    speaker: null,
    content: '我推开那扇门',
    tokenCount: 8,
    ...overrides,
  }
}

export function makeSummary(overrides: Partial<Summary> = {}): Summary {
  return {
    id: takeId(),
    level: 1,
    coversFromSeq: 1,
    coversToSeq: 10,
    content: '他们进入了地窖，发现了那封信。',
    tokenCount: 20,
    sourceSummaryIds: [],
    ...overrides,
  }
}

export function makeState(overrides: Partial<SessionState> = {}): SessionState {
  return {
    currentSeq: 100,
    entities: [],
    facts: [],
    relations: [],
    lore: [],
    turns: [],
    summaries: [],
    ...overrides,
  }
}
