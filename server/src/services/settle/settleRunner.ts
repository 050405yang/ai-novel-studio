import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { SETTLE_KINDS, extractCandidatesDeterministic, type ExtractedCandidate } from './extract.ts'
import { extractChapterSummaryWithLlm, extractSettleKindWithLlm } from './extractLlm.ts'
import { validateEvidenceQuote } from './evidence.ts'
import { modelKinds, selectChapters, type SettleOptions } from './settleScope.ts'
import { storeCandidateInTransaction, transaction, textHash, assertSource, modelContext } from './settleGuard.ts'

// 战役二（D168）：settle 运行器（幂等任务表 + 异步处理 + 重启续跑 + 逐字证据拒收 + 去重）
export const SETTLE_STATUSES = ['pending', 'adopted', 'rejected', 'merged'] as const

export const candidateSchema = z.object({
  kind: z.enum(SETTLE_KINDS),
  op: z.enum(['add', 'update']).default('add'),
  payload: z.record(z.string(), z.unknown()),
  evidenceQuote: z.string().min(1).max(300),
  confidence: z.number().min(0).max(1).default(0.5)
})

export interface SettleRun {
  id: number
  novelId: number
  scope: Record<string, unknown>
  status: string
  progress: Record<string, unknown>
  total: number
  done: number
  createdAt: string
  updatedAt: string
}

export interface SettleCandidate {
  id: number
  runId: number | null
  novelId: number
  chapterId: number | null
  kind: string
  op: string
  payload: Record<string, unknown>
  evidenceQuote: string
  evidenceChapterId: number | null
  evidenceOffset: number
  confidence: number
  status: string
  decidedAt: string | null
  decisionNote: string
  targetType: string
  targetId: number | null
  result: Record<string, unknown>
  createdAt: string
}

