// 审读发现项 + 作者裁决路由（P0 熔炼，clean-room）：/api/novels
//   POST  /:novelId/review/run            运行一轮确定性审读（可指定 chapterId / strict）
//   GET   /:novelId/review/rounds         审读轮次与发现项（可按 chapterId 过滤）
//   PATCH /:novelId/review/findings/:id   作者处置（待处理/已改/作者保留/转提案；保留/提案需理由）
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { runReview, listReviewRounds, updateFindingDisposition, REVIEW_MODULES, countUnresolvedBlocking } from '../services/consistency/reviewFindings'
import { createProposal, listProposals, getProposalDiff, adoptProposal, rejectProposal } from '../services/consistency/proposals'
import { runSemanticReview } from '../services/consistency/reviewSemantic'
import { buildQualityTrend } from '../services/consistency/qualityTrend'
import { listOverrides, recordOverride } from '../services/consistency/overrideLedger'
import { freezeChapterGoal, getGoalSnapshot, runChapterGoalCheck } from '../services/review/chapterGoalFreeze'
import { listConfirmations, reopenFindingConfirmation, resolveFindingConfirmation } from '../services/review/confirmation'
import { applyRevisionContract, previewRevisionContract, normalizeRevisionContract } from '../services/review/revisionContract'
import { diffLines } from '../services/diff'
import { getPromptTemplate } from '../prompts/promptAsset'
import { REVIEW_CLOSED_LOOP_PROMPT_SEEDS } from '../prompts/seedAssets'
import { runReaderReviewWithDeps } from '../services/review/readerPerspective'
import { consensusPriority, coverageLabel } from '../services/review/perspectiveConsensus'
import { draftRevisionContractWithDeps } from '../services/review/revisionContractLlm'
import { hashContent } from '../services/review/identity'
import { callLlmJson } from '../services/jsonSafe'
import { buildPlatformBrief, publishPlatformKey } from '../services/publish/publishKit'
import { getPlatformProfile } from '../data/platformProfiles'
import { READER_PERSPECTIVE_PROMPT } from '../prompts/seedAssets'
import type { ReaderChapter, ReaderFinding } from '../services/review/readerPerspective'
import type { RevisionContract } from '../services/review/revisionContract'

const runBody = z.object({
  chapterId: z.coerce.number().int().min(1).optional(),
  strict: z.boolean().optional().default(false),
  modules: z.array(z.string().max(30)).max(8).optional()
})
const roundsQuery = z.object({
  chapterId: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional()
})
const dispositionBody = z.object({
  disposition: z.enum(['pending', 'fixed', 'retained', 'proposal']),
  reason: z.string().max(500).optional(),
  decisionNote: z.string().max(500).optional()
})

