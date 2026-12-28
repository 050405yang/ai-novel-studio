// 战役六（D175）：章节目标冻结 + 必现/必避/线索到期判定（clean-room 自写）
// 机制参考：Pagekin shared/chapter-goal-review.ts:5-120（GPL-3.0，仅「冻结目标 + 必现标记 + 反向判定 + 逐字证据」思路，未复制代码/文案）
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { matchQuote, sectionRefFor } from '../consistency/quoteMatch.ts'
import { makeFindingId, makeStableFactKey } from './identity.ts'
import { deriveVerdict } from './rubric.ts'
import { listReviewRounds } from '../consistency/reviewFindings.ts'
import { checkGoalWithLlmWithDeps, mergeGoalCheckResults } from './goalCheckLlm.ts'
import { getPromptTemplate } from '../../prompts/promptAsset.ts'
import { CAMPAIGN7_PROMPT_SEEDS } from '../../prompts/seedAssets.ts'
import { callLlmJson } from '../jsonSafe.ts'

export interface GoalMarker { chapterNo: number; text: string; raw: string }
export interface GoalKeyEvent { text: string; quote?: string }
export interface GoalClueDeadline { content: string; dueChapter: number }
export interface GoalSnapshotData {
  chapterNo: number
  title: string
  keyEvents: GoalKeyEvent[]
  markers: GoalMarker[]
  mustAvoid: string[]
  clueDeadlines: GoalClueDeadline[]
}
export interface GoalFindingDraft {
  module: string
  code: string
  severity: 'block' | 'warn' | 'info'
  message: string
  quote: string
  fixHint: string
  evidenceMissing: boolean
  findingId: string
  stableFactKey: string
  sectionRef: string
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return (v ?? fallback) as T
  } catch { return fallback }
}
function asStrings(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => typeof x === 'string' ? x.trim() : (x && typeof x === 'object' ? String((x as Record<string, unknown>).text ?? (x as Record<string, unknown>).content ?? '').trim() : '')).filter((s) => s.length > 0)
}
function chapterNoOf(db: DatabaseSync, novelId: number, chapterId: number): number {
  const rows = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ id: number }>
  const idx = rows.findIndex((r) => Number(r.id) === Number(chapterId))
  return idx >= 0 ? idx + 1 : 1
}

export function extractGoalMarkers(texts: string[], chapterNo: number): GoalMarker[] {
  const out: GoalMarker[] = []
  const re = /【\s*第\s*(\d+)\s*章必现\s*】\s*[:：]?\s*([^；;\n。]+)/g
  for (const text of texts) {
    const s = String(text ?? '')
    let m: RegExpExecArray | null
    while ((m = re.exec(s)) !== null) {
      const no = Number(m[1])
      const body = String(m[2] ?? '').trim()
      if (!Number.isFinite(no) || no !== chapterNo || !body) continue
      const raw = m[0]
      if (out.some((x) => x.raw === raw)) continue
      out.push({ chapterNo: no, text: body, raw })
    }
  }
  return out
}

