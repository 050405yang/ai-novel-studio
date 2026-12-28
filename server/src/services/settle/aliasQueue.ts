// 战役八（D177）：别名冲突候选队列（pending → 作者 adopt/dismiss；不自动改人物档案/真源）。
// 兼容 settle/prewrite 的 ALIAS_CONFLICT 诊断；思路参考 character-arc 的别名/实体归并候选待确认（MIT）。
import type { DatabaseSync } from 'node:sqlite'

export interface AliasCandidate {
  id: number
  name: string
  targets: string[]
  status: 'pending' | 'adopted' | 'dismissed'
  adoptedTarget: string
  createdAt: string
  decidedAt: string | null
}

function parseTargets(raw: unknown): string[] {
  try {
    const v = JSON.parse(String(raw ?? '[]'))
    return Array.isArray(v) ? v.map(String) : []
  } catch { return [] }
}
function rowToCandidate(r: Record<string, unknown>): AliasCandidate {
  return {
    id: Number(r.id), name: String(r.name ?? ''), targets: parseTargets(r.targets_json),
    status: String(r.status ?? 'pending') as AliasCandidate['status'],
    adoptedTarget: String(r.adopted_target ?? ''),
    createdAt: String(r.created_at ?? ''), decidedAt: r.decided_at ? String(r.decided_at) : null
  }
}
const err = (message: string, status: number): Error => Object.assign(new Error(message), { status, expose: true })

/** 把当前重名/别名冲突写入 pending 候选（已存在同名记录时只刷新 pending 的 targets，不覆盖已裁决项） */
export function syncAliasCandidates(db: DatabaseSync, novelId: number, conflicts: Array<{ name: string; targets: string[] }>): number {
  let added = 0
  const insert = db.prepare(
    "INSERT OR IGNORE INTO alias_candidate (novel_id, name, targets_json, status) VALUES (?, ?, ?, 'pending')"
  )
  const refresh = db.prepare(
    "UPDATE alias_candidate SET targets_json = ? WHERE novel_id = ? AND name = ? AND status = 'pending'"
  )
  for (const c of conflicts) {
    const targets = JSON.stringify(c.targets)
    const res = insert.run(novelId, c.name, targets)
    if (Number(res.changes) > 0) added += 1
    else refresh.run(targets, novelId, c.name)
  }
  return added
}

export function listAliasQueue(db: DatabaseSync, novelId: number, status?: string): { ok: true; novelId: number; candidates: AliasCandidate[]; pending: number } {
  const rows = status && ['pending', 'adopted', 'dismissed'].includes(status)
    ? db.prepare('SELECT * FROM alias_candidate WHERE novel_id = ? AND status = ? ORDER BY id').all(novelId, status) as Array<Record<string, unknown>>
    : db.prepare('SELECT * FROM alias_candidate WHERE novel_id = ? ORDER BY id').all(novelId) as Array<Record<string, unknown>>
  const candidates = rows.map(rowToCandidate)
  const pending = (db.prepare("SELECT COUNT(*) AS c FROM alias_candidate WHERE novel_id = ? AND status = 'pending'").get(novelId) as { c: number }).c
  return { ok: true, novelId, candidates, pending }
}

function getCandidate(db: DatabaseSync, novelId: number, id: number): AliasCandidate {
  const row = db.prepare('SELECT * FROM alias_candidate WHERE id = ? AND novel_id = ?').get(id, novelId) as Record<string, unknown> | undefined
  if (!row) throw err('别名候选不存在', 404)
  return rowToCandidate(row)
}

export function adoptAliasCandidate(
  db: DatabaseSync, novelId: number, id: number, targetLabel?: string
): { ok: true; candidate: AliasCandidate; target: { label: string; id: number; aliases: string[] } } {
  if (!Number.isSafeInteger(id) || id <= 0) throw err('candidateId 必须为正整数', 400)
  const c = getCandidate(db, novelId, id)
  if (c.status !== 'pending') throw err('该候选已裁决（adopted/dismissed）', 409)
  const label = (targetLabel && c.targets.includes(targetLabel)) ? targetLabel : c.targets[0]
  if (!label) throw err('候选没有可用目标', 400)
  const sep = label.indexOf(':')
  const kind = sep >= 0 ? label.slice(0, sep) : ''
  const name = sep >= 0 ? label.slice(sep + 1) : label
  const table = kind === '设定' ? 'world_entry' : 'character'
  const row = db.prepare(`SELECT id, name, aliases_json FROM ${table} WHERE novel_id = ? AND name = ? ORDER BY id LIMIT 1`).get(novelId, name) as
    | { id: number; name: string; aliases_json: string } | undefined
  if (!row) throw err(`目标实体不存在：${label}`, 404)
  let aliases: string[] = []
  try { const v = JSON.parse(row.aliases_json || '[]'); if (Array.isArray(v)) aliases = v.map(String) } catch { aliases = [] }
  if (!aliases.includes(c.name)) aliases.push(c.name)
  db.prepare(`UPDATE ${table} SET aliases_json = ? WHERE id = ?`).run(JSON.stringify(aliases), row.id)
  db.prepare("UPDATE alias_candidate SET status = 'adopted', adopted_target = ?, decided_at = datetime('now') WHERE id = ? AND novel_id = ?").run(label, id, novelId)
  return { ok: true, candidate: getCandidate(db, novelId, id), target: { label, id: row.id, aliases } }
}

export function dismissAliasCandidate(db: DatabaseSync, novelId: number, id: number): { ok: true; candidate: AliasCandidate } {
  if (!Number.isSafeInteger(id) || id <= 0) throw err('candidateId 必须为正整数', 400)
  const c = getCandidate(db, novelId, id)
  if (c.status !== 'pending') throw err('该候选已裁决（adopted/dismissed）', 409)
  db.prepare("UPDATE alias_candidate SET status = 'dismissed', decided_at = datetime('now') WHERE id = ? AND novel_id = ?").run(id, novelId)
  return { ok: true, candidate: getCandidate(db, novelId, id) }
}