export function createReviewRouter(db: DatabaseSync): Router {
  const router = Router()
  const readLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  const protectedNamesFor = (novelId: number): Array<{ name: string; aliases: string[] }> => {
    const parse = (raw: unknown): string[] => { try { const v = JSON.parse(String(raw ?? '[]')); return Array.isArray(v) ? v.map(String) : [] } catch { return [] } }
    const chars = db.prepare('SELECT name, aliases_json FROM character WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
    const entries = db.prepare('SELECT name, aliases_json FROM world_entry WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
    return [...chars, ...entries].map((r) => ({ name: r.name, aliases: parse(r.aliases_json) }))
  }

  // 战役九 T3/T5-2：审读 LLM 接线的公共装配（提示词来自 getPromptTemplate 取用的 review 资产；失败由各服务内部回退，路由不抛 500）
  const reviewCallJson = (novelId: number, maxTokens: number, label: string) =>
    (messages: Array<{ role: 'system' | 'user'; content: string }>, ctx: { taskType?: string; label?: string }) => {
      // 提示词来自 getPromptTemplate(...) 取用的 review 资产（reader_perspective / review_fix / review_goal_freeze）
      return callLlmJson(db, 'review', { novelId, messages, maxTokens }, (o) => o, ctx.label || label)
    }

  // 读者视角：默认取书开头 3 章；目标章不在前 3 章时取以目标章结尾的 3 章窗口
  const readerChaptersFor = (novelId: number, chapterId: number): ReaderChapter[] => {
    const rows = db.prepare('SELECT id, title, content FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ id: number; title: string; content: string }>
    const idx = rows.findIndex((r) => Number(r.id) === Number(chapterId))
    const start = idx >= 3 ? idx - 2 : 0
    return rows.slice(start, start + 3).map((r, i) => ({
      chapterNo: start + i + 1,
      title: r.title || undefined,
      content: String(r.content ?? '')
    }))
  }

  const persistReaderFindings = (novelId: number, chapterId: number, chapterNo: number, content: string) => (findings: ReaderFinding[]): void => {
    if (!findings.length) return
    const fp = hashContent(content).slice(0, 16)
    const insRound = db.prepare('INSERT INTO review_round (novel_id, chapter_id, chapter_no, fingerprint, strict, status, counts_json) VALUES (?, ?, ?, ?, 0, \'open\', \'{}\')')
      .run(novelId, chapterId, chapterNo, fp)
    const roundId = Number(insRound.lastInsertRowid)
    const ins = db.prepare(
      `INSERT INTO review_finding (round_id, novel_id, chapter_id, chapter_no, module, code, severity, blocking, message, quote, fix_hint,
        identity, fingerprint, disposition, reason, inherited, source, uncertainty, suggested_return, material_version, completeness,
        finding_id, stable_fact_key, section_ref, status, origin, author_reopened, follow_up)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', 0, 'reader_perspective', 'revision', ?, '', 'full', ?, ?, '', 'open', 'ai', 0, '')`
    )
    const counts: Record<string, number> = { total: findings.length, block: 0, warn: 0, info: 0, blocking: 0, inherited: 0 }
    db.exec('BEGIN')
    try {
      for (const f of findings) {
        const identity = hashContent([f.module, f.code, f.quote || f.message].join('\u001f')).slice(0, 24)
        ins.run(roundId, novelId, chapterId, chapterNo, f.module, f.code, f.severity, 0, f.message, f.quote, f.fixHint,
          identity, fp, fp.slice(0, 12), f.findingId, f.stableFactKey)
        counts[f.severity] = (counts[f.severity] ?? 0) + 1
      }
      db.prepare("UPDATE review_round SET counts_json = ?, updated_at = datetime('now') WHERE id = ?").run(
        JSON.stringify({ ...counts, modules: ['reader'] }), roundId
      )
      db.exec('COMMIT')
    } catch (err) { db.exec('ROLLBACK'); throw err }
  }

  // 修稿合同自动起草：取本章未解决的非 reader findings，失败回退确定性 skipped 合同
  const draftFindingsFor = (novelId: number, chapterId: number): Array<{ findingId: string; severity: string; message: string; quote: string; fixHint: string }> => {
    const rows = db.prepare("SELECT finding_id, severity, message, quote, fix_hint FROM review_finding WHERE novel_id = ? AND chapter_id = ? AND status = 'open' AND module != 'reader' ORDER BY id")
      .all(novelId, chapterId) as Array<{ finding_id: string; severity: string; message: string; quote: string; fix_hint: string }>
    return rows.map((r) => ({ findingId: r.finding_id, severity: r.severity, message: r.message, quote: r.quote, fixHint: r.fix_hint }))
  }

  router.post('/:novelId/review/run', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = runBody.parse(req.body ?? {})
      const r = runReview(db, novelId, { chapterId: body.chapterId, strict: body.strict, modules: body.modules })
      res.json(r)
    } catch (err) { next(err) }
  })

  router.get('/:novelId/review/modules', readLimit, (_req, res) => {
    res.json({ ok: true, modules: REVIEW_MODULES })
  })

  router.get('/:novelId/review/rounds', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = roundsQuery.parse(req.query ?? {})
      res.json(listReviewRounds(db, novelId, { chapterId: q.chapterId, limit: q.limit }))
    } catch (err) { next(err) }
  })

  router.patch('/:novelId/review/findings/:findingId', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const findingId = Number(req.params.findingId)
      if (!Number.isSafeInteger(findingId) || findingId <= 0) {
        res.status(400).json({ error: 'findingId 必须为正整数' })
        return
      }
      const body = dispositionBody.parse(req.body ?? {})
      res.json(updateFindingDisposition(db, novelId, findingId, { disposition: body.disposition, reason: body.reason, decisionNote: body.decisionNote }))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/review/blocking', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = req.query.chapterId !== undefined ? Number(req.query.chapterId) : undefined
      res.json({ ok: true, novelId, ...countUnresolvedBlocking(db, novelId, Number.isInteger(chapterId) ? chapterId : undefined) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/semantic', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = runBody.extend({ chapterId: z.coerce.number().int().min(1) }).parse(req.body ?? {})
      const r = await runSemanticReview(db, novelId, { chapterId: body.chapterId, strict: body.strict, modules: body.modules })
      res.json(r)
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/reader', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ chapterId: z.coerce.number().int().positive(), chapters: z.unknown().optional() }).parse(req.body ?? {})
      const chapters = readerChaptersFor(novelId, body.chapterId)
      const target = chapters.find((c) => Number(c.chapterNo) === Number(body.chapterId)) ?? chapters[chapters.length - 1]
      const platformProfile = buildPlatformBrief(db, getPlatformProfile(publishPlatformKey(db, novelId)))
      const r = await runReaderReviewWithDeps({
        getTemplate: (taskType) => getPromptTemplate(db, taskType, taskType === 'reader_perspective' ? READER_PERSPECTIVE_PROMPT : ''),
        callJson: reviewCallJson(novelId, 2048, 'reader-perspective'),
        persistFindings: persistReaderFindings(novelId, body.chapterId, target?.chapterNo ?? 1, chapters.map((c) => c.content).join('\n'))
      }, { novelId, chapterId: body.chapterId, chapters, platformProfile })
      const consensus = consensusPriority(r.review.dropPoints.map((d) => ({ perspective: 'reader', chapterNo: d.chapterNo, quote: d.quote })))
      res.json({
        ok: true, review: r.review, findings: r.findings, droppedQuotes: r.droppedQuotes, degraded: r.degraded,
        consensus, coverage: { level: 'single_session', label: coverageLabel('single_session') }
      })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/findings/:findingId/proposal', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const findingId = Number(req.params.findingId)
      const f = db.prepare('SELECT chapter_id FROM review_finding WHERE id = ? AND novel_id = ?').get(findingId, novelId) as { chapter_id: number | null } | undefined
      if (!f) { res.status(404).json({ error: '审读发现项不存在' }); return }
      const body = z.object({ chapterId: z.number().int().positive().optional(), replacement: z.string().max(5000).optional(), hint: z.string().max(200).optional() }).parse(req.body ?? {})
      const chapterId = body.chapterId ?? f.chapter_id
      if (!chapterId) { res.status(400).json({ error: '发现项无章节定位，请提供 chapterId' }); return }
      res.status(201).json({ ok: true, proposal: createProposal(db, novelId, { chapterId, findingId, replacement: body.replacement, hint: body.hint }) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/review/proposals', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({
        chapterId: z.coerce.number().int().positive().optional(),
        findingId: z.coerce.number().int().positive().optional(),
        status: z.enum(['open', 'adopted', 'rejected']).optional()
      }).parse(req.query ?? {})
      res.json({ ok: true, novelId, proposals: listProposals(db, novelId, q) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/review/proposals/:id', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json({ ok: true, ...getProposalDiff(db, novelId, Number(req.params.id)) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/proposals/:id/adopt', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ chapterId: z.number().int().positive().optional(), expectedContent: z.string().optional() }).parse(req.body ?? {})
      res.json(adoptProposal(db, novelId, Number(req.params.id), body))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/proposals/:id/reject', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ note: z.string().max(300).optional().default('') }).parse(req.body ?? {})
      res.json(rejectProposal(db, novelId, Number(req.params.id), body.note))
    } catch (err) { next(err) }
  })

  // D172：质量趋势（每章字数达标 / AI 味分 / 未处置审读 / 未裁决阻断；卷级汇总；只读零模型）
  router.get('/:novelId/quality-trend', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(buildQualityTrend(db, novelId))
    } catch (err) { next(err) }
  })

  // D172：覆盖账本（作者保留阻断项自动入账；也支持手动记录如接受字数越界）
  router.get('/:novelId/override-ledger', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({ chapterId: z.coerce.number().int().positive().optional() }).parse(req.query ?? {})
      res.json(listOverrides(db, novelId, { chapterId: q.chapterId }))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/override-ledger', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({
        chapterId: z.number().int().positive().nullable().optional(),
        findingId: z.number().int().positive().nullable().optional(),
        field: z.string().min(1).max(120),
        baseValue: z.string().max(2000).optional().default(''),
        overrideValue: z.string().max(2000).optional().default(''),
        sourceLevel: z.enum(['author', 'editor', 'system']).optional().default('author'),
        reason: z.string().min(1).max(500)
      }).parse(req.body ?? {})
      res.status(201).json({ ok: true, row: recordOverride(db, { novelId, ...body }) })
    } catch (err) { next(err) }
  })

  // ===== 战役六（D175）：目标冻结 / 人工确认快照 / 按段修稿合同 =====
  router.post('/:novelId/review/goal-check', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ chapterId: z.coerce.number().int().positive(), persist: z.boolean().optional(), useLlm: z.boolean().optional() }).parse(req.body ?? {})
      res.json(await runChapterGoalCheck(db, novelId, body.chapterId, { persist: body.persist, useLlm: body.useLlm === true }))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/goal-freeze', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ chapterId: z.coerce.number().int().positive() }).parse(req.body ?? {})
      res.json(freezeChapterGoal(db, novelId, body.chapterId))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/review/goal-snapshot', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({ chapterId: z.coerce.number().int().positive() }).parse(req.query ?? {})
      res.json({ ok: true, novelId, snapshot: getGoalSnapshot(db, novelId, q.chapterId) })
    } catch (err) { next(err) }
  })

  const confirmBody = z.object({
    action: z.enum(['apply', 'ignore', 'waive']),
    reason: z.string().max(500).optional().default('')
  })
  router.post('/:novelId/review/findings/:findingId/confirm', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const findingId = Number(req.params.findingId)
      if (!Number.isSafeInteger(findingId) || findingId <= 0) { res.status(400).json({ error: 'findingId 必须为正整数' }); return }
      const body = confirmBody.parse(req.body ?? {})
      res.json(resolveFindingConfirmation(db, novelId, findingId, body))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/review/findings/:findingId/reopen', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const findingId = Number(req.params.findingId)
      if (!Number.isSafeInteger(findingId) || findingId <= 0) { res.status(400).json({ error: 'findingId 必须为正整数' }); return }
      const body = z.object({ reason: z.string().max(500).optional().default(''), followUp: z.enum(['fixed', 'open', 'unsure', 'skipped']).optional() }).parse(req.body ?? {})
      res.json(reopenFindingConfirmation(db, novelId, findingId, body))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/review/confirmations', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({ chapterId: z.coerce.number().int().positive().optional() }).parse(req.query ?? {})
      res.json(listConfirmations(db, novelId, { chapterId: q.chapterId }))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/revision/preview', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
      if (!ch) { res.status(404).json({ error: '章节不存在' }); return }
      const body = z.object({ contract: z.unknown().optional(), autoDraft: z.boolean().optional() }).parse(req.body ?? {})
      const before = String(ch.content ?? '')
      let contract = body.contract
      let degraded = false
      if (body.autoDraft === true) {
        const findings = draftFindingsFor(novelId, chapterId)
        const protectedNames = protectedNamesFor(novelId)
        const fallback = (): RevisionContract => normalizeRevisionContract({
          authorGuidance: '按 findings 逐条人工处理（LLM 降级回退合同）',
          instructions: findings.map((f) => ({ target: 1, action: 'replace', text: '', skipped: true, reason: '待处理：' + String(f.message || '').slice(0, 60), linked: f.findingId ? [f.findingId] : [], evidence: '' }))
        }).contract
        const d = await draftRevisionContractWithDeps({
          getTemplate: (t) => getPromptTemplate(db, t, REVIEW_CLOSED_LOOP_PROMPT_SEEDS[t] ?? ''),
          callJson: reviewCallJson(novelId, 4096, 'revision-contract'),
          preview: (c) => { const p = previewRevisionContract(before, c, protectedNames); return { ok: p.ok, reason: p.errors[0]?.code } },
          fallback,
          findingsRef: findings.map((f) => f.findingId)
        }, { content: before, findings })
        contract = d.contract; degraded = d.degraded
      }
      const p = previewRevisionContract(before, contract, protectedNamesFor(novelId))
      res.json({ chapterId, ...p, diff: diffLines(before, p.after), contentHash: hashContent(before), ...(body.autoDraft === true ? { degraded } : {}) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/revision/apply', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const body = z.object({
        contract: z.unknown(),
        expectedContentHash: z.string().max(128).optional(),
        confirmLength: z.boolean().optional(),
        acknowledgeFidelityRisk: z.boolean().optional()
      }).parse(req.body ?? {})
      const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content?: string } | undefined
      if (!ch) { res.status(404).json({ error: '章节不存在' }); return }
      const before = String(ch.content ?? '')
      try {
        const r = applyRevisionContract(db, novelId, chapterId, body)
        res.json({ ...r, diff: diffLines(before, r.content) })
      } catch (e) {
        const er = e as { status?: number; code?: string; details?: unknown; message?: string }
        if (er.status === 409) { res.status(409).json({ error: er.message, code: er.code || 'CHAPTER_CONTENT_CONFLICT' }); return }
        if (er.status === 400 && er.code === 'REVISION_CONTRACT_INVALID') {
          res.status(400).json({ error: er.message, code: er.code, details: er.details }); return
        }
        throw e
      }
    } catch (err) { next(err) }
  })

  return router
}
