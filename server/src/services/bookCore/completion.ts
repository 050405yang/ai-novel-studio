import type { DatabaseSync } from 'node:sqlite'

// 战役一（D167）：完本入口（POST /complete 与取消完本）
export function getCompletion(db: DatabaseSync, novelId: number): {
  status: string
  completedAt: string | null
  done: boolean
} {
  const row = db.prepare('SELECT status, completed_at FROM novel WHERE id = ?').get(novelId) as
    | { status: string; completed_at: string | null }
    | undefined
  if (!row) throw Object.assign(new Error('novel not found'), { status: 404 })
  return { status: row.status, completedAt: row.completed_at ?? null, done: row.status === 'done' && Boolean(row.completed_at) }
}

export function completeNovel(db: DatabaseSync, novelId: number): {
  ok: boolean
  status: string
  completedAt: string
  done: boolean
} {
  const row = db.prepare('SELECT id, status, completed_at FROM novel WHERE id = ?').get(novelId) as
    | { id: number; status: string; completed_at: string | null }
    | undefined
  if (!row) throw Object.assign(new Error('novel not found'), { status: 404 })
  if (row.status === 'done' && row.completed_at) {
    return { ok: true, status: 'done', completedAt: row.completed_at, done: true }
  }
  db.prepare("UPDATE novel SET status = 'done', completed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(novelId)
  const updated = getCompletion(db, novelId)
  return { ok: true, status: updated.status, completedAt: updated.completedAt ?? '', done: true }
}

export function cancelCompletion(db: DatabaseSync, novelId: number): {
  ok: boolean
  status: string
  completedAt: null
  done: boolean
} {
  const row = db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId) as { id: number } | undefined
  if (!row) throw Object.assign(new Error('novel not found'), { status: 404 })
  db.prepare("UPDATE novel SET status = 'draft', completed_at = NULL, updated_at = datetime('now') WHERE id = ?").run(novelId)
  return { ok: true, status: 'draft', completedAt: null, done: false }
}
