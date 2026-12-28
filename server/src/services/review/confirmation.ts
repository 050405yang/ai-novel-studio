// 战役六（D175）：人工确认快照（apply/ignore/waive + 作者重开 + 正文变更 stale；clean-room 自写）
// 机制参考：Pagekin shared/human-confirmed-review.ts:6-43（GPL-3.0，仅「快照/重开/正文变化失效」思路，未复制代码/文案）
import type { DatabaseSync } from 'node:sqlite'
import { hashContent, makeFindingId, makeStableFactKey } from './identity.ts'
import { toFindingByRow } from '../consistency/reviewFindings.ts'

export const CONFIRMATION_ACTIONS = ['apply', 'ignore', 'waive'] as const
export type ConfirmationAction = (typeof CONFIRMATION_ACTIONS)[number]
export const FOLLOW_UPS = ['fixed', 'open', 'unsure', 'skipped'] as const
export type FollowUp = (typeof FOLLOW_UPS)[number]

interface FindingLite {
  id: number; novel_id: number; chapter_id: number | null; module: string; code: string; message: string; quote: string
  finding_id?: string; stable_fact_key?: string; status?: string; disposition?: string
}

const bad = (message: string, status = 400): Error => Object.assign(new Error(message), { status })

function contentHashFor(db: DatabaseSync, novelId: number, chapterId: number): string {
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
  return hashContent(String(ch?.content ?? ''))
}

function ensureFindingIdentity(db: DatabaseSync, row: FindingLite): { findingId: string; stableFactKey: string } {
  const stableFactKey = row.stable_fact_key || makeStableFactKey(row.module, row.code, row.quote || row.message)
  const findingId = row.finding_id || makeFindingId(row.chapter_id, stableFactKey)
  if (!row.stable_fact_key || !row.finding_id) {
    db.prepare('UPDATE review_finding SET finding_id = ?, stable_fact_key = ? WHERE id = ?').run(findingId, stableFactKey, row.id)
  }
  return { findingId, stableFactKey }
}

export interface ConfirmationView {
  id: number; novelId: number; chapterId: number; findingId: string; action: ConfirmationAction
  origin: string; authorReopened: boolean; followUp: string; reason: string; contentHash: string
  staleNeedsReview: boolean; createdAt: string; updatedAt: string
}

function mapConfirmation(row: Record<string, unknown>, currentHash: string): ConfirmationView {
  return {
    id: Number(row.id), novelId: Number(row.novel_id), chapterId: Number(row.chapter_id), findingId: String(row.finding_id),
    action: String(row.action) as ConfirmationAction, origin: String(row.origin ?? 'author'),
    authorReopened: Number(row.author_reopened ?? 0) === 1, followUp: String(row.follow_up ?? ''),
    reason: String(row.reason ?? ''), contentHash: String(row.content_hash ?? ''),
    staleNeedsReview: String(row.content_hash ?? '') !== currentHash,
    createdAt: String(row.created_at ?? ''), updatedAt: String(row.updated_at ?? '')
  }
}

export function listConfirmations(db: DatabaseSync, novelId: number, opts: { chapterId?: number } = {}): { ok: boolean; novelId: number; confirmations: ConfirmationView[] } {
  const rows = (opts.chapterId !== undefined
    ? db.prepare('SELECT * FROM review_confirmation WHERE novel_id = ? AND chapter_id = ? ORDER BY id DESC').all(novelId, opts.chapterId)
    : db.prepare('SELECT * FROM review_confirmation WHERE novel_id = ? ORDER BY id DESC').all(novelId)) as Array<Record<string, unknown>>
  const hashes = new Map<number, string>()
  const confirmations = rows.map((r) => {
    const cid = Number(r.chapter_id)
    if (!hashes.has(cid)) hashes.set(cid, contentHashFor(db, novelId, cid))
    return mapConfirmation(r, hashes.get(cid)!)
  })
  return { ok: true, novelId, confirmations }
}

function loadFinding(db: DatabaseSync, novelId: number, findingId: number): FindingLite {
  const row = db.prepare('SELECT id, novel_id, chapter_id, module, code, message, quote, finding_id, stable_fact_key, status, disposition FROM review_finding WHERE id = ? AND novel_id = ?')
    .get(findingId, novelId) as FindingLite | undefined
  if (!row) throw bad('审读发现项不存在', 404)
  if (!row.chapter_id) throw bad('该发现项没有章节定位，无法人工确认')
  return row
}