export function collectGoalInputs(db: DatabaseSync, novelId: number, chapterId: number): GoalSnapshotData {
  const ch = db.prepare('SELECT title, summary, goal_json FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
    | { title: string; summary: string; goal_json: string } | undefined
  if (!ch) throw Object.assign(new Error('章节不存在'), { status: 404 })
  const chapterNo = chapterNoOf(db, novelId, chapterId)
  const goal = parseJson<Record<string, unknown>>(ch.goal_json, {})
  const outline = db.prepare('SELECT locator_json, units_json FROM chapter_outline WHERE chapter_id = ?').get(chapterId) as
    | { locator_json: string; units_json: string } | undefined
  const locator = parseJson<Record<string, unknown>>(outline?.locator_json, {})
  const units = parseJson<unknown[]>(outline?.units_json, [])
  const unitTexts: string[] = []
  for (const u of Array.isArray(units) ? units : []) {
    if (u && typeof u === 'object') for (const v of Object.values(u as Record<string, unknown>)) unitTexts.push(String(v ?? ''))
  }
  const textsForMarkers = [String(ch.summary ?? ''), ...Object.values(locator).map(String), ...unitTexts]
  const markers = extractGoalMarkers(textsForMarkers, chapterNo)

  const keyEvents: GoalKeyEvent[] = []
  for (const raw of [...(Array.isArray(goal.keyEvents) ? goal.keyEvents : []), ...(Array.isArray(goal.mustInclude) ? goal.mustInclude : []), ...(Array.isArray(goal.mustAppear) ? goal.mustAppear : [])]) {
    if (typeof raw === 'string' && raw.trim()) keyEvents.push({ text: raw.trim() })
    else if (raw && typeof raw === 'object') {
      const o = raw as Record<string, unknown>
      const text = String(o.text ?? o.event ?? o.desc ?? '').trim()
      if (text) keyEvents.push({ text, ...(typeof o.quote === 'string' && o.quote.trim() ? { quote: o.quote.trim() } : {}) })
    }
  }

  const mustAvoidSet = new Set<string>()
  for (const s of [...asStrings(goal.mustAvoid), ...asStrings(goal.forbid), ...asStrings(goal.forbidden)]) mustAvoidSet.add(s)
  const novelRow = db.prepare('SELECT constraints_json FROM novel WHERE id = ?').get(novelId) as { constraints_json?: string } | undefined
  const cons = parseJson<unknown[]>(novelRow?.constraints_json, [])
  for (const c of Array.isArray(cons) ? cons : []) {
    if (!c || typeof c !== 'object') continue
    const o = c as Record<string, unknown>
    if (o.enabled === false) continue
    const kw = String(o.keyword ?? '').trim()
    if (kw && String(o.mode ?? '') === 'forbid') mustAvoidSet.add(kw)
  }
  const taboo = db.prepare("SELECT body FROM contract_part WHERE novel_id = ? AND key = 'taboos'").get(novelId) as { body?: string } | undefined
  for (const seg of String(taboo?.body ?? '').split(/[；;。\n]+/)) {
    const s = seg.replace(/^[-*·\d.、\s]+/, '').trim()
    if (s.length >= 2) mustAvoidSet.add(s)
  }

  const clueDeadlines: GoalClueDeadline[] = []
  for (const raw of [...(Array.isArray(goal.clueDeadlines) ? goal.clueDeadlines : []), ...(Array.isArray(goal.deadlines) ? goal.deadlines : [])]) {
    if (!raw || typeof raw !== 'object') continue
    const o = raw as Record<string, unknown>
    const content = String(o.content ?? o.text ?? o.title ?? '').trim()
    const due = Number(o.dueChapter ?? o.due ?? o.deadline ?? NaN)
    if (content && Number.isFinite(due) && due > 0) clueDeadlines.push({ content, dueChapter: Math.floor(due) })
  }

  return {
    chapterNo, title: String(ch.title ?? ''), keyEvents, markers,
    mustAvoid: [...mustAvoidSet].slice(0, 80), clueDeadlines
  }
}

// APPEND_GOAL

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export interface GoalSnapshotRow {
  chapterId: number
  chapterNo: number
  snapshot: GoalSnapshotData
  contentHash: string
  snapshotHash: string
  stale: boolean
  updatedAt: string
}

export function getGoalSnapshot(db: DatabaseSync, novelId: number, chapterId: number): GoalSnapshotRow | null {
  const row = db.prepare('SELECT * FROM chapter_goal_snapshot WHERE novel_id = ? AND chapter_id = ?').get(novelId, chapterId) as
    | { chapter_no: number; snapshot_json: string; content_hash: string; snapshot_hash: string; updated_at: string } | undefined
  if (!row) return null
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
  const currentHash = sha(String(ch?.content ?? ''))
  return {
    chapterId, chapterNo: Number(row.chapter_no ?? 1),
    snapshot: parseJson<GoalSnapshotData>(row.snapshot_json, { chapterNo: Number(row.chapter_no ?? 1), title: '', keyEvents: [], markers: [], mustAvoid: [], clueDeadlines: [] }),
    contentHash: row.content_hash, snapshotHash: row.snapshot_hash,
    stale: currentHash !== row.content_hash, updatedAt: String(row.updated_at ?? '')
  }
}

export function freezeChapterGoal(
  db: DatabaseSync, novelId: number, chapterId: number
): { ok: boolean; snapshot: GoalSnapshotRow; changed: boolean; previousContentHash: string } {
  const data = collectGoalInputs(db, novelId, chapterId)
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
  const contentHash = sha(String(ch?.content ?? ''))
  const snapshotHash = sha(JSON.stringify(data)).slice(0, 16)
  const prev = db.prepare('SELECT content_hash, snapshot_hash FROM chapter_goal_snapshot WHERE chapter_id = ?').get(chapterId) as
    | { content_hash: string; snapshot_hash: string } | undefined
  db.prepare(
    `INSERT INTO chapter_goal_snapshot (novel_id, chapter_id, chapter_no, snapshot_json, content_hash, snapshot_hash, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(chapter_id) DO UPDATE SET chapter_no = excluded.chapter_no, snapshot_json = excluded.snapshot_json,
       content_hash = excluded.content_hash, snapshot_hash = excluded.snapshot_hash, updated_at = datetime('now')`
  ).run(novelId, chapterId, data.chapterNo, JSON.stringify(data), contentHash, snapshotHash)
  const snapshot = getGoalSnapshot(db, novelId, chapterId)!
  return {
    ok: true, snapshot, changed: Boolean(prev && (prev.content_hash !== contentHash || prev.snapshot_hash !== snapshotHash)),
    previousContentHash: String(prev?.content_hash ?? '')
  }
}

function mkFinding(chapterId: number, code: string, severity: GoalFindingDraft['severity'], message: string, quote: string, fixHint: string, evidenceMissing: boolean, sectionRef = ''): GoalFindingDraft {
  const stableFactKey = makeStableFactKey('goal', code, quote || message)
  return {
    module: 'goal', code, severity, message, quote, fixHint, evidenceMissing,
    findingId: makeFindingId(chapterId, stableFactKey), stableFactKey,
    sectionRef: sectionRef || (quote ? '' : `para-1@0`)
  }
}

export function checkGoalAgainstContent(_db: DatabaseSync, _novelId: number, chapterId: number, snapshot: GoalSnapshotData, content: string): GoalFindingDraft[] {
  const out: GoalFindingDraft[] = []
  const text = String(content ?? '')
  const sectionRef = (quote: string): string => quote ? sectionRefFor(text, quote) || 'para-1@0' : 'para-1@0'
  for (const mk of snapshot.markers) {
    const hit = matchQuote(text, mk.text)
    if (hit.ok) continue
    out.push(mkFinding(chapterId, 'GOAL_MUST_APPEAR_MISSING', 'block',
      `第 ${mk.chapterNo} 章必现项未在正文兑现：「${mk.text}」（未找到逐字证据）`,
      '', `补写必现内容「${mk.text}」，或调整细纲/标记后重新冻结审读`, true))
  }
  if (snapshot.markers.length === 0) {
    for (const ev of snapshot.keyEvents) {
      const target = ev.quote || ev.text
      const hit = matchQuote(text, target)
      if (hit.ok) continue
      out.push(mkFinding(chapterId, 'GOAL_KEY_EVENT_MISSING', 'warn',
        `细纲关键事件未检出正文证据：「${ev.text}」（未找到逐字证据）`,
        '', `补写该事件的具体动作/对话，或在细纲与正文之间二选一改齐`, true))
    }
  }
  for (const term of snapshot.mustAvoid) {
    const hit = matchQuote(text, term)
    if (!hit.ok || hit.index === undefined || hit.length === undefined) continue
    const from = Math.max(0, hit.index - 12)
    const to = Math.min(text.length, hit.index + hit.length + 12)
    const quote = text.slice(from, to)
    out.push(mkFinding(chapterId, 'GOAL_MUST_AVOID_HIT', 'block',
      `命中禁止项「${term}」：${quote}`, quote,
      `改写命中「${term}」的句子，保留情节功能但移除该项`, false, sectionRef(quote)))
  }
  for (const clue of snapshot.clueDeadlines) {
    if (clue.dueChapter > snapshot.chapterNo) continue
    if (matchQuote(text, clue.content).ok) continue
    out.push(mkFinding(chapterId, 'GOAL_CLUE_OVERDUE', 'warn',
      `线索「${clue.content}」应于第 ${clue.dueChapter} 章前回收，第 ${snapshot.chapterNo} 章未检出回收证据`,
      '', '本章补回收动作/对话，或调整线索到期章并重新冻结', true))
  }
  const seen = new Set<string>()
  return out.filter((f) => {
    if (seen.has(f.stableFactKey)) return false
    seen.add(f.stableFactKey)
    return true
  })
}

export async function runChapterGoalCheck(
  db: DatabaseSync, novelId: number, chapterId: number, opts: { persist?: boolean; useLlm?: boolean } = {}
): Promise<{ ok: boolean; frozen: boolean; stalePrevious: boolean; snapshot: GoalSnapshotRow; findings: GoalFindingDraft[]; round: ReturnType<typeof listReviewRounds>['rounds'][number] | null }> {
  const prevSnap = getGoalSnapshot(db, novelId, chapterId)
  const stalePrevious = Boolean(prevSnap && prevSnap.stale)
  const fz = freezeChapterGoal(db, novelId, chapterId)
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
  const content = String(ch?.content ?? '')
  let findings = checkGoalAgainstContent(db, novelId, chapterId, fz.snapshot.snapshot, content)
  let llmDegraded = false
  if (opts.useLlm === true) {
    const deps = {
      getTemplate: (taskType: string) => getPromptTemplate(db, taskType, CAMPAIGN7_PROMPT_SEEDS[taskType] ?? ''),
      callJson: (messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>, ctx: { taskType?: string; label?: string }) =>
        callLlmJson(db, 'review', { novelId, messages }, (o) => o, ctx.label || 'review-goal-freeze')
    }
    const r = await checkGoalWithLlmWithDeps(deps, { snapshot: fz.snapshot.snapshot, content })
    if (r.degraded) llmDegraded = true
    else findings = mergeGoalCheckResults(findings, r.items, chapterId, content)
  }
  let round: ReturnType<typeof listReviewRounds>['rounds'][number] | null = null
  if (opts.persist !== false) {
    const fp = sha(`goal:${novelId}:${fz.snapshot.contentHash}`).slice(0, 16)
    const insRound = db.prepare(`INSERT INTO review_round (novel_id, chapter_id, chapter_no, fingerprint, strict, status, counts_json) VALUES (?, ?, ?, ?, 0, 'open', '{}')`)
      .run(novelId, chapterId, fz.snapshot.chapterNo, fp)
    const roundId = Number(insRound.lastInsertRowid)
    const ins = db.prepare(
      `INSERT INTO review_finding (round_id, novel_id, chapter_id, chapter_no, module, code, severity, blocking, message, quote, fix_hint,
        identity, fingerprint, disposition, reason, inherited, source, uncertainty, suggested_return, material_version, completeness,
        finding_id, stable_fact_key, section_ref, status, origin, author_reopened, follow_up)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', 0, 'goal_freeze', ?, 'revision', ?, 'full', ?, ?, ?, 'open', 'ai', 0, '')`
    )
    db.exec('BEGIN')
    try {
      for (const f of findings) {
        const identity = sha([f.module, f.code, f.quote || f.message].join('\u001f')).slice(0, 24)
        ins.run(roundId, novelId, chapterId, fz.snapshot.chapterNo, f.module, f.code, f.severity, f.severity === 'block' ? 1 : 0,
          f.message, f.quote, f.fixHint, identity, fp,
          f.evidenceMissing ? '正文未检出逐字证据（evidence_missing）' : '', fz.snapshot.snapshotHash.slice(0, 12), f.findingId, f.stableFactKey, f.sectionRef)
      }
      const counts: Record<string, number> = { total: findings.length, block: 0, warn: 0, info: 0, blocking: 0, inherited: 0 }
      for (const f of findings) counts[f.severity] = (counts[f.severity] ?? 0) + 1
      const verdict = deriveVerdict(findings)
      db.prepare("UPDATE review_round SET counts_json = ?, updated_at = datetime('now') WHERE id = ?").run(
        JSON.stringify({ ...counts, modules: ['goal'], verdict }), roundId
      )
      db.exec('COMMIT')
    } catch (err) { db.exec('ROLLBACK'); throw err }
    round = listReviewRounds(db, novelId, { chapterId, limit: 1 }).rounds[0] ?? null
  }
  return { ok: true, frozen: true, stalePrevious, snapshot: fz.snapshot, findings, round, ...(opts.useLlm === true ? { degraded: llmDegraded } : {}) }
}
