import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { createSettleRun, listSettleRuns, getSettleRun, listCandidates } from '../services/settle/settleRunner'
import { adoptCandidate, rejectCandidate, batchDecide, previewCandidate, undoCandidate } from '../services/settle/settleAdopt'
import { settleScopeSchema, singleSettleSchema } from '../services/settle/settleScope'
import { textHash } from '../services/settle/settleGuard'
import { getChapterStage, setChapterStage, CHAPTER_STAGES, STAGE_LABELS } from '../services/settle/stage'
import { computeChapterState } from '../services/settle/prewrite'
import { buildMaterialSections, MATERIAL_SECTIONS, type ManifestSegment, type SupplementRow } from '../services/settle/materials'
import { buildChapterWriteContext } from '../services/context/dynamic'
import { countUnresolvedBlocking } from '../services/consistency/reviewFindings'
import { computeNovelNextAction } from '../services/story/nextAction'

export function createSettleRouter(db: DatabaseSync): Router {
  const router = Router()
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const runLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false })

  // ---------- settle 运行 / 候选队列 ----------
  router.get('/:novelId/settle/chapters', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    // 先按全书顺序编号，再去掉空章。选章列表不下发正文。
    const chapters = db.prepare(`SELECT c.id, c.title, row_number() OVER (ORDER BY c.id) AS seq,
        v.id AS volumeId, COALESCE(v.title, '') AS volumeTitle, c.content
      FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id AND v.novel_id = c.novel_id
      WHERE c.novel_id = ? ORDER BY c.id`).all(novelId)
      .flatMap(({ content, ...meta }) => String(content ?? '').trim() ? [{ ...meta, sourceHash: textHash(String(content)) }] : [])
    res.json({ ok: true, chapters })
  })

  router.post('/:novelId/settle/run', runLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = settleScopeSchema.parse(req.body ?? {})
      const run = createSettleRun(db, novelId, input)
      const blocking = countUnresolvedBlocking(db, novelId, input.chapterId)
      const warnings = blocking.count > 0 ? [`存在 ${blocking.count} 条未裁决的阻断项（strict 审读），建议先处置再采纳沉淀候选`] : []
      res.status(202).json({ ok: true, run, ...(warnings.length > 0 ? { warnings, blockingCount: blocking.count } : {}) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/settle/runs', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json({ ok: true, novelId, runs: listSettleRuns(db, novelId) })
  })

  router.get('/:novelId/settle/runs/:runId', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json({ ok: true, run: getSettleRun(db, novelId, Number(req.params.runId)) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/settle/candidates', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({
        status: z.enum(['pending', 'adopted', 'rejected', 'merged']).optional(),
        chapterId: z.coerce.number().int().positive().optional(),
        runId: z.coerce.number().int().positive().optional(),
        kind: z.string().max(40).optional()
      }).parse(req.query ?? {})
      res.json({ ok: true, novelId, candidates: listCandidates(db, novelId, q) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/settle/candidates/:id/preview', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json({ ok: true, preview: previewCandidate(db, novelId, Number(req.params.id)) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/settle/candidates/:id/undo', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(undoCandidate(db, novelId, Number(req.params.id)))
    } catch (err) { next(err) }
  })

  const revision = z.string().min(1).max(128)
  router.post('/:novelId/settle/candidates/:id/adopt', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({ revision: revision.optional() }).strict().parse(req.body ?? {})
      res.json(adoptCandidate(db, novelId, Number(req.params.id), input.revision))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/settle/candidates/:id/reject', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({ note: z.string().max(500).default('') }).parse(req.body ?? {})
      res.json(rejectCandidate(db, novelId, Number(req.params.id), input.note))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/settle/candidates/batch', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        ids: z.array(z.number().int().positive()).min(1).max(200),
        action: z.enum(['adopt', 'reject']),
        note: z.string().max(500).optional().default(''),
        revisions: z.record(z.string(), revision).optional()
      }).strict().parse(req.body ?? {})
      res.json(batchDecide(db, novelId, input.ids, input.action, input.note, input.revisions))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/settle/settings', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    const row = db.prepare('SELECT auto_settle FROM novel WHERE id = ?').get(novelId) as { auto_settle: number }
    res.json({ ok: true, autoSettle: Number(row.auto_settle ?? 1) === 1 })
  })

  router.put('/:novelId/settle/settings', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({ autoSettle: z.boolean() }).parse(req.body ?? {})
      db.prepare("UPDATE novel SET auto_settle = ?, updated_at = datetime('now') WHERE id = ?").run(input.autoSettle ? 1 : 0, novelId)
      res.json({ ok: true, autoSettle: input.autoSettle })
    } catch (err) { next(err) }
  })

  // ---------- 章节生命周期 ----------
  router.get('/:novelId/chapters/:chapterId/stage', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const belongs = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
      if (!belongs) { res.status(404).json({ error: '章节不存在' }); return }
      const state = getChapterStage(db, chapterId)
      const summary = computeChapterState(db, novelId, chapterId)
      res.json({ ok: true, stages: CHAPTER_STAGES, labels: STAGE_LABELS, ...state, nextAction: summary.nextAction, precheck: summary.precheck })
    } catch (err) { next(err) }
  })

  // 写前预检（D172）：blocking/warn 清单 + 章节状态 + 下一步唯一动作（只读、零模型）
  router.get('/:novelId/chapters/:chapterId/prewrite', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const belongs = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
      if (!belongs) { res.status(404).json({ error: '章节不存在' }); return }
      res.json({ ok: true, ...computeChapterState(db, novelId, chapterId) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/stage', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const belongs = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
      if (!belongs) { res.status(404).json({ error: '章节不存在' }); return }
      const input = z.object({ stage: z.enum(CHAPTER_STAGES), reason: z.string().max(200).optional() }).parse(req.body ?? {})
      const state = setChapterStage(db, chapterId, input.stage, { by: 'author', reason: input.reason })
      res.json({ ok: true, ...state })
    } catch (err) { next(err) }
  })

  // ---------- 材料包十段 + 补充材料 ----------
  router.get('/:novelId/chapters/:chapterId/materials', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const belongs = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
      if (!belongs) { res.status(404).json({ error: '章节不存在' }); return }
      const ctx = buildChapterWriteContext(db, novelId, chapterId)
      const supplements = db.prepare(
        'SELECT id, section_key AS sectionKey, content, source, created_at AS createdAt FROM chapter_material WHERE novel_id = ? AND chapter_id = ? ORDER BY id'
      ).all(novelId, chapterId) as unknown as SupplementRow[]
      const built = buildMaterialSections(ctx.segments as unknown as ManifestSegment[], supplements)
      res.json({
        ok: true, novelId, chapterId,
        sections: built.sections, counts: built.counts,
        supplements,
        totalTokens: ctx.budgetUsed, budgetLimit: ctx.budgetLimit,
        availableSections: MATERIAL_SECTIONS.map((s) => ({ key: s.key, label: s.label }))
      })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/materials/supplement', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const belongs = db.prepare('SELECT id FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
      if (!belongs) { res.status(404).json({ error: '章节不存在' }); return }
      const input = z.object({
        sectionKey: z.enum(MATERIAL_SECTIONS.map((s) => s.key) as [string, ...string[]]),
        content: z.string().min(1).max(5000),
        source: z.string().max(100).optional().default('manual')
      }).parse(req.body ?? {})
      const rid = db.prepare(
        'INSERT INTO chapter_material (novel_id, chapter_id, section_key, content, source) VALUES (?, ?, ?, ?, ?)'
      ).run(novelId, chapterId, input.sectionKey, input.content, input.source)
      res.status(201).json({ ok: true, supplement: { id: Number(rid.lastInsertRowid), sectionKey: input.sectionKey, content: input.content, source: input.source } })
    } catch (err) { next(err) }
  })

  router.delete('/:novelId/chapters/:chapterId/materials/supplement/:id', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const r = db.prepare('DELETE FROM chapter_material WHERE id = ? AND novel_id = ? AND chapter_id = ?').run(
        Number(req.params.id), novelId, Number(req.params.chapterId)
      )
      res.json({ ok: true, deleted: Number(r.changes) > 0 })
    } catch (err) { next(err) }
  })

  // ---------- 手工写法规则（资源面板「写法规则」新增，零模型） ----------
  router.post('/:novelId/style-rules/manual', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        name: z.string().min(1).max(60),
        featureName: z.string().min(1).max(60),
        featureDescription: z.string().min(1).max(500),
        category: z.string().max(30).optional().default('other'),
        antiAiWords: z.array(z.string().max(40)).max(100).optional().default([])
      }).parse(req.body ?? {})
      const rid = db.prepare(
        'INSERT INTO style_asset (novel_id, name, features_json, rules_json, samples_json, anti_ai_rules_json) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        novelId, input.name,
        JSON.stringify([{ id: 'f1', name: input.featureName, description: input.featureDescription, enabled: true, category: input.category }]),
        '[]', '[]', JSON.stringify(input.antiAiWords)
      )
      res.status(201).json({ ok: true, id: Number(rid.lastInsertRowid) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/settle', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = singleSettleSchema.parse(req.body ?? {})
      const run = createSettleRun(db, novelId, { chapterId: Number(req.params.chapterId), ...input })
      res.status(202).json({ ok: true, run })
    } catch (err) { next(err) }
  })

  // 战役八（D177）：整本书 next-action 聚合（唯一主行动 + 阻塞项；只读、只给命令入口，不跑重链路）
  router.get('/:novelId/next-action', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(computeNovelNextAction(db, novelId))
    } catch (err) { next(err) }
  })

  return router
}
