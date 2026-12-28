import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { diffLines } from '../diff.ts'
import { applyPolishBatch } from '../polish/rules.ts'
import { persistSnapshotVersion } from '../chapterGeneration/persistence.ts'

// 战役三（D169）：Finding 改稿提案（确定性替换 → 预览 diff → 采纳写正文 + 快照 + 标记 Finding 已改）
export interface ProposalRow {
  id: number
  novelId: number
  chapterId: number
  findingId: number | null
  quote: string
  beforeText: string
  afterText: string
  hint: string
  status: string
  note: string
  createdAt: string
  decidedAt: string | null
}

function err(status: number, message: string): Error {
  return Object.assign(new Error(message), { status })
}
// v42 的 note 在处置时才写入作者可见的说明。待定期间用它保留整章底稿摘要，跨重启也能识别过期提案。
const BASE_PREFIX = 'review-base:sha256:'
function baseNote(text: string): string {
  return BASE_PREFIX + createHash('sha256').update(text).digest('hex')
}
function uniqueOffset(content: string, quote: string, status: number): number {
  if (!quote.trim()) throw err(status, '缺少可定位的原文，请重新生成提案')
  const idx = content.indexOf(quote)
  if (idx < 0) throw err(status, '原文片段已变化，请重新审读或生成提案')
  if (content.indexOf(quote, idx + 1) >= 0) throw err(409, '本章有多处相同原文，请补全上下文后重新生成提案')
  return idx
}
function mapProposal(r: Record<string, unknown>): ProposalRow {
  return {
    id: Number(r.id), novelId: Number(r.novel_id), chapterId: Number(r.chapter_id),
    findingId: r.finding_id == null ? null : Number(r.finding_id),
    quote: String(r.quote ?? ''), beforeText: String(r.before_text ?? ''), afterText: String(r.after_text ?? ''),
    hint: String(r.hint ?? ''), status: String(r.status ?? 'open'),
    note: r.status === 'open' && String(r.note).startsWith(BASE_PREFIX) ? '' : String(r.note ?? ''),
    createdAt: String(r.created_at ?? ''), decidedAt: r.decided_at == null ? null : String(r.decided_at)
  }
}

/** 基于 quote 的确定性替换（先跑确定性窄规则；纯字数问题需续写/填写替换文本） */
export function suggestReplacement(quote: string, code = ''): { text: string; reason: string } | null {
  let cur = quote
  const rules: Array<[string, () => string]> = []
  const expr = applyPolishBatch(cur, 'expression')
  if (expr.text !== cur) { cur = expr.text; rules.push(['表达清理', () => cur]) }
  const rhythm = applyPolishBatch(cur, 'rhythm')
  if (rhythm.text !== cur) { cur = rhythm.text; rules.push(['节奏规范', () => cur]) }
  const plat = applyPolishBatch(cur, 'platform')
  if (plat.text !== cur) { cur = plat.text; rules.push(['平台格式', () => cur]) }
  if (code === 'PLACEHOLDER_LEFT') {
    const removed = cur.replace(/\[待[^\]]{0,24}\]|（(?:暂名|待补充|待定|待补)）|\{(?:占位|待[^{}\n]{0,12})\}|【待[^】]{0,24}】/g, '')
    if (removed !== cur) { cur = removed; rules.push(['删除占位符', () => cur]) }
  }
  if (cur === quote) return null
  return { text: cur, reason: rules.map((r) => r[0]).join('+') }
}

export function createProposal(
  db: DatabaseSync,
  novelId: number,
  input: { chapterId: number; findingId?: number | null; quote?: string; replacement?: string; hint?: string; expectedContent?: string }
): ProposalRow {
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(input.chapterId, novelId) as { content: string } | undefined
  if (!ch) throw err(404, '章节不存在')
  if (input.expectedContent !== undefined && ch.content !== input.expectedContent) throw err(409, '正文已变化，请重新扫描')
  let finding: { chapter_id: number | null; quote: string; code: string } | undefined
  if (input.findingId != null) {
    finding = db.prepare('SELECT chapter_id, quote, code FROM review_finding WHERE id = ? AND novel_id = ?').get(input.findingId, novelId) as typeof finding
    if (!finding) throw err(404, '审读发现项不存在')
    if (finding.chapter_id != null && finding.chapter_id !== input.chapterId) throw err(409, '审读发现项与当前章节不匹配')
  }
  const quote = String(input.quote ?? finding?.quote ?? '').trim()
  if (!quote) throw err(400, '该发现项缺少原文定位（quote），请填写 quote 或替换文本')
  const idx = uniqueOffset(ch.content, quote, 400)
  let replacement = input.replacement
  let reason = '作者填写替换文本'
  if (replacement === undefined) {
    if (/^(LENGTH_|chars-)/.test(finding?.code ?? '')) {
      throw err(400, '字数不足/超限类问题需扩写或精简正文，请填写替换文本或使用润色/续写功能')
    }
    const sug = suggestReplacement(quote, finding?.code ?? '')
    if (!sug) throw err(400, '该片段无确定性窄规则可改，请填写替换文本或使用 AI 润色')
    replacement = sug.text
    reason = sug.reason
  }
  if (replacement === quote) throw err(400, '替换文本与原片段相同')
  if (!(ch.content.slice(0, idx) + replacement + ch.content.slice(idx + quote.length)).trim()) throw err(400, '采纳后正文为空，已停止生成提案')
  const rid = db.prepare(
    `INSERT INTO review_proposal (novel_id, chapter_id, finding_id, quote, before_text, after_text, hint, status, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`
  ).run(novelId, input.chapterId, input.findingId ?? null, quote, quote, replacement, String(input.hint ?? reason).slice(0, 300), baseNote(ch.content))
  return mapProposal(db.prepare('SELECT * FROM review_proposal WHERE id = ?').get(Number(rid.lastInsertRowid)) as Record<string, unknown>)
}

