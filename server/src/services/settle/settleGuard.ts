import type { DatabaseSync } from 'node:sqlite'
import type { SettleCandidate, SettleRun } from './settleRunner.ts'
import { planChange, problem, textHash, type Input, type Change } from './settleChange.ts'
import { validateEvidenceQuote } from './evidence.ts'

export { textHash }

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    // SQLite 的 RAISE(ROLLBACK) 等错误会自行结束事务，避免二次回滚掩盖原错。
    if (db.isTransaction !== false) db.exec('ROLLBACK')
    throw error
  }
}

const digest = (value: unknown) => textHash(JSON.stringify(value))

export function assertSource(db: DatabaseSync, novelId: number, chapterId: number, content: string, source: unknown) {
  const current = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
  if (current?.content !== content || (source != null && source !== textHash(content))) {
    throw problem(409, '正文已修改或章节已删除，已停止本章提取，请重新提取')
  }
}

export function modelContext(db: DatabaseSync, novelId: number, chapterId: number, kind: string) {
  if (kind === 'world_fact') {
    return digest(db.prepare('SELECT id, name, aliases_json, description FROM world_entry WHERE novel_id = ? ORDER BY id').all(novelId))
  }
  if (kind === 'character_update' || kind === 'character_relation') {
    return digest(db.prepare('SELECT id, name, background, goal, weakness, personality FROM character WHERE novel_id = ? ORDER BY id').all(novelId))
  }
  return digest(db.prepare('SELECT title, summary FROM chapter WHERE novel_id = ? AND id = ?').get(novelId, chapterId))
}

interface Guard {
  source: string
  proposal: string
  identity?: string
  change?: string
  blocked?: string
}

function proposal(c: Input) {
  return digest([c.novelId, c.chapterId, c.kind, c.evidenceQuote, c.payload])
}

function snapshot(db: DatabaseSync, c: Input, content: string): Guard {
  const guard = { source: textHash(content), proposal: proposal(c) }
  try {
    const plan = planChange(db, c)
    return { ...guard, identity: digest(plan.identity), change: digest(plan) }
  } catch (error) {
    if (!(error instanceof Error && 'status' in error)) throw error
    return { ...guard, blocked: error.message }
  }
}

export function checkedChange(db: DatabaseSync, c: SettleCandidate): Change {
  const guard = c.result.guard as Guard | undefined
  if (!guard?.source) throw problem(409, '旧建议没有正文快照，请重新提取后再采纳')
  if (c.chapterId == null || c.evidenceChapterId !== c.chapterId) throw problem(409, '原章节已删除或引文来源不一致')
  const chapter = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(c.chapterId, c.novelId)
  const content = String(chapter?.content ?? '')
  if (!content || guard.source !== textHash(content)) throw problem(409, '提取后正文已修改，请重新提取')
  const evidence = validateEvidenceQuote(content, c.evidenceQuote)
  if (!evidence.ok || evidence.offset !== c.evidenceOffset || guard.proposal !== proposal(c)) {
    throw problem(409, '建议或引文已改变，请重新提取')
  }
  if (guard.blocked) throw problem(409, guard.blocked)
  const change = planChange(db, c)
  if (guard.identity !== digest(change.identity) || (change.operation !== 'unchanged' && guard.change !== digest(change))) {
    throw problem(409, '提取后目标资料已改变，请核对后重新提取')
  }
  return change
}

type Draft = Pick<SettleCandidate, 'kind' | 'op' | 'payload' | 'evidenceQuote' | 'confidence'>

// 调用方在事务内一并提交同一步的候选和任务进度，不能在网络等待期间持有写锁。
export function storeCandidateInTransaction(
  db: DatabaseSync, run: SettleRun, chapterId: number, content: string, c: Draft, offset: number, origin: 'local' | 'ai'
): boolean {
  const { novelId } = run
  assertSource(db, novelId, chapterId, content, undefined)
  const old = db.prepare(`SELECT * FROM settle_candidate
    WHERE novel_id = ? AND chapter_id = ? AND kind = ? AND evidence_quote = ?`).get(novelId, chapterId, c.kind, c.evidenceQuote)
  if (old && old.status !== 'pending') return false
  const guard = snapshot(db, { ...c, novelId, chapterId }, content)
  if (old) {
    let previous: { guard?: Guard; origin?: string } = {}
    try { previous = JSON.parse(String(old.result_json)) ?? {} } catch { /* 旧快照无法读取时允许重新提取 */ }
    const same = previous.guard?.source === guard.source
    // 同引文首条有效建议优先。改写文案不是刷新理由，旧目标或证据失效才需要替换。
    if (same && (previous.origin === origin || previous.origin === 'ai')) {
      let original: Input | undefined
      try {
        original = { novelId, chapterId, kind: c.kind, evidenceQuote: c.evidenceQuote, payload: JSON.parse(String(old.payload_json)) }
      } catch { /* 旧建议损坏时重新提取 */ }
      if (original?.payload && old.evidence_chapter_id === chapterId && old.evidence_offset === offset &&
        digest(previous.guard) === digest(snapshot(db, original, content)) && (!previous.guard?.blocked || guard.blocked)) return false
    }
    // 使用新的自增 id，旧窗口的确认请求不可能落到刷新后的建议。
    db.prepare("DELETE FROM settle_candidate WHERE id = ? AND novel_id = ? AND status = 'pending'").run(old.id, novelId)
  }
  db.prepare(`INSERT INTO settle_candidate
    (run_id, novel_id, chapter_id, kind, op, payload_json, evidence_quote, evidence_chapter_id, evidence_offset, confidence, status, result_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`).run(
    run.id, novelId, chapterId, c.kind, c.op, JSON.stringify(c.payload), c.evidenceQuote, chapterId, offset,
    c.confidence, JSON.stringify({ guard, origin })
  )
  return true
}
