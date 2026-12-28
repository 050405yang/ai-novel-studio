import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'

// 战役四（D170）：灵感池 CRUD + 七要素建书（仅核心创意/主角欲望必填；其余可留白）
export const SEVEN_ELEMENTS = [
  { key: 'coreIdea', label: '核心创意', required: true },
  { key: 'protagonistDesire', label: '主角欲望', required: true },
  { key: 'coreConflict', label: '核心冲突', required: false },
  { key: 'worldHook', label: '世界钩子', required: false },
  { key: 'tone', label: '基调', required: false },
  { key: 'sellingPoint', label: '卖点', required: false },
  { key: 'forbidden', label: '禁止清单', required: false }
] as const

export interface Inspiration {
  id: number
  scope: string
  title: string
  body: string
  tags: string[]
  status: string
  source: string
  reference: Record<string, unknown>
  novelId: number | null
  createdAt: string
  updatedAt: string
}

function err(status: number, message: string): Error {
  return Object.assign(new Error(message), { status })
}
function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return (v ?? fallback) as T
  } catch { return fallback }
}
function mapRow(r: Record<string, unknown>): Inspiration {
  return {
    id: Number(r.id), scope: String(r.scope ?? 'global'), title: String(r.title ?? ''), body: String(r.body ?? ''),
    tags: parseJson<string[]>(r.tags_json, []), status: String(r.status ?? 'inbox'), source: String(r.source ?? 'manual'),
    reference: parseJson<Record<string, unknown>>(r.reference_json, {}), novelId: r.novel_id == null ? null : Number(r.novel_id),
    createdAt: String(r.created_at ?? ''), updatedAt: String(r.updated_at ?? '')
  }
}

export function listInspirations(db: DatabaseSync, opts: { status?: string; q?: string } = {}): Inspiration[] {
  const sets = ['1 = 1']
  const params: string[] = []
  if (opts.status) { sets.push('status = ?'); params.push(opts.status) }
  if (opts.q) { sets.push("(title LIKE ? OR body LIKE ? OR tags_json LIKE ?)"); const l = `%${opts.q}%`; params.push(l, l, l) }
  const rows = db.prepare(`SELECT * FROM inspiration WHERE ${sets.join(' AND ')} ORDER BY id DESC LIMIT 200`).all(...params) as Array<Record<string, unknown>>
  return rows.map(mapRow)
}

export function getInspiration(db: DatabaseSync, id: number): Inspiration {
  const row = db.prepare('SELECT * FROM inspiration WHERE id = ?').get(id) as Record<string, unknown> | undefined
  if (!row) throw err(404, '灵感不存在')
  return mapRow(row)
}

export function createInspiration(
  db: DatabaseSync,
  input: { title: string; body?: string; tags?: string[]; status?: string; source?: string; reference?: Record<string, unknown>; operationKey?: string; novelId?: number | null }
): Inspiration {
  const title = String(input.title ?? '').trim()
  if (!title) throw err(400, '灵感标题不能为空')
  const status = ['inbox', 'candidate', 'adopted', 'dropped'].includes(String(input.status)) ? String(input.status) : 'inbox'
  const opKey = String(input.operationKey ?? '').trim()
  if (opKey) {
    const existing = db.prepare('SELECT * FROM inspiration WHERE operation_key = ?').get(opKey) as Record<string, unknown> | undefined
    if (existing) return mapRow(existing)
  }
  const rid = db.prepare(
    `INSERT INTO inspiration (scope, title, body, tags_json, status, source, reference_json, novel_id, operation_key)
     VALUES ('global', ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(title.slice(0, 200), String(input.body ?? '').slice(0, 10_000), JSON.stringify(input.tags ?? []), status,
    String(input.source ?? 'manual').slice(0, 40), JSON.stringify(input.reference ?? {}), input.novelId ?? null, opKey)
  return getInspiration(db, Number(rid.lastInsertRowid))
}

export function patchInspiration(db: DatabaseSync, id: number, patch: { title?: string; body?: string; tags?: string[]; status?: string }): Inspiration {
  const cur = getInspiration(db, id)
  const status = patch.status !== undefined && ['inbox', 'candidate', 'adopted', 'dropped'].includes(patch.status) ? patch.status : cur.status
  db.prepare("UPDATE inspiration SET title = ?, body = ?, tags_json = ?, status = ?, updated_at = datetime('now') WHERE id = ?").run(
    patch.title !== undefined ? String(patch.title).slice(0, 200) : cur.title,
    patch.body !== undefined ? String(patch.body).slice(0, 10_000) : cur.body,
    JSON.stringify(patch.tags !== undefined ? patch.tags : cur.tags), status, id
  )
  return getInspiration(db, id)
}

export function deleteInspiration(db: DatabaseSync, id: number): { ok: boolean; deleted: boolean } {
  const r = db.prepare('DELETE FROM inspiration WHERE id = ?').run(id)
  return { ok: true, deleted: Number(r.changes) > 0 }
}

export interface SevenElementsInput {
  coreIdea: string
  protagonistDesire: string
  coreConflict?: string
  worldHook?: string
  tone?: string
  sellingPoint?: string
  forbidden?: string
}

/** 七要素 → 作品契约六部草稿映射（仅前两项必填；其余留白合法） */
export function sevenElementsParts(el: SevenElementsInput): Array<{ key: string; body: string; state: 'tentative' | 'blank' }> {
  const clean = (s?: string): string => String(s ?? '').trim()
  const core = clean(el.coreIdea)
  const desire = clean(el.protagonistDesire)
  return [
    { key: 'genre_positioning', body: clean(el.tone) || (clean(el.sellingPoint) ? `卖点：${clean(el.sellingPoint)}` : ''), state: clean(el.tone) || clean(el.sellingPoint) ? 'tentative' : 'blank' },
    { key: 'core_appeal', body: [`核心创意：${core}`, clean(el.sellingPoint) ? `卖点：${clean(el.sellingPoint)}` : ''].filter(Boolean).join('\n'), state: 'tentative' },
    { key: 'reading_experience', body: clean(el.worldHook) ? `世界钩子：${clean(el.worldHook)}` : '', state: clean(el.worldHook) ? 'tentative' : 'blank' },
    { key: 'protagonist_principles', body: [`主角欲望：${desire}`, clean(el.coreConflict) ? `核心冲突：${clean(el.coreConflict)}` : ''].filter(Boolean).join('\n'), state: 'tentative' },
    { key: 'narrative_style', body: clean(el.tone) ? `基调：${clean(el.tone)}` : '', state: clean(el.tone) ? 'tentative' : 'blank' },
    { key: 'taboos', body: clean(el.forbidden) ? `禁止清单：${clean(el.forbidden)}` : '', state: clean(el.forbidden) ? 'tentative' : 'blank' }
  ]
}

export function inspirationOpKey(title: string, body: string): string {
  return createHash('sha256').update(`${title}\u001f${body}`).digest('hex').slice(0, 24)
}
