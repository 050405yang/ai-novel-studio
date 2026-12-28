import type { DatabaseSync } from 'node:sqlite'
import type { ExtractedCandidate } from './extract'

// D182–D183（战役十一阶段三批 B + C）：world_fact / character_update / character_relation / memory_entry 的 LLM 候选结构校验（只读本书名册）
// 许可与来源（只读思路、自写实现，未复制任何代码/提示词原文/规则表/阈值表）：
// - txt2world（Apache-2.0）`src/main/resources/static/prompt/chunk_wiki_draft_user_prompt.txt:18`（当前块增量、不重复前文已有信息）、`:39`（普通名词/无名路人/一次性道具不输出）；
// - AI-Summary（无 LICENSE，仅设计参考）`summarize.py:154,158-162,169`（delta-only、不确定写 unknown、不猜）；
// - storysphere（MIT）`backend/storysphere/services/extraction_service.py:32-53`（实体字段宽松强转）、`:198`（只抽给定实体清单内关系）、`:378-386`（未知实体跳过）→ 沿用 A 的提取字段规范并收紧为书内唯一名册匹配；
// - txt2world（Apache-2.0）`src/main/resources/static/prompt/compact_memory_user_prompt.txt:5,20-21`（只写输入内已有事实、未结束事件不写结论）→ 仅作 memory_entry 的长期记忆口径参考，不改模板。
// 名称→id 只按书内 exact name 唯一匹配（不匹配别名、同名歧义、跨书或虚构对象）；模型提供的 id 与无关字段一律忽略；证据引文由运行器统一做正文逐字校验。

export type EntityKind = 'world_fact' | 'character_update' | 'character_relation' | 'memory_entry'

const QUOTE_MAX_CHARS = 300
const TEXT_MAX_CHARS = 300
const RELATION_MAX_CHARS = 8
const MEMORY_OWNER = 'book'
const MEMORY_KIND = 'plot'
const MAX_ENTITY_CANDIDATES = 3
const CHARACTER_UPDATE_FIELDS = new Set(['background', 'goal', 'weakness', 'personality'])

function asTrimmedString(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim() : ''
}

