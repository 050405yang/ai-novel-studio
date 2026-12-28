import type { DatabaseSync } from 'node:sqlite'

// 战役一（D167）：世界书条目（计划/事实分离）+ 事实@章
export const WORLD_ENTRY_TYPES = ['character', 'rule', 'faction', 'location', 'item', 'event', 'setting', 'other'] as const
export const WORLD_ENTRY_STATUSES = ['active', 'planned', 'archived'] as const

export interface WorldEntry {
  id: number
  novelId: number
  name: string
  type: string
  aliases: string[]
  description: string
  status: string
  firstChapter: number | null
  tags: string[]
  factsCount: number
  updatedAt: string
}

export interface WorldFact {
  id: number
  novelId: number
  entryId: number | null
  chapterId: number | null
  fact: string
  evidenceQuote: string
  createdAt: string
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}
function notFound(message: string): Error {
  return Object.assign(new Error(message), { status: 404 })
}
function parseList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean)
  if (typeof v === 'string' && v.trim()) {
    try {
      const parsed = JSON.parse(v) as unknown
      if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean)
    } catch {
      return v.split(/[,，、]/).map((s) => s.trim()).filter(Boolean)
    }
  }
  return []
}

interface EntryRow {
  id: number
  novel_id: number
  name: string
  type: string
  aliases_json: string
  description: string
  status: string
  first_chapter: number | null
  tags_json: string
  updated_at: string
  facts_count?: number
}

function toEntry(r: EntryRow): WorldEntry {
  return {
    id: r.id,
    novelId: r.novel_id,
    name: r.name,
    type: r.type,
    aliases: parseList(r.aliases_json),
    description: r.description,
    status: r.status,
    firstChapter: r.first_chapter ?? null,
    tags: parseList(r.tags_json),
    factsCount: Number(r.facts_count ?? 0),
    updatedAt: r.updated_at
  }
}

export function listWorldEntries(db: DatabaseSync, novelId: number): WorldEntry[] {
  const rows = db
    .prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM world_fact f WHERE f.entry_id = e.id) AS facts_count
       FROM world_entry e WHERE e.novel_id = ? ORDER BY e.id`
    )
    .all(novelId) as unknown as EntryRow[]
  return rows.map(toEntry)
}

function requireNovel(db: DatabaseSync, novelId: number): void {
  const row = db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId) as { id: number } | undefined
  if (!row) throw notFound('novel not found')
}

export function createWorldEntry(
  db: DatabaseSync,
  novelId: number,
  input: {
    name: string
    type?: string
    aliases?: unknown
    description?: string
    status?: string
    firstChapter?: number | null
    tags?: unknown
  }
): WorldEntry {
  requireNovel(db, novelId)
  const name = String(input.name ?? '').trim()
  if (!name) throw badRequest('条目名称不能为空')
  const type = (WORLD_ENTRY_TYPES as readonly string[]).includes(String(input.type)) ? String(input.type) : 'setting'
  const status = (WORLD_ENTRY_STATUSES as readonly string[]).includes(String(input.status)) ? String(input.status) : 'active'
  const rid = db
    .prepare(
      `INSERT INTO world_entry (novel_id, name, type, aliases_json, description, status, first_chapter, tags_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(
      novelId, name, type, JSON.stringify(parseList(input.aliases)), String(input.description ?? '').slice(0, 20_000),
      status, input.firstChapter ?? null, JSON.stringify(parseList(input.tags))
    )
  const row = db.prepare('SELECT * FROM world_entry WHERE id = ?').get(Number(rid.lastInsertRowid)) as unknown as EntryRow
  return toEntry(row)
}

