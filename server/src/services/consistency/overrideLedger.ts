// 参考能力核验补齐（D172）：覆盖账本（override ledger，clean-room 自写）
// 记录作者对确定性判定/约束的显式覆盖（如「作者保留」阻断项、接受字数越界），带基准值/覆盖值/来源级别/理由，供审计与统计。
import type { DatabaseSync } from 'node:sqlite'

export interface OverrideRow {
  id: number
  novelId: number
  chapterId: number | null
  findingId: number | null
  field: string
  baseValue: string
  overrideValue: string
  sourceLevel: string
  reason: string
  createdBy: string
  createdAt: string
}

interface RawRow {
  id: number
  novel_id: number
  chapter_id: number | null
  finding_id: number | null
  field: string
  base_value: string
  override_value: string
  source_level: string
  reason: string
  created_by: string
  created_at: string
}

function mapRow(r: RawRow): OverrideRow {
  return {
    id: Number(r.id), novelId: Number(r.novel_id),
    chapterId: r.chapter_id == null ? null : Number(r.chapter_id),
    findingId: r.finding_id == null ? null : Number(r.finding_id),
    field: r.field, baseValue: r.base_value, overrideValue: r.override_value,
    sourceLevel: r.source_level, reason: r.reason, createdBy: r.created_by, createdAt: r.created_at
  }
}

export interface OverrideInput {
  novelId: number
  chapterId?: number | null
  findingId?: number | null
  field: string
  baseValue?: string
  overrideValue?: string
  sourceLevel?: 'author' | 'editor' | 'system'
  reason: string
  createdBy?: string
}

export function recordOverride(db: DatabaseSync, input: OverrideInput): OverrideRow {
  const reason = String(input.reason ?? '').trim()
  if (reason.length < 1) throw Object.assign(new Error('覆盖账本必须填写理由'), { status: 400 })
  const field = String(input.field ?? '').trim().slice(0, 120)
  if (!field) throw Object.assign(new Error('覆盖账本缺 field'), { status: 400 })
  const base = String(input.baseValue ?? '').slice(0, 2000)
  const override = String(input.overrideValue ?? '').slice(0, 2000)
  const level = ['author', 'editor', 'system'].includes(String(input.sourceLevel))
    ? String(input.sourceLevel) : 'author'
  const by = String(input.createdBy ?? 'author').slice(0, 40)
  const chapterId = input.chapterId == null ? null : Number(input.chapterId)
  const findingId = input.findingId == null ? null : Number(input.findingId)

  if (findingId != null) {
    const existing = db.prepare('SELECT * FROM override_ledger WHERE finding_id = ? AND novel_id = ?').get(findingId, input.novelId) as RawRow | undefined
    if (existing) {
      db.prepare(
        "UPDATE override_ledger SET field = ?, base_value = ?, override_value = ?, source_level = ?, reason = ?, created_by = ?, created_at = datetime('now') WHERE id = ?"
      ).run(field, base, override, level, reason.slice(0, 500), by, existing.id)
      return mapRow(db.prepare('SELECT * FROM override_ledger WHERE id = ?').get(existing.id) as unknown as RawRow)
    }
  }
  const rid = db.prepare(
    `INSERT INTO override_ledger (novel_id, chapter_id, finding_id, field, base_value, override_value, source_level, reason, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(input.novelId, chapterId, findingId, field, base, override, level, reason.slice(0, 500), by)
  return mapRow(db.prepare('SELECT * FROM override_ledger WHERE id = ?').get(Number(rid.lastInsertRowid)) as unknown as RawRow)
}

export function listOverrides(
  db: DatabaseSync,
  novelId: number,
  options: { chapterId?: number } = {}
): { ok: boolean; novelId: number; rows: OverrideRow[]; counts: { total: number; author: number; system: number } } {
  const rows = (options.chapterId !== undefined
    ? db.prepare('SELECT * FROM override_ledger WHERE novel_id = ? AND chapter_id = ? ORDER BY id DESC LIMIT 500').all(novelId, Number(options.chapterId))
    : db.prepare('SELECT * FROM override_ledger WHERE novel_id = ? ORDER BY id DESC LIMIT 500').all(novelId)) as unknown as RawRow[]
  const mapped = rows.map(mapRow)
  return {
    ok: true, novelId, rows: mapped,
    counts: {
      total: mapped.length,
      author: mapped.filter((r) => r.sourceLevel === 'author').length,
      system: mapped.filter((r) => r.sourceLevel === 'system').length
    }
  }
}
