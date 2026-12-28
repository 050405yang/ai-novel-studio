import type { DatabaseSync } from 'node:sqlite'

// 战役一（D167）：卷纲四段 + 计划时间线；章细纲（定位段 + 单元）
export const VOLUME_PLAN_SECTIONS = [
  { key: 'narrativeStructure', label: '叙事结构' },
  { key: 'arc', label: '弧线' },
  { key: 'threads', label: '线索推进' },
  { key: 'payoff', label: '卷末兑现' }
] as const

export const OUTLINE_LOCATOR_FIELDS = [
  { key: 'sourceWindow', label: '来源窗口项及拆并关系' },
  { key: 'chapterFunction', label: '章节功能' },
  { key: 'povFocus', label: '视角与焦点' },
  { key: 'timePlace', label: '时空锚定' },
  { key: 'boundary', label: '起止边界' },
  { key: 'threadAllocation', label: '故事线与承诺分配' },
  { key: 'informationBoundary', label: '信息边界' },
  { key: 'emotionRhythm', label: '情绪与节奏目标' },
  { key: 'preconditions', label: '前置条件核对结果' }
] as const

export const OUTLINE_UNIT_FIELDS = [
  { key: 'goal', label: '目标' },
  { key: 'characters', label: '人物' },
  { key: 'timePlace', label: '时空' },
  { key: 'action', label: '行动·冲突' },
  { key: 'disclosure', label: '信息披露' },
  { key: 'stateChange', label: '状态变化' }
] as const

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}
function notFound(message: string): Error {
  return Object.assign(new Error(message), { status: 404 })
}
function parseObj(v: unknown): Record<string, unknown> {
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}
function parseArr(v: unknown): unknown[] {
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v
    return Array.isArray(x) ? x : []
  } catch {
    return []
  }
}

export interface VolumePlan {
  volumeId: number
  sections: Record<string, string>
  timeline: Array<Record<string, unknown>>
  state: string
  version: number
  updatedAt: string
}

export function getVolumePlan(db: DatabaseSync, novelId: number, volumeId: number): VolumePlan {
  const vol = db.prepare('SELECT id FROM volume WHERE id = ? AND novel_id = ?').get(volumeId, novelId)
  if (!vol) throw notFound('卷不存在')
  const row = db.prepare('SELECT * FROM volume_plan WHERE volume_id = ?').get(volumeId) as
    | { sections_json: string; timeline_json: string; state: string; version: number; updated_at: string }
    | undefined
  const rawSections = parseObj(row?.sections_json)
  const sections: Record<string, string> = {}
  for (const def of VOLUME_PLAN_SECTIONS) sections[def.key] = String(rawSections[def.key] ?? '')
  for (const [k, v] of Object.entries(rawSections)) if (!(k in sections)) sections[k] = String(v ?? '')
  return {
    volumeId,
    sections,
    timeline: parseArr(row?.timeline_json) as Array<Record<string, unknown>>,
    state: String(row?.state ?? 'draft'),
    version: Number(row?.version ?? 0),
    updatedAt: String(row?.updated_at ?? '')
  }
}

export function saveVolumePlan(
  db: DatabaseSync,
  novelId: number,
  volumeId: number,
  input: { sections?: unknown; timeline?: unknown; state?: string }
): VolumePlan {
  const vol = db.prepare('SELECT id FROM volume WHERE id = ? AND novel_id = ?').get(volumeId, novelId)
  if (!vol) throw notFound('卷不存在')
  const current = getVolumePlan(db, novelId, volumeId)
  const incoming = input.sections && typeof input.sections === 'object' ? (input.sections as Record<string, unknown>) : {}
  const sections: Record<string, string> = { ...current.sections }
  for (const [k, v] of Object.entries(incoming)) {
    if (v !== undefined) sections[k] = String(v ?? '').slice(0, 10_000)
  }
  const timeline = input.timeline !== undefined ? parseArr(input.timeline) : current.timeline
  const state = ['draft', 'confirmed'].includes(String(input.state)) ? String(input.state) : current.state || 'draft'
  const version = current.version + 1
  db.prepare(
    `INSERT INTO volume_plan (volume_id, sections_json, timeline_json, state, version, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(volume_id) DO UPDATE SET sections_json = excluded.sections_json, timeline_json = excluded.timeline_json,
       state = excluded.state, version = excluded.version, updated_at = datetime('now')`
  ).run(volumeId, JSON.stringify(sections), JSON.stringify(timeline), state, version)
  return getVolumePlan(db, novelId, volumeId)
}

export interface ChapterOutline {
  chapterId: number
  locator: Record<string, string>
  units: Array<Record<string, string>>
  state: string
  version: number
  updatedAt: string
}

export function getChapterOutline(db: DatabaseSync, novelId: number, chapterId: number): ChapterOutline {
  const ch = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
  if (!ch) throw notFound('章节不存在')
  const row = db.prepare('SELECT * FROM chapter_outline WHERE chapter_id = ?').get(chapterId) as
    | { locator_json: string; units_json: string; state: string; version: number; updated_at: string }
    | undefined
  const rawLoc = parseObj(row?.locator_json)
  const locator: Record<string, string> = {}
  for (const def of OUTLINE_LOCATOR_FIELDS) locator[def.key] = String(rawLoc[def.key] ?? '')
  for (const [k, v] of Object.entries(rawLoc)) if (!(k in locator)) locator[k] = String(v ?? '')
  const rawUnits = parseArr(row?.units_json) as Array<Record<string, unknown>>
  const units = rawUnits.map((u) => {
    const unit: Record<string, string> = {}
    for (const def of OUTLINE_UNIT_FIELDS) unit[def.key] = String(u[def.key] ?? '')
    for (const [k, v] of Object.entries(u)) if (!(k in unit)) unit[k] = String(v ?? '')
    return unit
  })
  return {
    chapterId,
    locator,
    units,
    state: String(row?.state ?? 'draft'),
    version: Number(row?.version ?? 0),
    updatedAt: String(row?.updated_at ?? '')
  }
}

export function saveChapterOutline(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  input: { locator?: unknown; units?: unknown; state?: string }
): ChapterOutline {
  const ch = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
  if (!ch) throw notFound('章节不存在')
  const current = getChapterOutline(db, novelId, chapterId)
  const locIn = input.locator !== undefined ? parseObj(input.locator) : {}
  const locator: Record<string, string> = { ...current.locator }
  for (const [k, v] of Object.entries(locIn)) locator[k] = String(v ?? '').slice(0, 2000)
  let units = current.units
  if (input.units !== undefined) {
    if (!Array.isArray(input.units)) throw badRequest('units 必须为数组')
    if (input.units.length > 20) throw badRequest('细纲单元最多 20 个')
    units = (input.units as unknown[]).map((u) => {
      const obj = u && typeof u === 'object' ? (u as Record<string, unknown>) : {}
      const out: Record<string, string> = {}
      for (const def of OUTLINE_UNIT_FIELDS) out[def.key] = String(obj[def.key] ?? '').slice(0, 2000)
      return out
    })
  }
  const state = ['draft', 'confirmed'].includes(String(input.state)) ? String(input.state) : current.state || 'draft'
  const version = current.version + 1
  db.prepare(
    `INSERT INTO chapter_outline (chapter_id, locator_json, units_json, state, version, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(chapter_id) DO UPDATE SET locator_json = excluded.locator_json, units_json = excluded.units_json,
       state = excluded.state, version = excluded.version, updated_at = datetime('now')`
  ).run(chapterId, JSON.stringify(locator), JSON.stringify(units), state, version)
  return getChapterOutline(db, novelId, chapterId)
}