export function resolveFindingConfirmation(
  db: DatabaseSync, novelId: number, findingId: number,
  input: { action: string; reason?: string; followUp?: string }
): { ok: boolean; confirmation: ConfirmationView; finding: ReturnType<typeof toFindingByRow> } {
  const action = String(input.action ?? '')
  if (!(CONFIRMATION_ACTIONS as readonly string[]).includes(action)) throw bad(`action 必须是 ${CONFIRMATION_ACTIONS.join('/')}`)
  const reason = String(input.reason ?? '').trim().slice(0, 500)
  if ((action === 'ignore' || action === 'waive') && reason.length < 2) throw bad('忽略/豁免必须填写理由（至少 2 字）')
  const row = loadFinding(db, novelId, findingId)
  const chapterId = Number(row.chapter_id)
  const { findingId: stableId } = ensureFindingIdentity(db, row)
  const hash = contentHashFor(db, novelId, chapterId)
  const followUp: FollowUp = action === 'apply' ? 'fixed' : 'skipped'
  const status = action === 'apply' ? 'confirmed' : action === 'ignore' ? 'ignored' : 'waived'
  const disposition = action === 'apply' ? 'fixed' : 'retained'
  db.exec('BEGIN')
  try {
    db.prepare(
      `INSERT INTO review_confirmation (novel_id, chapter_id, finding_id, action, origin, author_reopened, follow_up, reason, content_hash)
       VALUES (?, ?, ?, ?, 'author', 0, ?, ?, ?)
       ON CONFLICT(chapter_id, finding_id) DO UPDATE SET action = excluded.action, origin = 'author',
         author_reopened = 0, follow_up = excluded.follow_up, reason = excluded.reason,
         content_hash = excluded.content_hash, updated_at = datetime('now')`
    ).run(novelId, chapterId, stableId, action, followUp, reason, hash)
    db.prepare(
      `UPDATE review_finding SET status = ?, origin = 'author', author_reopened = 0, follow_up = ?, disposition = ?, reason = ?,
         finding_id = COALESCE(NULLIF(finding_id, ''), ?), updated_at = datetime('now') WHERE id = ?`
    ).run(status, followUp, disposition, reason, stableId, findingId)
    db.exec('COMMIT')
  } catch (err) { db.exec('ROLLBACK'); throw err }
  const cRow = db.prepare('SELECT * FROM review_confirmation WHERE chapter_id = ? AND finding_id = ?').get(chapterId, stableId) as Record<string, unknown>
  const fRow = db.prepare('SELECT * FROM review_finding WHERE id = ?').get(findingId) as Record<string, unknown>
  return { ok: true, confirmation: mapConfirmation(cRow, hash), finding: toFindingByRow(fRow) }
}

export function reopenFindingConfirmation(
  db: DatabaseSync, novelId: number, findingId: number,
  input: { reason?: string; followUp?: string } = {}
): { ok: boolean; confirmation: ConfirmationView; finding: ReturnType<typeof toFindingByRow> } {
  const row = loadFinding(db, novelId, findingId)
  const chapterId = Number(row.chapter_id)
  const { findingId: stableId } = ensureFindingIdentity(db, row)
  const existing = db.prepare('SELECT * FROM review_confirmation WHERE chapter_id = ? AND finding_id = ?').get(chapterId, stableId) as Record<string, unknown> | undefined
  if (!existing) throw bad('该发现项尚未确认/忽略/豁免，无需重开')
  const followUp = String(input.followUp ?? 'open')
  if (!(FOLLOW_UPS as readonly string[]).includes(followUp)) throw bad(`followUp 必须是 ${FOLLOW_UPS.join('/')}`)
  const reason = String(input.reason ?? '').trim().slice(0, 500)
  const hash = contentHashFor(db, novelId, chapterId)
  db.exec('BEGIN')
  try {
    db.prepare(
      `UPDATE review_confirmation SET author_reopened = 1, follow_up = ?, reason = CASE WHEN ? != '' THEN ? ELSE reason END,
         content_hash = ?, updated_at = datetime('now') WHERE chapter_id = ? AND finding_id = ?`
    ).run(followUp === 'open' ? 'open' : followUp, reason, reason, hash, chapterId, stableId)
    db.prepare(
      `UPDATE review_finding SET status = 'open', origin = 'author', author_reopened = 1, follow_up = ?, disposition = 'pending',
         reason = CASE WHEN ? != '' THEN ? ELSE reason END, updated_at = datetime('now') WHERE id = ?`
    ).run(followUp, reason, reason, findingId)
    db.exec('COMMIT')
  } catch (err) { db.exec('ROLLBACK'); throw err }
  const cRow = db.prepare('SELECT * FROM review_confirmation WHERE chapter_id = ? AND finding_id = ?').get(chapterId, stableId) as Record<string, unknown>
  const fRow = db.prepare('SELECT * FROM review_finding WHERE id = ?').get(findingId) as Record<string, unknown>
  return { ok: true, confirmation: mapConfirmation(cRow, hash), finding: toFindingByRow(fRow) }
}
