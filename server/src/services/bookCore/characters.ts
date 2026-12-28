import type { DatabaseSync } from 'node:sqlite'

// 战役一（D167）：结构化角色卡（全部新列）+ 角色关系边
export interface CharacterFull {
  id: number
  novelId: number
  name: string
  status: string
  profile: Record<string, unknown>
  ledger: Record<string, unknown>
  aliases: string[]
  roleType: string
  appearance: string
  personality: string
  goal: string
  weakness: string
  background: string
  arc: unknown[]
  voice: string
  firstChapter: number | null
  importance: string
  tags: string[]
  tier: string
  arcStage: string
  arcStageNote: string
}

// 战役七（D176）：角色分级 / 弧光阶段 / 关系演变阶段（自定枚举）
export const CHARACTER_TIERS = ['main', 'core', 'functional'] as const
export const CHARACTER_TIER_LABELS: Record<string, string> = { main: '主角', core: '核心配角', functional: '功能角色' }
export const ARC_STAGES = ['start', 'changing', 'low', 'transform', 'done'] as const
export const ARC_STAGE_LABELS: Record<string, string> = { start: '起点', changing: '变化中', low: '低谷', transform: '蜕变', done: '完成' }
export const RELATION_STAGE_FIELDS = [
  { key: 'surface', label: '表面关系' }, { key: 'truth', label: '真实关系' }, { key: 'trigger', label: '触发事件' },
  { key: 'gainLoss', label: '得失' }, { key: 'afterChange', label: '变化后' },
  { key: 'evidenceLevel', label: '证据等级' }, { key: 'knowledgeState', label: '知识状态' }
] as const
function normalizeEnum(raw: unknown, allowed: readonly string[], fallback = ''): string {
  const s = String(raw ?? '').trim()
  return allowed.includes(s) ? s : fallback
}

export interface CharacterRelation {
  id: number
  novelId: number
  fromId: number
  toId: number
  fromName?: string
  toName?: string
  relation: string
  note: string
  sinceChapter: number | null
  surface: string
  truth: string
  trigger: string
  gainLoss: string
  afterChange: string
  evidenceLevel: string
  knowledgeState: string
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}
function notFound(message: string): Error {
  return Object.assign(new Error(message), { status: 404 })
}
function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return (v ?? fallback) as T
  } catch {
    return fallback
  }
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
function text(v: unknown, max = 5000): string {
  return String(v ?? '').slice(0, max)
}

interface CharRow {
  id: number
  novel_id: number
  name: string
  status: string
  profile_json: string
  ledger_json: string
  aliases_json?: string
  role_type?: string
  appearance?: string
  personality?: string
  goal?: string
  weakness?: string
  background?: string
  arc_json?: string
  voice?: string
  first_chapter?: number | null
  importance?: string
  tags_json?: string
  tier?: string
  arc_stage?: string
  arc_stage_note?: string
}

export function mapCharacterRow(r: CharRow): CharacterFull {
  return {
    id: r.id,
    novelId: r.novel_id,
    name: r.name,
    status: r.status,
    profile: parseJson<Record<string, unknown>>(r.profile_json, {}),
    ledger: parseJson<Record<string, unknown>>(r.ledger_json, {}),
    aliases: parseList(r.aliases_json),
    roleType: r.role_type ?? '',
    appearance: r.appearance ?? '',
    personality: r.personality ?? '',
    goal: r.goal ?? '',
    weakness: r.weakness ?? '',
    background: r.background ?? '',
    arc: parseJson<unknown[]>(r.arc_json, []),
    voice: r.voice ?? '',
    firstChapter: r.first_chapter ?? null,
    importance: r.importance ?? '',
    tags: parseList(r.tags_json),
    tier: r.tier ?? '',
    arcStage: r.arc_stage ?? '',
    arcStageNote: r.arc_stage_note ?? ''
  }
}