function parseObj(v: unknown): Record<string, unknown> {
  try {
    const x = typeof v === 'string' ? JSON.parse(v) : v
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function mapRun(r: Record<string, unknown>): SettleRun {
  return {
    id: Number(r.id), novelId: Number(r.novel_id), scope: parseObj(r.scope_json), status: String(r.status),
    progress: parseObj(r.progress_json), total: Number(r.total ?? 0), done: Number(r.done ?? 0),
    createdAt: String(r.created_at ?? ''), updatedAt: String(r.updated_at ?? '')
  }
}

export function mapCandidate(r: Record<string, unknown>): SettleCandidate {
  return {
    id: Number(r.id), runId: r.run_id == null ? null : Number(r.run_id), novelId: Number(r.novel_id),
    chapterId: r.chapter_id == null ? null : Number(r.chapter_id), kind: String(r.kind), op: String(r.op ?? 'add'),
    payload: parseObj(r.payload_json), evidenceQuote: String(r.evidence_quote ?? ''),
    evidenceChapterId: r.evidence_chapter_id == null ? null : Number(r.evidence_chapter_id),
    evidenceOffset: Number(r.evidence_offset ?? -1), confidence: Number(r.confidence ?? 0.5),
    status: String(r.status ?? 'pending'), decidedAt: r.decided_at == null ? null : String(r.decided_at),
    decisionNote: String(r.decision_note ?? ''), targetType: String(r.target_type ?? ''),
    targetId: r.target_id == null ? null : Number(r.target_id), result: parseObj(r.result_json),
    createdAt: String(r.created_at ?? '')
  }
}

export function getSettleRun(db: DatabaseSync, novelId: number, runId: number): SettleRun {
  const row = db.prepare('SELECT * FROM settle_run WHERE id = ? AND novel_id = ?').get(runId, novelId) as Record<string, unknown> | undefined
  if (!row) throw Object.assign(new Error('沉淀任务不存在'), { status: 404 })
  return mapRun(row)
}

export function listSettleRuns(db: DatabaseSync, novelId: number, limit = 20): SettleRun[] {
  const rows = db.prepare(`SELECT * FROM settle_run WHERE novel_id = ?
    ORDER BY CASE WHEN status IN ('queued','running') THEN
      CASE WHEN json_valid(scope_json) AND json_extract(scope_json,'$.llm') = 1 THEN 0 ELSE 1 END
      ELSE 2 END, id DESC LIMIT ?`).all(novelId, limit) as Array<Record<string, unknown>>
  return rows.map(mapRun)
}

export function listCandidates(
  db: DatabaseSync,
  novelId: number,
  opts: { status?: string; chapterId?: number; runId?: number; kind?: string } = {}
): SettleCandidate[] {
  const sets = ['novel_id = ?']
  const params: Array<string | number> = [novelId]
  if (opts.status) { sets.push('status = ?'); params.push(opts.status) }
  if (opts.chapterId !== undefined) { sets.push('chapter_id = ?'); params.push(opts.chapterId) }
  if (opts.runId !== undefined) { sets.push('run_id = ?'); params.push(opts.runId) }
  if (opts.kind) { sets.push('kind = ?'); params.push(opts.kind) }
  const rows = db.prepare(`SELECT * FROM settle_candidate WHERE ${sets.join(' AND ')} ORDER BY id`).all(...params) as Array<Record<string, unknown>>
  return rows.map(mapCandidate)
}

/** 创建沉淀任务并异步处理（禁止在 API 内同步跑整条链路） */
export function createSettleRun(
  db: DatabaseSync,
  novelId: number,
  opts: SettleOptions = {},
  schedule: boolean = true
): SettleRun {
  const novel = db.prepare('SELECT id FROM novel WHERE id = ?').get(novelId)
  if (!novel) throw Object.assign(new Error('novel not found'), { status: 404 })
  const rows = db.prepare("SELECT id, content FROM chapter WHERE novel_id = ? ORDER BY id").all(novelId) as Array<{ id: number; content: string }>
  const scope = selectChapters(opts, rows)
  const selected = new Set(scope.chapterIds)
  const sources = scope.llm ? Object.fromEntries(rows.filter(r => selected.has(r.id)).map(r => [r.id, textHash(r.content)])) : undefined
  // 旧接口仍支持按章序提取。工作台确认的任务只允许显式章号、正文版本、类别和预估数量完全一致。
  const confirmed = opts.confirmation
  if (confirmed) {
    const kinds = scope.llmKinds ?? []
    if (!opts.chapterIds || !sources || Object.keys(confirmed.sources).length !== selected.size
      || scope.chapterIds.some(id => sources[id] !== confirmed.sources[id])
      || kinds.length !== confirmed.llmKinds.length || kinds.some(kind => !confirmed.llmKinds.includes(kind))
      || selected.size * kinds.length !== confirmed.requests) {
      throw Object.assign(new Error('正文或提取范围已变化，请重新核对章节、类别和预计次数'), { status: 409 })
    }
  }
  const r = db.prepare(
    // 条件插入将同书 AI 防重和建任务合并在同一写操作内，本地自动提取不受影响。
    `INSERT INTO settle_run (novel_id, scope_json, status, progress_json, total, done)
     SELECT ?, ?, 'queued', ?, ?, 0 WHERE ? = 0 OR NOT EXISTS (
       SELECT 1 FROM settle_run WHERE novel_id = ? AND status IN ('queued','running')
         AND json_valid(scope_json) AND json_extract(scope_json,'$.llm') = 1
     )`
  ).run(
    novelId,
    JSON.stringify(scope),
    JSON.stringify({ completed: [], failed: [], invalid: [], sources }),
    scope.chapterIds.length, scope.llm ? 1 : 0, novelId
  )
  if (!r.changes) throw Object.assign(new Error('本书已有 AI 提取任务，请等待当前任务完成'), { status: 409 })
  const runId = Number(r.lastInsertRowid)
  if (schedule) scheduleSettleRun(db, runId)
  return getSettleRun(db, novelId, runId)
}

export function scheduleSettleRun(db: DatabaseSync, runId: number): void {
  const timer = setTimeout(() => {
    void processSettleRunLlm(db, runId).catch((err) => console.error('[settle] run failed:', err))
  }, 0)
  if (typeof timer.unref === 'function') timer.unref()
}

function baseProgress(run: SettleRun) {
  return {
    completed: Array.isArray(run.progress.completed) ? run.progress.completed.map(Number) : [],
    failed: Array.isArray(run.progress.failed) ? [...(run.progress.failed as unknown[])] : [],
    invalid: Array.isArray(run.progress.invalid) ? [...(run.progress.invalid as unknown[])] : [],
    created: Number(run.progress.created ?? 0),
    duplicates: Number(run.progress.duplicates ?? 0)
  }
}

type Progress = ReturnType<typeof baseProgress>

function saveProgress<T extends Progress>(db: DatabaseSync, runId: number, next: T, current?: { chapterId: number; kind: string }): T {
  const result = db.prepare("UPDATE settle_run SET progress_json = ?, done = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'").run(
    JSON.stringify({ ...next, current }), next.completed.length, runId
  )
  if (!result.changes) throw new Error('任务已停止')
  return next
}

// 只写本步的进度副本。事务提交成功后，调用方才用它替换已提交的进度。
function acceptCandidate(
  db: DatabaseSync, run: SettleRun, chapterId: number, content: string, next: Progress,
  raw: ExtractedCandidate, origin: 'local' | 'ai' = 'local'
): boolean {
  const parsed = candidateSchema.safeParse(raw)
  const ev = validateEvidenceQuote(content, String(raw.evidenceQuote ?? ''))
  if (!parsed.success || !ev.ok) {
    next.invalid.push({
      chapterId, kind: String(raw.kind ?? ''),
      reason: !parsed.success ? '候选结构校验失败' : ev.reason
    })
    return false
  }
  if (storeCandidateInTransaction(db, run, chapterId, content, parsed.data, ev.offset, origin)) next.created += 1
  else next.duplicates += 1
  return true
}

export function processSettleRun(db: DatabaseSync, runId: number): void {
  const runRow = db.prepare('SELECT * FROM settle_run WHERE id = ?').get(runId) as Record<string, unknown> | undefined
  if (!runRow) return
  if (!['queued', 'running'].includes(String(runRow.status))) return
  const run = mapRun(runRow)
  if (!db.prepare("UPDATE settle_run SET status = 'running', updated_at = datetime('now') WHERE id = ? AND status = 'queued'").run(runId).changes) return
  const chapterIds = Array.isArray(run.scope.chapterIds) ? (run.scope.chapterIds as unknown[]).map(Number) : []
  let progress = baseProgress(run)
  try {
    for (const chapterId of chapterIds) {
      if (progress.completed.includes(chapterId) || progress.failed.some(f => parseObj(f).chapterId === chapterId)) continue
      try {
        progress = transaction(db, () => {
          const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, run.novelId) as { content: string } | undefined
          if (!ch || !ch.content.trim()) throw new Error('章节无正文')
          const next = { ...progress, completed: [...progress.completed, chapterId], invalid: [...progress.invalid] }
          const extracted = extractCandidatesDeterministic(db, run.novelId, chapterId)
          for (const raw of extracted) acceptCandidate(db, run, chapterId, ch.content, next, raw)
          return saveProgress(db, runId, next)
        })
      } catch (err) {
        const failure = { chapterId, reason: err instanceof Error ? err.message : String(err) }
        progress = saveProgress(db, runId, { ...progress, failed: [...progress.failed, failure] })
      }
    }
    db.prepare(
      `UPDATE settle_run SET status = 'done', done = ?, progress_json = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'`
    ).run(progress.completed.length, JSON.stringify(progress), runId)
  } catch (err) {
    db.prepare("UPDATE settle_run SET status = 'failed', progress_json = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'").run(
      JSON.stringify({ ...progress, error: err instanceof Error ? err.message : String(err) }), runId
    )
    throw err
  }
}


// 兼容上次退出时已是 running 的记录。同一进程收到重复调度时只允许一个执行者调用模型。
const active = new WeakMap<DatabaseSync, Set<number>>()

export async function processSettleRunLlm(db: DatabaseSync, runId: number): Promise<void> {
  const running = active.get(db) ?? new Set<number>()
  if (running.has(runId)) return
  active.set(db, running)
  running.add(runId)
  try {
    await continueSettleRun(db, runId)
  } finally {
    running.delete(runId)
  }
}

async function continueSettleRun(db: DatabaseSync, runId: number): Promise<void> {
  const runRow = db.prepare('SELECT * FROM settle_run WHERE id = ?').get(runId) as Record<string, unknown> | undefined
  if (!runRow) return
  if (!['queued', 'running'].includes(String(runRow.status))) return
  const run = mapRun(runRow)
  if (run.scope.llm !== true) {
    processSettleRun(db, runId)
    return
  }
  const kinds = modelKinds(run.scope)
  const sources = parseObj(run.progress.sources)
  if (!db.prepare("UPDATE settle_run SET status = 'running', updated_at = datetime('now') WHERE id = ? AND status = ?").run(runId, run.status).changes) return
  const chapterIds = Array.isArray(run.scope.chapterIds) ? (run.scope.chapterIds as unknown[]).map(Number) : []
  const interrupted = parseObj(run.progress.current)
  const prevLlm = parseObj(run.progress.llm)
  let progress = {
    ...baseProgress(run),
    degraded: Array.isArray(run.progress.degraded) ? [...(run.progress.degraded as Array<{ chapterId: number; kind?: string; reason: string }>)] : [],
    sources,
    finishedKinds: parseObj(run.progress.finishedKinds),
    localCompleted: Array.isArray(run.progress.localCompleted) ? run.progress.localCompleted.map(Number) : [],
    llm: { used: Number(prevLlm.used ?? 0), degraded: Number(prevLlm.degraded ?? 0) }
  }
  try {
    for (const chapterId of chapterIds) {
      if (progress.completed.includes(chapterId) || progress.failed.some(f => parseObj(f).chapterId === chapterId)) continue
      try {
        const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, run.novelId) as { content: string } | undefined
        if (!ch || !ch.content.trim()) {
          progress.failed.push({ chapterId, reason: '章节无正文' })
        } else {
          const check = () => assertSource(db, run.novelId, chapterId, ch.content, sources[chapterId])
          check()
          const det = extractCandidatesDeterministic(db, run.novelId, chapterId)
          // 模型请求之外才持有写事务。同一步的候选与完成标记一起提交，中断后可以按类别精确续跑。
          const wasInterrupted = interrupted.chapterId === chapterId && typeof interrupted.kind === 'string'
          if (!progress.localCompleted.includes(chapterId)) {
            progress = transaction(db, () => {
              check()
              const next = { ...progress, invalid: [...progress.invalid], localCompleted: [...progress.localCompleted, chapterId] }
              for (const raw of det) {
                if (!kinds.some(kind => raw.kind === kind)) acceptCandidate(db, run, chapterId, ch.content, next, raw)
              }
              return saveProgress(db, runId, next, wasInterrupted ? { chapterId, kind: String(interrupted.kind) } : undefined)
            })
          }
          for (const kind of kinds) {
            const finished = progress.finishedKinds[chapterId]
            const done = Array.isArray(finished) ? finished as string[] : []
            if (done.includes(kind)) continue
            check()
            const context = modelContext(db, run.novelId, chapterId, kind)
            const uncertain = wasInterrupted && interrupted.kind === kind
            // 首次请求也要留下该章的空完成列表，便于区分尚未开始和请求在途。
            progress = saveProgress(db, runId, {
              ...progress, finishedKinds: { ...progress.finishedKinds, [chapterId]: done }
            }, { chapterId, kind })
            let candidates: ExtractedCandidate[] = []
            let reason: string | undefined
            if (uncertain) {
              // 请求可能已计费。若旧版已经落下部分结果，保留它们，不替换或追加同类建议。
              reason = 'interrupted'
            } else try {
              const out = kind === 'chapter_summary'
                ? await extractChapterSummaryWithLlm(db, run.novelId, chapterId, ch.content)
                : await extractSettleKindWithLlm(db, run.novelId, chapterId, ch.content, kind)
              if (out.degraded) reason = out.reason || 'llm_degraded'
              else if (kind === 'chapter_summary' && !out.candidates.length) reason = 'empty_llm_candidates'
              else candidates = out.candidates
            } catch (err) {
              reason = (err instanceof Error ? err.message : String(err)) || 'llm_error'
            }
            progress = transaction(db, () => {
              check()
              if (modelContext(db, run.novelId, chapterId, kind) !== context) {
                throw new Error('提取期间资料已修改，本章已停止，请重新提取')
              }
              const next = {
                ...progress, invalid: [...progress.invalid], llm: { ...progress.llm },
                finishedKinds: { ...progress.finishedKinds, [chapterId]: [...done, kind] }
              }
              const prior = uncertain && db.prepare(`SELECT COUNT(*) AS n FROM settle_candidate
                WHERE run_id = ? AND novel_id = ? AND chapter_id = ? AND kind = ?`).get(runId, run.novelId, chapterId, kind)
              const restored = prior ? Number(prior.n) : 0
              if (!reason) {
                // 遍历全部结果，证据合格但重复的候选也算命中。
                let accepted = 0
                for (const raw of candidates) {
                  if (raw.kind === kind && acceptCandidate(db, run, chapterId, ch.content, next, raw, 'ai')) accepted += 1
                }
                if (accepted === 0 && candidates.length) reason = 'quote_rejected'
              }
              if (reason) {
                if (!restored) {
                  for (const raw of det) if (raw.kind === kind) acceptCandidate(db, run, chapterId, ch.content, next, raw)
                }
                next.created += restored
                next.degraded = [...progress.degraded, { chapterId, kind, reason }]
                next.llm.degraded += 1
              } else {
                next.llm.used += 1
              }
              return saveProgress(db, runId, next)
            })
          }
          progress.completed.push(chapterId)
        }
      } catch (err) {
        progress.failed.push({ chapterId, reason: err instanceof Error ? err.message : String(err) })
      }
      saveProgress(db, runId, progress)
    }
    db.prepare(
      `UPDATE settle_run SET status = 'done', done = ?, progress_json = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'`
    ).run(progress.completed.length, JSON.stringify(progress), runId)
  } catch (err) {
    db.prepare("UPDATE settle_run SET status = 'failed', progress_json = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'").run(
      JSON.stringify({ ...progress, error: err instanceof Error ? err.message : String(err) }), runId
    )
    throw err
  }
}