export function updateWorldEntry(
  db: DatabaseSync,
  novelId: number,
  entryId: number,
  patch: {
    name?: string
    type?: string
    aliases?: unknown
    description?: string
    status?: string
    firstChapter?: number | null
    tags?: unknown
  }
): WorldEntry {
  const row = db.prepare('SELECT * FROM world_entry WHERE id = ? AND novel_id = ?').get(entryId, novelId) as unknown as EntryRow | undefined
  if (!row) throw notFound('世界书条目不存在')
  const name = patch.name !== undefined ? String(patch.name).trim() : row.name
  if (!name) throw badRequest('条目名称不能为空')
  const type = patch.type !== undefined
    ? ((WORLD_ENTRY_TYPES as readonly string[]).includes(String(patch.type)) ? String(patch.type) : row.type)
    : row.type
  const status = patch.status !== undefined
    ? ((WORLD_ENTRY_STATUSES as readonly string[]).includes(String(patch.status)) ? String(patch.status) : row.status)
    : row.status
  db.prepare(
    `UPDATE world_entry SET name = ?, type = ?, aliases_json = ?, description = ?, status = ?, first_chapter = ?, tags_json = ?, updated_at = datetime('now')
     WHERE id = ? AND novel_id = ?`
  ).run(
    name, type,
    JSON.stringify(patch.aliases !== undefined ? parseList(patch.aliases) : parseList(row.aliases_json)),
    patch.description !== undefined ? String(patch.description).slice(0, 20_000) : row.description,
    status,
    patch.firstChapter !== undefined ? patch.firstChapter : row.first_chapter,
    JSON.stringify(patch.tags !== undefined ? parseList(patch.tags) : parseList(row.tags_json)),
    entryId, novelId
  )
  const updated = db.prepare('SELECT * FROM world_entry WHERE id = ?').get(entryId) as unknown as EntryRow
  return toEntry(updated)
}

export function deleteWorldEntry(db: DatabaseSync, novelId: number, entryId: number): { ok: boolean; deleted: boolean } {
  const row = db.prepare('SELECT id FROM world_entry WHERE id = ? AND novel_id = ?').get(entryId, novelId) as { id: number } | undefined
  if (!row) throw notFound('世界书条目不存在')
  const facts = db.prepare('SELECT COUNT(*) AS c FROM world_fact WHERE entry_id = ?').get(entryId) as { c: number }
  if (Number(facts.c) > 0) {
    throw Object.assign(new Error('该条目已有事实记录，不能删除（可归档状态）'), { status: 409 })
  }
  db.prepare('DELETE FROM world_entry WHERE id = ? AND novel_id = ?').run(entryId, novelId)
  return { ok: true, deleted: true }
}

export function listWorldFacts(db: DatabaseSync, novelId: number, entryId?: number): WorldFact[] {
  const rows = (entryId !== undefined
    ? db.prepare('SELECT * FROM world_fact WHERE novel_id = ? AND entry_id = ? ORDER BY id').all(novelId, entryId)
    : db.prepare('SELECT * FROM world_fact WHERE novel_id = ? ORDER BY id').all(novelId)) as Array<{
    id: number; novel_id: number; entry_id: number | null; chapter_id: number | null; fact: string; evidence_quote: string; created_at: string
  }>
  return rows.map((r) => ({
    id: r.id, novelId: r.novel_id, entryId: r.entry_id ?? null, chapterId: r.chapter_id ?? null,
    fact: r.fact, evidenceQuote: r.evidence_quote, createdAt: r.created_at
  }))
}

export function appendWorldFact(
  db: DatabaseSync,
  novelId: number,
  input: { entryId?: number | null; chapterId?: number | null; fact: string; evidenceQuote?: string }
): WorldFact {
  requireNovel(db, novelId)
  const fact = String(input.fact ?? '').trim()
  if (!fact) throw badRequest('事实内容不能为空')
  if (input.entryId != null) {
    const entry = db.prepare('SELECT id FROM world_entry WHERE id = ? AND novel_id = ?').get(input.entryId, novelId)
    if (!entry) throw notFound('世界书条目不存在')
  }
  const rid = db
    .prepare('INSERT INTO world_fact (novel_id, entry_id, chapter_id, fact, evidence_quote) VALUES (?, ?, ?, ?, ?)')
    .run(novelId, input.entryId ?? null, input.chapterId ?? null, fact.slice(0, 5000), String(input.evidenceQuote ?? '').slice(0, 1000))
  const id = Number(rid.lastInsertRowid)
  return listWorldFacts(db, novelId).find((f) => f.id === id)!
}