function trimSlice(raw: unknown, max: number): string {
  const s = asTrimmedString(raw)
  // 截断时保留完整的 UTF-16 代理对。
  const clipped = s.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(clipped) ? clipped.slice(0, -1) : clipped
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

type Roster = Map<string, number | null>

function readRoster(db: DatabaseSync, table: 'world_entry' | 'character', novelId: number): Roster {
  const rows = db.prepare(`SELECT id, name FROM ${table} WHERE novel_id = ?`).all(novelId) as Array<{ id: number; name: string }>
  const ids: Roster = new Map()
  for (const row of rows) ids.set(row.name, ids.has(row.name) ? null : row.id)
  return ids
}

// “林默然”不能单独证明“林默”也出现过。另有独立提及则仍可通过。
function namedId(ids: Roster, name: string, quote: string): number | null {
  const id = ids.get(name)
  if (id == null || !name || !quote.includes(name)) return null
  const longer = [...ids.keys()].filter(n => n.length > name.length && n.includes(name) && quote.includes(n))
  for (let at = quote.indexOf(name); at >= 0; at = quote.indexOf(name, at + 1)) {
    const covered = longer.some(n => {
      const start = quote.lastIndexOf(n, at)
      return start >= 0 && start + n.length >= at + name.length
    })
    if (!covered) return id
  }
  return null
}

function normalizeWorldFact(ids: Roster, payload: Record<string, unknown>, quote: string): Record<string, unknown> | null {
  const entryName = asTrimmedString(payload.entryName)
  const entryId = namedId(ids, entryName, quote)
  if (entryId === null) return null
  const fact = trimSlice(payload.fact, TEXT_MAX_CHARS)
  if (!fact) return null
  return { entryId, entryName, fact }
}

function normalizeCharacterUpdate(ids: Roster, payload: Record<string, unknown>, quote: string): Record<string, unknown> | null {
  const characterName = asTrimmedString(payload.characterName)
  const characterId = namedId(ids, characterName, quote)
  if (characterId === null) return null
  const rawField = payload.field
  const field = rawField === undefined || rawField === null ? 'background' : asTrimmedString(rawField)
  if (!CHARACTER_UPDATE_FIELDS.has(field)) return null
  const note = trimSlice(payload.note, TEXT_MAX_CHARS)
  if (!note) return null
  return { characterId, characterName, field, note }
}

function normalizeCharacterRelation(ids: Roster, payload: Record<string, unknown>, quote: string): Record<string, unknown> | null {
  const fromName = asTrimmedString(payload.fromName)
  const toName = asTrimmedString(payload.toName)
  const relation = asTrimmedString(payload.relation)
  if (!fromName || !toName || fromName === toName || !relation || [...relation].length > RELATION_MAX_CHARS) return null
  for (const sentence of quote.split(/[。！？!?；;.…\r\n]+/u)) {
    const fromId = namedId(ids, fromName, sentence)
    const toId = namedId(ids, toName, sentence)
    if (fromId == null || toId == null || fromId === toId) continue
    const note = trimSlice(payload.note, TEXT_MAX_CHARS) || quote
    return { fromId, toId, fromName, toName, relation, note }
  }
  return null
}

function normalizeMemoryEnum(raw: unknown, expected: string): string | null {
  if (raw === undefined || raw === null) return expected
  return asTrimmedString(raw) === expected ? expected : null
}

function normalizeMemoryEntry(_ids: Roster, payload: Record<string, unknown>): Record<string, unknown> | null {
  const owner = normalizeMemoryEnum(payload.owner, MEMORY_OWNER)
  if (!owner) return null
  const kind = normalizeMemoryEnum(payload.kind, MEMORY_KIND)
  if (!kind) return null
  const text = trimSlice(payload.text, TEXT_MAX_CHARS)
  if (!text) return null
  return { owner, kind, text }
}

type KindSpec = {
  op: 'add' | 'update'
  normalize: (ids: Roster, payload: Record<string, unknown>, quote: string) => Record<string, unknown> | null
}

const KIND_SPECS: Record<EntityKind, KindSpec> = {
  world_fact: { op: 'add', normalize: normalizeWorldFact },
  character_update: { op: 'update', normalize: normalizeCharacterUpdate },
  character_relation: { op: 'add', normalize: normalizeCharacterRelation },
  memory_entry: { op: 'add', normalize: normalizeMemoryEntry }
}

/** 宽松强转 + 逐条过滤；按顺序至多 3 条；[] 为合法空结果；非数组或非空全非法返回 null */
export function parseEntityCandidates(db: DatabaseSync, novelId: number, kind: EntityKind, raw: unknown): ExtractedCandidate[] | null {
  if (!Array.isArray(raw)) return null
  const spec = KIND_SPECS[kind]
  if (!spec) return null
  if (!raw.length) return []
  const ids = kind === 'memory_entry' ? new Map<string, number | null>() : readRoster(db, kind === 'world_fact' ? 'world_entry' : 'character', novelId)
  const out: ExtractedCandidate[] = []
  for (const item of raw) {
    if (out.length >= MAX_ENTITY_CANDIDATES) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    if (r.kind !== kind) continue
    const quote = asTrimmedString(r.evidenceQuote)
    if (!quote) continue
    const clippedQuote = trimSlice(quote, QUOTE_MAX_CHARS)
    const payload = spec.normalize(ids, asRecord(r.payload), clippedQuote)
    if (!payload) continue
    const rawConf = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? r.confidence : 0.5
    out.push({
      kind,
      op: spec.op,
      payload,
      evidenceQuote: clippedQuote,
      confidence: Math.min(1, Math.max(0, rawConf))
    })
  }
  if (out.length === 0 && raw.length > 0) return null
  return out
}
