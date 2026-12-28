/**
 * chapter 版本留档：草稿区（candidate）/ 选定稿（selected）/ 普通快照（snapshot）标签与保留策略。
 *
 * 只改 chapter_version 元数据，不动正文；恢复仍走既有 versions/:id/restore（乐观锁+回执）。
 * 保留策略：pinned、selected 永不删除；普通快照保留最新 keepSnapshots 条，草稿候选保留最新 keepCandidates 条
 * （保留人工冲突副本、修订提案和已接受版本，避免丢失本地编辑或破坏修订链）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { deleteVersionWords } from './versionWords'

export const VERSION_ROLES = ['snapshot', 'candidate', 'selected'] as const
export type VersionRole = (typeof VERSION_ROLES)[number]

export interface ChapterVersionRow {
  id: number
  note: string
  role: VersionRole
  pinned: boolean
  createdAt: string
  wordCount: number
  preview: string
}

export interface VersionArchiveResult {
  ok: true
  novelId: number
  chapterId: number
  current: boolean
  versions: ChapterVersionRow[]
  counts: { total: number; snapshot: number; candidate: number; selected: number; pinned: number }
}

function requireChapter(db: DatabaseSync, novelId: number, chapterId: number): { content: string } {
  const row = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string } | undefined
  if (!row) throw Object.assign(new Error('chapter not found'), { status: 404 })
  return row
}

type VersionMeta = { id: number; note: string; role: string | null; pinned: number | null }
type VersionRecord = VersionMeta & { content: string; created_at: string }

function toMeta(r: VersionMeta) {
  const role: VersionRole = VERSION_ROLES.includes(r.role as VersionRole) ? (r.role as VersionRole) : 'snapshot'
  return { id: Number(r.id), note: r.note, role, pinned: Number(r.pinned ?? 0) === 1 }
}

// 清理和编辑元数据时只读取标签，不在写锁下加载整章历史正文。
function listMeta(db: DatabaseSync, chapterId: number) {
  const rows = db.prepare('SELECT id, note, role, pinned FROM chapter_version WHERE chapter_id = ? ORDER BY id DESC')
    .all(chapterId) as VersionMeta[]
  return rows.map(toMeta)
}

function countVersions(all: ReturnType<typeof toMeta>[]): VersionArchiveResult['counts'] {
  return {
    total: all.length,
    snapshot: all.filter((v) => v.role === 'snapshot').length,
    candidate: all.filter((v) => v.role === 'candidate').length,
    selected: all.filter((v) => v.role === 'selected').length,
    pinned: all.filter((v) => v.pinned).length
  }
}

function toRow(r: VersionRecord): ChapterVersionRow {
  return {
    ...toMeta(r),
    createdAt: r.created_at,
    wordCount: (r.content.match(/[\u4e00-\u9fff]/g) ?? []).length,
    preview: r.content.slice(0, 80)
  }
}

export function listVersionArchive(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  opts: { role?: VersionRole; limit?: number } = {}
): VersionArchiveResult {
  const chapter = requireChapter(db, novelId, chapterId)
  const limit = Math.max(1, Math.min(200, Number(opts.limit) || 50))
  const rows = db
    .prepare('SELECT id, content, note, role, pinned, created_at FROM chapter_version WHERE chapter_id = ? ORDER BY id DESC')
    .all(chapterId) as VersionRecord[]
  const all = rows.map(toRow)
  const counts = countVersions(all)
  const filtered = (opts.role ? all.filter((v) => v.role === opts.role) : all).slice(0, limit)
  return { ok: true, novelId, chapterId, current: chapter.content.length > 0, versions: filtered, counts }
}

export function updateVersionMeta(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  versionId: number,
  input: { role?: VersionRole; pinned?: boolean; note?: string }
): { ok: true; version: ChapterVersionRow; counts: VersionArchiveResult['counts'] } {
  if (input.role !== undefined && !VERSION_ROLES.includes(input.role)) throw Object.assign(new Error('role 无效'), { status: 400 })
  if (input.note !== undefined && input.note.length > 200) throw Object.assign(new Error('note 最长 200 字'), { status: 400 })
  db.exec('BEGIN IMMEDIATE')
  try {
    requireChapter(db, novelId, chapterId)
    const exists = db.prepare('SELECT 1 FROM chapter_version WHERE id = ? AND chapter_id = ?').get(versionId, chapterId)
    if (!exists) throw Object.assign(new Error('version not found'), { status: 404 })
    if (input.role === 'selected') {
      db.prepare("UPDATE chapter_version SET role = 'snapshot' WHERE chapter_id = ? AND id != ? AND role = 'selected'").run(chapterId, versionId)
    }
    const sets: string[] = []
    const params: Array<string | number> = []
    if (input.role !== undefined) { sets.push('role = ?'); params.push(input.role) }
    if (input.pinned !== undefined) { sets.push('pinned = ?'); params.push(input.pinned ? 1 : 0) }
    if (input.note !== undefined) { sets.push('note = ?'); params.push(input.note.trim()) }
    if (sets.length > 0) {
      params.push(versionId, chapterId)
      db.prepare(`UPDATE chapter_version SET ${sets.join(', ')} WHERE id = ? AND chapter_id = ?`).run(...params)
    }
    const row = db.prepare('SELECT id, note, content, role, pinned, created_at FROM chapter_version WHERE id = ? AND chapter_id = ?')
      .get(versionId, chapterId) as VersionRecord | undefined
    if (!row) throw Object.assign(new Error('version not found'), { status: 404 })
    const version = toRow(row)
    const counts = countVersions(listMeta(db, chapterId))
    db.exec('COMMIT')
    return { ok: true, version, counts }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

function protectedRows(note: string): boolean {
  return note === '人工草稿：并发冲突保留' || note.includes('修订提案') || note.includes('【已接受】')
}

export function pruneChapterVersions(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  opts: { keepSnapshots?: number; keepCandidates?: number } = {}
): { ok: true; deleted: number; deletedIds: number[]; kept: number; counts: VersionArchiveResult['counts'] } {
  const keepSnapshots = Math.max(1, Math.min(200, Number(opts.keepSnapshots) || 20))
  const keepCandidates = Math.max(0, Math.min(100, Number(opts.keepCandidates ?? 5)))
  db.exec('BEGIN IMMEDIATE')
  try {
    requireChapter(db, novelId, chapterId)
    const all = listMeta(db, chapterId)
    const expired = [
      ...all.filter((v) => v.role === 'snapshot').slice(keepSnapshots),
      ...all.filter((v) => v.role === 'candidate').slice(keepCandidates)
    ]
    const deleted = new Set<number>()
    const stmt = db.prepare('DELETE FROM chapter_version WHERE id = ? AND chapter_id = ?')
    for (const v of expired) {
      if (v.pinned || protectedRows(v.note)) continue
      if (!stmt.run(v.id, chapterId).changes) continue
      deleteVersionWords(db, chapterId, v.id)
      deleted.add(v.id)
    }
    const counts = countVersions(all.filter((v) => !deleted.has(v.id)))
    db.exec('COMMIT')
    return { ok: true, deleted: deleted.size, deletedIds: [...deleted], kept: counts.total, counts }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