/** 启动恢复：遗留 queued/running 重新排队并续跑（已完成章节不重复处理；候选去重兜底） */
export function resumeSettleRuns(db: DatabaseSync): number {
  try {
    const rows = db.prepare("SELECT id FROM settle_run WHERE status IN ('queued','running')").all() as Array<{ id: number }>
    for (const r of rows) {
      if (active.get(db)?.has(r.id)) continue
      db.prepare("UPDATE settle_run SET status = 'queued', updated_at = datetime('now') WHERE id = ?").run(r.id)
      scheduleSettleRun(db, r.id)
    }
    return rows.length
  } catch {
    return 0
  }
}

/** 自动沉淀（按书开关 auto_settle，默认开）：章节进入 written/reviewed/polished 后只生成候选，不自动采纳 */
export function maybeAutoSettle(db: DatabaseSync, novelId: number, chapterId: number): number | null {
  try {
    const novel = db.prepare('SELECT auto_settle FROM novel WHERE id = ?').get(novelId) as { auto_settle?: number } | undefined
    if (!novel) return null
    if (novel.auto_settle !== undefined && Number(novel.auto_settle) === 0) return null
    const ch = db.prepare('SELECT content, status, stage FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
      | { content: string; status: string; stage: string } | undefined
    if (!ch || !String(ch.content ?? '').trim()) return null
    if (!['written', 'reviewed', 'done'].includes(ch.status) && !['drafted', 'reviewed', 'polished', 'settled'].includes(ch.stage)) return null
    const active = db.prepare(
      `SELECT id FROM settle_run WHERE novel_id = ? AND status IN ('queued','running')
         AND EXISTS (SELECT 1 FROM json_each(scope_json, '$.chapterIds') WHERE value = ?) LIMIT 1`
    ).get(novelId, chapterId) as { id: number } | undefined
    if (active) return active.id
    const run = createSettleRun(db, novelId, { chapterId })
    return run.id
  } catch {
    return null
  }
}