export function listCharacters(db: DatabaseSync, novelId: number): CharacterFull[] {
  const rows = db.prepare('SELECT * FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as CharRow[]
  return rows.map(mapCharacterRow)
}

export interface CharacterInput {
  name?: string
  status?: string
  profile?: unknown
  aliases?: unknown
  roleType?: string
  appearance?: string
  personality?: string
  goal?: string
  weakness?: string
  background?: string
  arc?: unknown
  voice?: string
  firstChapter?: number | null
  importance?: string
  tags?: unknown
  tier?: string
  arcStage?: string
  arcStageNote?: string
}

const STATUSES = ['roster', 'pending', 'confirmed']

export function createCharacter(db: DatabaseSync, novelId: number, input: CharacterInput): CharacterFull {
  const name = String(input.name ?? '').trim()
  if (!name) throw badRequest('角色名不能为空')
  const status = STATUSES.includes(String(input.status)) ? String(input.status) : 'pending'
  const profile = input.profile && typeof input.profile === 'object' ? input.profile : {}
  const rid = db
    .prepare(
      `INSERT INTO character (novel_id, name, status, profile_json, aliases_json, role_type, appearance, personality, goal, weakness, background, arc_json, voice, first_chapter, importance, tags_json, tier, arc_stage, arc_stage_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      novelId, name, status, JSON.stringify(profile),
      JSON.stringify(parseList(input.aliases)), text(input.roleType, 100), text(input.appearance), text(input.personality),
      text(input.goal), text(input.weakness), text(input.background), JSON.stringify(Array.isArray(input.arc) ? input.arc : []),
      text(input.voice, 2000), input.firstChapter ?? null, text(input.importance, 100), JSON.stringify(parseList(input.tags)),
      normalizeEnum(input.tier, CHARACTER_TIERS), normalizeEnum(input.arcStage, ARC_STAGES), text(input.arcStageNote, 500)
    )
  return mapCharacterRow(db.prepare('SELECT * FROM character WHERE id = ?').get(Number(rid.lastInsertRowid)) as unknown as CharRow)
}

export function patchCharacter(db: DatabaseSync, novelId: number, charId: number, input: CharacterInput): CharacterFull {
  const row = db.prepare('SELECT * FROM character WHERE id = ? AND novel_id = ?').get(charId, novelId) as unknown as CharRow | undefined
  if (!row) throw notFound('角色不存在')
  const cur = mapCharacterRow(row)
  const name = input.name !== undefined ? String(input.name).trim() : cur.name
  if (!name) throw badRequest('角色名不能为空')
  const status = input.status !== undefined && STATUSES.includes(String(input.status)) ? String(input.status) : cur.status
  const profile = input.profile !== undefined ? input.profile : cur.profile
  db.prepare(
    `UPDATE character SET name = ?, status = ?, profile_json = ?, aliases_json = ?, role_type = ?, appearance = ?, personality = ?,
       goal = ?, weakness = ?, background = ?, arc_json = ?, voice = ?, first_chapter = ?, importance = ?, tags_json = ?,
       tier = ?, arc_stage = ?, arc_stage_note = ?, updated_at = datetime('now')
     WHERE id = ? AND novel_id = ?`
  ).run(
    name, status, JSON.stringify(profile),
    JSON.stringify(input.aliases !== undefined ? parseList(input.aliases) : cur.aliases),
    input.roleType !== undefined ? text(input.roleType, 100) : cur.roleType,
    input.appearance !== undefined ? text(input.appearance) : cur.appearance,
    input.personality !== undefined ? text(input.personality) : cur.personality,
    input.goal !== undefined ? text(input.goal) : cur.goal,
    input.weakness !== undefined ? text(input.weakness) : cur.weakness,
    input.background !== undefined ? text(input.background) : cur.background,
    JSON.stringify(input.arc !== undefined && Array.isArray(input.arc) ? input.arc : cur.arc),
    input.voice !== undefined ? text(input.voice, 2000) : cur.voice,
    input.firstChapter !== undefined ? input.firstChapter : cur.firstChapter,
    input.importance !== undefined ? text(input.importance, 100) : cur.importance,
    JSON.stringify(input.tags !== undefined ? parseList(input.tags) : cur.tags),
    input.tier !== undefined ? normalizeEnum(input.tier, CHARACTER_TIERS, cur.tier) : cur.tier,
    input.arcStage !== undefined ? normalizeEnum(input.arcStage, ARC_STAGES, cur.arcStage) : cur.arcStage,
    input.arcStageNote !== undefined ? text(input.arcStageNote, 500) : cur.arcStageNote,
    charId, novelId
  )
  return mapCharacterRow(db.prepare('SELECT * FROM character WHERE id = ?').get(charId) as unknown as CharRow)
}

export function listRelations(db: DatabaseSync, novelId: number): CharacterRelation[] {
  const rows = db
    .prepare(
      `SELECT r.*, cf.name AS from_name, ct.name AS to_name FROM character_relation r
       LEFT JOIN character cf ON cf.id = r.from_id LEFT JOIN character ct ON ct.id = r.to_id
       WHERE r.novel_id = ? ORDER BY r.id`
    )
    .all(novelId) as Array<{
    id: number; novel_id: number; from_id: number; to_id: number; from_name?: string; to_name?: string
    relation: string; note: string; since_chapter: number | null
    surface?: string; truth?: string; trigger?: string; gain_loss?: string; after_change?: string; evidence_level?: string; knowledge_state?: string
  }>
  return rows.map((r) => ({
    id: r.id, novelId: r.novel_id, fromId: r.from_id, toId: r.to_id,
    fromName: r.from_name, toName: r.to_name,
    relation: r.relation, note: r.note, sinceChapter: r.since_chapter ?? null,
    surface: r.surface ?? '', truth: r.truth ?? '', trigger: r.trigger ?? '', gainLoss: r.gain_loss ?? '',
    afterChange: r.after_change ?? '', evidenceLevel: r.evidence_level ?? '', knowledgeState: r.knowledge_state ?? ''
  }))
}

function assertCharacterInNovel(db: DatabaseSync, novelId: number, id: number): void {
  const row = db.prepare('SELECT id FROM character WHERE id = ? AND novel_id = ?').get(id, novelId)
  if (!row) throw notFound('角色不存在')
}

export function createRelation(
  db: DatabaseSync,
  novelId: number,
  input: {
    fromId: number; toId: number; relation: string; note?: string; sinceChapter?: number | null
    surface?: string; truth?: string; trigger?: string; gainLoss?: string; afterChange?: string; evidenceLevel?: string; knowledgeState?: string
  }
): CharacterRelation {
  if (!Number.isInteger(input.fromId) || !Number.isInteger(input.toId) || input.fromId <= 0 || input.toId <= 0) {
    throw badRequest('fromId/toId 必须为正整数')
  }
  if (input.fromId === input.toId) throw badRequest('关系两端不能是同一角色')
  const relation = String(input.relation ?? '').trim()
  if (!relation) throw badRequest('关系名称不能为空')
  assertCharacterInNovel(db, novelId, input.fromId)
  assertCharacterInNovel(db, novelId, input.toId)
  const rid = db
    .prepare(`INSERT INTO character_relation (novel_id, from_id, to_id, relation, note, since_chapter,
      surface, truth, trigger, gain_loss, after_change, evidence_level, knowledge_state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(novelId, input.fromId, input.toId, relation.slice(0, 200), text(input.note, 2000), input.sinceChapter ?? null,
      text(input.surface, 500), text(input.truth, 500), text(input.trigger, 500), text(input.gainLoss, 500),
      text(input.afterChange, 500), text(input.evidenceLevel, 100), text(input.knowledgeState, 500))
  return listRelations(db, novelId).find((r) => r.id === Number(rid.lastInsertRowid))!
}

export function patchRelation(
  db: DatabaseSync,
  novelId: number,
  relationId: number,
  patch: {
    relation?: string; note?: string; sinceChapter?: number | null
    surface?: string; truth?: string; trigger?: string; gainLoss?: string; afterChange?: string; evidenceLevel?: string; knowledgeState?: string
  }
): CharacterRelation {
  const row = db.prepare('SELECT * FROM character_relation WHERE id = ? AND novel_id = ?').get(relationId, novelId) as
    | { relation: string; note: string; since_chapter: number | null; surface: string; truth: string; trigger: string; gain_loss: string; after_change: string; evidence_level: string; knowledge_state: string }
    | undefined
  if (!row) throw notFound('关系不存在')
  const relation = patch.relation !== undefined ? String(patch.relation).trim() : row.relation
  if (!relation) throw badRequest('关系名称不能为空')
  db.prepare(`UPDATE character_relation SET relation = ?, note = ?, since_chapter = ?,
    surface = ?, truth = ?, trigger = ?, gain_loss = ?, after_change = ?, evidence_level = ?, knowledge_state = ?
    WHERE id = ? AND novel_id = ?`).run(
    relation.slice(0, 200),
    patch.note !== undefined ? text(patch.note, 2000) : row.note,
    patch.sinceChapter !== undefined ? patch.sinceChapter : row.since_chapter,
    patch.surface !== undefined ? text(patch.surface, 500) : row.surface,
    patch.truth !== undefined ? text(patch.truth, 500) : row.truth,
    patch.trigger !== undefined ? text(patch.trigger, 500) : row.trigger,
    patch.gainLoss !== undefined ? text(patch.gainLoss, 500) : row.gain_loss,
    patch.afterChange !== undefined ? text(patch.afterChange, 500) : row.after_change,
    patch.evidenceLevel !== undefined ? text(patch.evidenceLevel, 100) : row.evidence_level,
    patch.knowledgeState !== undefined ? text(patch.knowledgeState, 500) : row.knowledge_state,
    relationId, novelId
  )
  return listRelations(db, novelId).find((r) => r.id === relationId)!
}

export function deleteRelation(db: DatabaseSync, novelId: number, relationId: number): { ok: boolean; deleted: boolean } {
  const r = db.prepare('DELETE FROM character_relation WHERE id = ? AND novel_id = ?').run(relationId, novelId)
  return { ok: true, deleted: Number(r.changes) > 0 }
}