export function listProposals(db: DatabaseSync, novelId: number, opts: { chapterId?: number; findingId?: number; status?: string } = {}): ProposalRow[] {
  const sets = ['novel_id = ?']
  const params: Array<string | number> = [novelId]
  if (opts.chapterId !== undefined) { sets.push('chapter_id = ?'); params.push(opts.chapterId) }
  if (opts.findingId !== undefined) { sets.push('finding_id = ?'); params.push(opts.findingId) }
  if (opts.status) { sets.push('status = ?'); params.push(opts.status) }
  const rows = db.prepare(`SELECT * FROM review_proposal WHERE ${sets.join(' AND ')} ORDER BY id DESC LIMIT 100`).all(...params) as Array<Record<string, unknown>>
  return rows.map(mapProposal)
}

export function getProposalDiff(db: DatabaseSync, novelId: number, id: number): { proposal: ProposalRow; diff: ReturnType<typeof diffLines> } {
  const row = db.prepare('SELECT * FROM review_proposal WHERE id = ? AND novel_id = ?').get(id, novelId) as Record<string, unknown> | undefined
  if (!row) throw err(404, '改稿提案不存在')
  const p = mapProposal(row)
  return { proposal: p, diff: diffLines(p.beforeText, p.afterText) }
}

export function adoptProposal(
  db: DatabaseSync, novelId: number, id: number, input: { chapterId?: number; expectedContent?: string } = {}
): { ok: boolean; proposal: ProposalRow; content: string; wordCount: number; versionId: number } {
  db.exec('BEGIN IMMEDIATE')
  try {
    const row = db.prepare('SELECT * FROM review_proposal WHERE id = ? AND novel_id = ?').get(id, novelId) as Record<string, unknown> | undefined
    if (!row) throw err(404, '改稿提案不存在')
    const p = mapProposal(row)
    if (p.status !== 'open') throw err(409, `提案已处置（${p.status}）`)
    if (input.chapterId != null && p.chapterId !== input.chapterId) throw err(409, '提案与当前章节不匹配')
    const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(p.chapterId, novelId) as { content: string } | undefined
    if (!ch) throw err(404, '章节不存在')
    const idx = uniqueOffset(ch.content, p.quote, 409)
    if (p.quote !== p.beforeText || (input.expectedContent !== undefined && ch.content !== input.expectedContent) ||
        (String(row.note).startsWith(BASE_PREFIX) && row.note !== baseNote(ch.content))) {
      throw err(409, '正文已变化，提案失效，请重新生成')
    }
    const next = ch.content.slice(0, idx) + p.afterText + ch.content.slice(idx + p.quote.length)
    if (!next.trim() || next === ch.content) throw err(409, '提案会清空正文或没有改动，已停止采纳')
    const wordCount = (next.match(/[\u4e00-\u9fff]/g) ?? []).length
    const versionId = persistSnapshotVersion(db, p.chapterId, ch.content, '改稿提案采纳前快照')
    db.prepare("UPDATE chapter SET content = ?, word_count = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ?").run(next, wordCount, p.chapterId, novelId)
    db.prepare("UPDATE review_proposal SET status = 'adopted', decided_at = datetime('now'), note = ? WHERE id = ?").run(`已采纳（${p.hint}）`, id)
    if (p.findingId != null) {
      const updated = db.prepare("UPDATE review_finding SET disposition = 'fixed', reason = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ? AND (chapter_id IS NULL OR chapter_id = ?)").run('改稿提案已采纳', p.findingId, novelId, p.chapterId)
      if (!updated.changes) throw err(409, '审读发现项与提案章节不匹配')
    }
    const updated = mapProposal(db.prepare('SELECT * FROM review_proposal WHERE id = ?').get(id) as Record<string, unknown>)
    db.exec('COMMIT')
    return { ok: true, proposal: updated, content: next, wordCount, versionId }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function rejectProposal(db: DatabaseSync, novelId: number, id: number, note = ''): { ok: boolean; proposal: ProposalRow } {
  const row = db.prepare('SELECT status FROM review_proposal WHERE id = ? AND novel_id = ?').get(id, novelId) as { status: string } | undefined
  if (!row) throw err(404, '改稿提案不存在')
  if (row.status !== 'open') throw err(409, `提案已处置（${row.status}）`)
  const result = db.prepare("UPDATE review_proposal SET status = 'rejected', decided_at = datetime('now'), note = ? WHERE id = ? AND novel_id = ? AND status = 'open'").run(String(note).slice(0, 300) || '作者拒绝', id, novelId)
  if (!result.changes) throw err(409, '提案已处置')
  return { ok: true, proposal: mapProposal(db.prepare('SELECT * FROM review_proposal WHERE id = ?').get(id) as Record<string, unknown>) }
}
