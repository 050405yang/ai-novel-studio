/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/revision.ts —— 正文修订提案（不直接改正文）。
 *
 * P3 迁移：对应 DSH 「正文修订提案」语义——AI/人工给出的修订先成为章节版本链里的
 * 候选版本，用户确认（accept）时才应用到正文，应用前保留原稿快照。
 * 纪律：提案阶段只写 chapter_version，不碰 chapter.content；同理由/同内容拒绝。
 *
 * P0 修复（体检）：
 *  - accept 走 commitChapterSave（expectedContent 乐观锁 + 回执幂等），不再裸 UPDATE；
 *  - accept 同步更新 word_count（与 PATCH 保存同口径：汉字数）；
 *  - 已接受的提案不可重复 accept；listRevisions 不再列出已接受版本；
 *  - 业务错误带 status（400/404），由 apiErrorMiddleware 语义化映射。
 */
import type { DatabaseSync } from 'node:sqlite'
import { persistCandidateVersion, persistSnapshotVersion } from '../chapterGeneration/persistence'
import { readVersionWords } from '../versionWords'
import { commitChapterSave } from '../chapterSave'

export interface RevisionProposal {
  ok: true
  versionId: number
  chapterId: number
  note: string
}

export interface RevisionRow {
  versionId: number
  content: string
  note: string
  createdAt: string
  accepted: boolean
}

export interface AcceptRevisionResult {
  ok: true
  versionId: number
  content: string
  replayed: boolean
}

const NOTE_PREFIX = '修订提案'
const ACCEPTED_MARK = '【已接受】'

function httpError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status })
}

function countWords(content: string): number {
  return (content.match(/[\u4e00-\u9fff]/g) ?? []).length
}

function assertChapter(db: DatabaseSync, novelId: number, chapterId: number): { content: string } {
  const row = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string } | undefined
  if (!row) throw httpError(404, 'chapter not found')
  return row
}

/** 写入一条修订提案到版本链（不改正文）。 */
export function proposeRevision(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  input: { content: string; reason: string }
): RevisionProposal {
  const content = String(input?.content ?? '')
  const reason = String(input?.reason ?? '').trim()
  if (!content.trim()) throw httpError(400, '提案正文不能为空')
  if (!reason) throw httpError(400, '修订理由不能为空')
  const ch = assertChapter(db, novelId, chapterId)
  if (ch.content === content) throw httpError(400, '提案正文与当前正文相同，无需修订')
  const note = `${NOTE_PREFIX}：${reason}`
  // architecture-guard：chapter_version 的 INSERT 只允许 persistence.ts 与 versions 路由；
  // 提案走章节生成域的候选版本唯一入口 persistCandidateVersion（不触碰正文/状态）。
  const versionId = persistCandidateVersion(db, chapterId, content, note, 'unknown')
  return { ok: true, versionId, chapterId, note }
}

/** 列出本章待处理修订提案（`修订提案` 前缀且未标已接受）。 */
export function listRevisions(db: DatabaseSync, novelId: number, chapterId: number): RevisionRow[] {
  assertChapter(db, novelId, chapterId)
  const rows = db
    .prepare(
      `SELECT id, content, note, created_at AS createdAt FROM chapter_version
       WHERE chapter_id = ? AND note LIKE ? ORDER BY id DESC`
    )
    .all(chapterId, `${NOTE_PREFIX}%`) as unknown as Array<{ id: number; content: string; note: string; createdAt: string }>
  return rows
    .filter((r) => !r.note.includes(ACCEPTED_MARK))
    .map((r) => ({ versionId: r.id, content: r.content, note: r.note, createdAt: r.createdAt, accepted: false }))
}

/**
 * 接受提案：先存接受前快照，再把提案内容写入正文。
 * 走 commitChapterSave（expectedContent 乐观锁 + operationId 回执）保证与 PATCH 保存同语义；
 * 同事务内更新 word_count（汉字数，与 PATCH 口径一致）；提案版本打「已接受」标记防重放。
 */
export function acceptRevision(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  versionId: number,
  input?: { expectedContent?: string; operationId?: string }
): AcceptRevisionResult {
  const v = db
    .prepare('SELECT id, content, note FROM chapter_version WHERE id = ? AND chapter_id = ?')
    .get(versionId, chapterId) as { id: number; content: string; note: string } | undefined
  if (!v || !v.note.startsWith(NOTE_PREFIX)) throw httpError(404, 'revision not found')
  if (v.note.includes(ACCEPTED_MARK)) throw httpError(409, '该修订提案已接受，不能重复接受')
  if (!v.content.trim()) throw httpError(400, '提案正文为空，不能接受')

  const ch = assertChapter(db, novelId, chapterId)
  const protocol = {
    expectedContent: input?.expectedContent ?? ch.content,
    operationId: input?.operationId ?? `revision-accept-${versionId}-${Date.now()}`,
  }
  const words = countWords(v.content)
  const result = commitChapterSave(
    db,
    novelId,
    chapterId,
    protocol,
    { kind: 'revision-accept', versionId, ...protocol },
    () => {
      const current = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string }
      // 接受前快照同样走唯一入口（architecture-guard 约定）
      if (current.content.trim()) persistSnapshotVersion(db, chapterId, current.content, '接受提案前快照', 'candidate')
      const counts = readVersionWords(db, chapterId, versionId, v.content)
      db.prepare("UPDATE chapter SET content = ?, word_count = ?, ai_words = ?, human_words = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ?").run(
        v.content, words, counts.ai, counts.human, chapterId, novelId
      )
      db.prepare('UPDATE chapter_version SET note = ? WHERE id = ?').run(`${v.note}${ACCEPTED_MARK}`, versionId)
    }
  )
  return { ok: true, versionId: v.id, content: v.content, replayed: result.replayed }
}
