/**
 * consistency.ts —— 一致性体检路由（只读、零模型调用）。
 * 挂载：/api/novels
 *   GET /:novelId/consistency/timeline  时间线一致性（P1）
 *   GET /:novelId/consistency/lore      设定一致性（P2：专名异写 / 等级阶梯 / 交代倾泻）
 */
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { guardNovel } from './novelGuard'
import { loadOrderedNovelChapters } from '../services/consistency/novelChapters'
import { z } from 'zod'
import { analyzeNovelTimeline, filterConflicts } from '../services/consistency/novelTimeline'
import { analyzeNovelLore } from '../services/consistency/novelLore'
import { analyzeNovelRelation } from '../services/consistency/novelRelation'
import { analyzeNovelForeshadow } from '../services/consistency/novelForeshadow'
import { analyzeNovelDialogue } from '../services/consistency/novelDialogue'
import { analyzeNovelArc } from '../services/consistency/novelArc'
import { analyzeNovelStyle } from '../services/consistency/novelStyle'
import { analyzeNovelDeslop } from '../services/consistency/novelDeslop'
import { analyzeNovelQuality } from '../services/consistency/novelQuality'
import { syncLedgerFromAnalysis, listLedgerEntries, isLedgerKind } from '../services/consistency/ledger'
import { listConsistencyIssues, type IssueSource, type IssueLevel } from '../services/consistency/issues'
import { reconcileLedgerVolume } from '../services/consistency/ledgerReconcile'
import { proposeRevision, acceptRevision, listRevisions } from '../services/consistency/revision'
import { checkGates, applyAcks, summarizeGates, type AckInput } from '../services/consistency/gate'
import { isOpeningStyle, OPENING_STYLES, type OpeningChapterOption } from '../../../shared/src/openingCheck'
import { analyzeGoldenThree, type GoldenThreeConfig } from '../services/consistency/goldenThree'
import { getOpeningPlan, saveOpeningPlan, getOpeningTemplate, buildOpeningPlanData, type OpeningPlanData } from '../services/craft/openingPlan'
import { getPayoffLoop } from '../services/story/payoffLoop'
import { getPromptTemplate } from '../prompts/promptAsset'
import { CAMPAIGN7_PROMPT_SEEDS } from '../prompts/seedAssets'
import { draftOpeningPlanLlmWithDeps } from '../services/craft/openingPlanLlm'
import { callLlmJson } from '../services/jsonSafe'
import { reviewGoldenThreeWithDeps } from '../services/consistency/goldenThreeReview'
import { reviewPayoffLoopWithDeps } from '../services/story/payoffLoopReview'
import { firstScreenConflictDensity, buildFirstScreenCounts, verdictFromCounts } from '../services/review/thresholdVerdict'
import { getTensionPolicy, saveTensionPolicy } from '../services/consistency/arc/volumePolicy'
import { listForeshadowCross, createForeshadowF01, transitionForeshadowF01 } from '../services/consistency/foreshadow'
import { listHookTypes } from '../data/hookTypes'
import { listCharacters, listRelations, CHARACTER_TIER_LABELS, ARC_STAGE_LABELS } from '../services/bookCore/characters'
import { asOfChapter, projectionPromptBlock } from '../services/story/stateProjection'
import { runLightCheck } from '../services/consistency/lightCheck'
import { listAliasQueue, adoptAliasCandidate, dismissAliasCandidate, syncAliasCandidates } from '../services/settle/aliasQueue'
import { detectAliasConflicts } from '../services/settle/prewrite'
import { planBudget } from '../services/context/budget'
import { getLengthPolicy } from '../services/bookCore/contracts'
import { evaluatePlatformRubric, PLATFORM_RUBRIC_KEYS } from '../services/review/platformRubric'
import { classifyHook } from '../services/consistency/quality/engine'
import { publishPlatformKey } from '../services/publish/publishKit'

const timelineQuery = z.object({
  level: z.enum(['block', 'warn', 'info']).optional(),
  mode: z.enum(['check', 'scan']).optional(),
  toleranceDays: z.coerce.number().int().min(0).max(720).optional(),
  gapDays: z.coerce.number().int().min(1).max(3600).optional(),
  maxConflicts: z.coerce.number().int().min(1).max(200).optional(),
})

const listParam = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => (Array.isArray(v) ? v : v ? v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean) : undefined))

const loreQuery = z.object({
  mode: z.enum(['terms', 'rank', 'brief', 'all']).optional(),
  terms: listParam,
  ladder: listParam,
  minCount: z.coerce.number().int().min(1).max(1000).optional(),
  tolerance: z.coerce.number().int().min(0).max(100).optional(),
  flood: z.coerce.number().int().min(2).max(100).optional(),
  maxReport: z.coerce.number().int().min(5).max(200).optional(),
})

const relationQuery = z.object({
  mode: z.enum(['graph', 'attitude', 'all']).optional(),
  characters: listParam,
  window: z.coerce.number().int().min(1).max(8).optional(),
  minLines: z.coerce.number().int().min(1).max(100).optional(),
  trendSegments: z.coerce.number().int().min(2).max(12).optional(),
  focusPairs: z.coerce.number().int().min(1).max(40).optional(),
})

const foreshadowQuery = z.object({
  currentChapter: z.coerce.number().int().min(0).max(100000).optional(),
  staleAfter: z.coerce.number().int().min(1).max(5000).optional(),
  plan: z.coerce.number().int().min(1).max(100000).optional(),
  tier: z.string().max(20).optional(),
})

const revisionBody = z.object({
  content: z.string().min(1).max(500_000),
  reason: z.string().min(1).max(200),
})

const gateBody = z.object({
  text: z.string().min(1).max(500_000),
  contract: z.record(z.string(), z.unknown()).optional().default({}),
  rules: z.record(z.string(), z.unknown()).optional().default({}),
  acks: z.array(z.object({ ruleId: z.string().optional(), id: z.string().optional(), reason: z.string() })).optional(),
  ackAll: z.string().nullable().optional(),
})

const dialogueQuery = z.object({
  mode: z.enum(['turns', 'voices', 'manner', 'all']).optional(),
  characters: listParam,
  minLines: z.coerce.number().int().min(1).max(1000).optional(),
  maxQuoteChars: z.coerce.number().int().min(20).max(5000).optional(),
  runLines: z.coerce.number().int().min(2).max(50).optional(),
  flatAvg: z.coerce.number().int().min(1).max(200).optional(),
  swapWarn: z.coerce.number().min(0).max(1).optional(),
  minBorrow: z.coerce.number().int().min(0).max(5).optional(),
})

const arcQuery = z.object({
  characters: listParam,
  protagonist: z.string().max(60).optional(),
  absenceLimit: z.coerce.number().int().min(1).max(500).optional(),
  leadAbsenceLimit: z.coerce.number().int().min(1).max(500).optional(),
  currentChapter: z.coerce.number().int().min(0).max(100000).optional(),
  // 线别：`章节号:线名` 逗号分隔（如 `1:主线,2:感情`）
  strands: z.string().max(20000).optional().transform((s) => {
    if (!s) return undefined
    const rows: Array<{ chapter: number; strand: string }> = []
    for (const part of s.split(/[,\n]/)) {
      const m = /^\s*(\d+)\s*[:：]\s*(.+?)\s*$/.exec(part)
      if (m) rows.push({ chapter: Number(m[1]), strand: m[2] })
    }
    return rows.length ? rows : undefined
  }),
})

const styleQuery = z.object({
  mode: z.enum(['all', 'fingerprint', 'flavor', 'calibrate']).optional(),
  characters: listParam,
  syncChapters: z.coerce.number().int().min(1).max(10000).optional(),
  minSync: z.coerce.number().int().min(1).max(100).optional(),
  maxReport: z.coerce.number().int().min(1).max(200).optional(),
})

const deslopQuery = z.object({
  characters: listParam,
  level: z.enum(['light', 'medium', 'heavy']).optional(),
  chapterId: z.coerce.number().int().positive().safe().optional(),
})

/** 解析并校验 novelId + 书存在；返回 null 表示已向客户端响应错误。 */
export function createConsistencyRouter(db: DatabaseSync): Router {
  const router = Router()
  // 战役九 T5-4/5/6：一致性/开篇/爽点循环 LLM 接线（失败均由服务内回退，路由不抛 500）
  const campaign7Template = (taskType: string): string => getPromptTemplate(db, taskType, CAMPAIGN7_PROMPT_SEEDS[taskType] ?? '')
  const deps = {
    getTemplate: campaign7Template,
    callJson: (messages: Array<{ role: 'system' | 'user'; content: string }>, ctx: { taskType: string; label: string }) =>
      callLlmJson(db, 'review', { messages, maxTokens: 4096 }, (o) => o, ctx.label)
  }
  const payoffChaptersText = (novelId: number): string => {
    const rows = db.prepare('SELECT title, content FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ title: string; content: string }>
    return rows.map((r, i) => `第${i + 1}章 ${r.title}\n${String(r.content ?? '')}`).join('\n\n')
  }
  const saveOpeningPlanData = (novelId: number, plan: OpeningPlanData): void => {
    db.prepare("UPDATE novel SET opening_plan_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(plan), novelId)
  }
  // P0-4：全书分析与写路由限流（CodeQL js/missing-rate-limiting；仿 versions.ts:10 写法）
  const readLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })

  router.get('/:novelId/consistency/timeline', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = timelineQuery.parse(req.query ?? {})
      const report = analyzeNovelTimeline(db, novelId, {
        toleranceDays: q.toleranceDays,
        gapDays: q.gapDays,
        maxConflicts: q.maxConflicts,
        mode: q.mode,
      })
      res.json({ ...report, conflicts: filterConflicts(report.conflicts, q.level) })
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/lore', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = loreQuery.parse(req.query ?? {})
      const report = analyzeNovelLore(db, novelId, {
        mode: q.mode,
        terms: q.terms,
        ladder: q.ladder,
        minCount: q.minCount,
        tolerance: q.tolerance,
        flood: q.flood,
        maxReport: q.maxReport,
      })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/relation', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = relationQuery.parse(req.query ?? {})
      const report = analyzeNovelRelation(db, novelId, {
        mode: q.mode,
        characters: q.characters,
        window: q.window,
        minLines: q.minLines,
        trendSegments: q.trendSegments,
        focusPairs: q.focusPairs,
      })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/foreshadow', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = foreshadowQuery.parse(req.query ?? {})
      const report = analyzeNovelForeshadow(db, novelId, {
        currentChapter: q.currentChapter,
        staleAfter: q.staleAfter,
        plan: q.plan,
        tier: q.tier,
      })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/dialogue', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = dialogueQuery.parse(req.query ?? {})
      const report = analyzeNovelDialogue(db, novelId, {
        mode: q.mode,
        characters: q.characters,
        minLines: q.minLines,
        maxQuoteChars: q.maxQuoteChars,
        runLines: q.runLines,
        flatAvg: q.flatAvg,
        swapWarn: q.swapWarn,
        minBorrow: q.minBorrow,
      })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/arc', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = arcQuery.parse(req.query ?? {})
      const report = analyzeNovelArc(db, novelId, {
        strands: q.strands,
        characters: q.characters,
        protagonist: q.protagonist,
        absenceLimit: q.absenceLimit,
        leadAbsenceLimit: q.leadAbsenceLimit,
        currentChapter: q.currentChapter,
      })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/style', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = styleQuery.parse(req.query ?? {})
      const report = analyzeNovelStyle(db, novelId, {
        mode: q.mode,
        characters: q.characters,
        syncChapters: q.syncChapters,
        minSync: q.minSync,
        maxReport: q.maxReport,
      })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/consistency/deslop', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = deslopQuery.parse(req.query ?? {})
      if (q.chapterId !== undefined && !db.prepare('SELECT 1 FROM chapter WHERE id = ? AND novel_id = ?').get(q.chapterId, novelId)) {
        res.status(404).json({ error: '章节不存在' })
        return
      }
      const report = analyzeNovelDeslop(db, novelId, { characters: q.characters, level: q.level, chapterId: q.chapterId })
      res.json(report)
    } catch (err) {
      next(err)
    }
  })

  // 质检引擎（AI 味分项评分 + 章节体检；只读、零模型；返回分项/命中/问题列表）
  const qualityQuery = z.object({ chapter: z.coerce.number().int().min(1).max(100000).optional() })
  router.get('/:novelId/consistency/quality', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = qualityQuery.parse(req.query ?? {})
      res.json(analyzeNovelQuality(db, novelId, { chapter: q.chapter }))
    } catch (err) {
      next(err)
    }
  })

  // P3-7：统一问题清单（7 路确定性分析合并为可行动条目；只读、带证据、带改法提示）
  const issuesQuery = z.object({
    chapter: z.coerce.number().int().min(1).max(100000).optional(),
    chapterId: z.coerce.number().int().min(1).optional(),
    level: z.enum(['block', 'warn', 'info']).optional(),
    source: z.enum(['timeline', 'lore', 'relation', 'foreshadow', 'dialogue', 'arc', 'style']).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  })
  router.get('/:novelId/consistency/issues', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = issuesQuery.parse(req.query ?? {})
      // 战役四（D170 修复）：检查页传章节 DB id；按卷/章序映射为章号后再过滤
      let chapterNo = q.chapter
      if (q.chapterId !== undefined) {
        const ordered = loadOrderedNovelChapters(db, novelId)
        const idx = ordered.findIndex((r) => Number(r.id) === q.chapterId)
        if (idx >= 0) chapterNo = idx + 1
      }
      res.json(listConsistencyIssues(db, novelId, {
        chapter: chapterNo,
        level: q.level as IssueLevel | undefined,
        source: q.source as IssueSource | undefined,
        limit: q.limit,
      }))
    } catch (err) {
      next(err)
    }
  })

  // P4：账本扩展（relation/arc/pledge/cognition/ladder）；显式 sync 入账，幂等，不改正文
  router.get('/:novelId/consistency/ledger', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const kind = req.query.kind
      if (kind !== undefined && !isLedgerKind(kind)) {
        res.status(400).json({ error: `kind 必须是 ${['relation', 'arc', 'pledge', 'cognition', 'ladder'].join('/')}` })
        return
      }
      res.json({ novelId, entries: listLedgerEntries(db, novelId, kind as string | undefined) })
    } catch (err) { next(err) }
  })

  // P1：账本到期提醒 + 对账建议（只读确定性；不直接改正文/账本）
  const ledgerReconcileQuery = z.object({
    chapter: z.coerce.number().int().min(0).max(100000).optional(),
    dueWithin: z.coerce.number().int().min(0).max(50).optional(),
  })
  router.get('/:novelId/consistency/ledger/reconcile', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = ledgerReconcileQuery.parse(req.query ?? {})
      res.json(reconcileLedgerVolume(db, novelId, { currentChapter: q.chapter, dueWithin: q.dueWithin }))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/consistency/ledger/sync', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(syncLedgerFromAnalysis(db, novelId))
    } catch (err) { next(err) }
  })

  // P3：正文修订提案（只写版本链，不改正文；确认后走 accept）
  router.get('/:novelId/chapters/:chapterId/revisions', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      if (!Number.isSafeInteger(chapterId) || chapterId <= 0) {
        res.status(400).json({ error: 'chapterId 必须为正整数' })
        return
      }
      res.json({ revisions: listRevisions(db, novelId, chapterId) })
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/chapters/:chapterId/revisions', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      if (!Number.isSafeInteger(chapterId) || chapterId <= 0) {
        res.status(400).json({ error: 'chapterId 必须为正整数' })
        return
      }
      const body = revisionBody.parse(req.body ?? {})
      const r = proposeRevision(db, novelId, chapterId, body)
      res.status(201).json(r)
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/chapters/:chapterId/revisions/:versionId/accept', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const versionId = Number(req.params.versionId)
      if (!Number.isSafeInteger(chapterId) || chapterId <= 0 || !Number.isSafeInteger(versionId) || versionId <= 0) {
        res.status(400).json({ error: 'chapterId/versionId 必须为正整数' })
        return
      }
      const acceptBody = z.object({
        expectedContent: z.string().optional(),
        operationId: z.string().min(1).max(200).optional(),
      }).parse(req.body ?? {})
      const current = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string } | undefined
      if (!current) { res.status(404).json({ error: 'chapter not found' }); return }
      const protocol = {
        expectedContent: acceptBody.expectedContent ?? current.content,
        operationId: acceptBody.operationId ?? `revision-accept-${versionId}-${Date.now()}`,
      }
      res.json(acceptRevision(db, novelId, chapterId, versionId, protocol))
    } catch (err) {
      next(err)
    }
  })

  // P3：写前门禁（契约 + 正文 → 闸门结果；WARN 需 ack 理由才 accepted）
  router.post('/:novelId/consistency/gate', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = gateBody.parse(req.body ?? {})
      const result = checkGates(body.text, body.contract, body.rules)
      let out: Record<string, unknown>
      if (body.acks !== undefined || body.ackAll !== undefined) {
        try {
          const acked = applyAcks(result, (body.acks ?? []) as AckInput[], body.ackAll ?? null)
          out = { ...acked.result, accepted: acked.accepted, unacknowledged: acked.unacknowledged, acknowledged: acked.acknowledged, hint: acked.hint }
        } catch (e) {
          const err = e as { code?: string; message?: string }
          if (err.code === 'ACK_MALFORMED') {
            res.status(400).json({ error: err.message ?? 'ack 需要非空 ruleId 与 reason' })
            return
          }
          throw e
        }
      } else {
        out = { ...result, accepted: result.status === 'PASS' || result.status === 'SKIP', unacknowledged: result.gates.filter((g) => g.status === 'WARN').map((g) => g.id), acknowledged: [] }
      }
      res.json({ novelId, ...out, report: summarizeGates(result) })
    } catch (err) {
      next(err)
    }
  })

  // ===== 战役七（D176）：爆款能力量级化（全部确定性、零模型） =====
  function goldenThreeForNovel(novelId: number, n: number, ids?: number[], config?: Partial<GoldenThreeConfig>) {
    const rows = db.prepare(
      `SELECT c.id, c.title, c.content FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
       WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 999999), c.id`
    ).iterate(novelId)
    const selected = ids ? new Set(ids) : undefined
    const chapterOptions: OpeningChapterOption[] = []
    const picked: Array<{ chapterId: number; chapterNo: number; title: string; content: string }> = []
    let chapterNo = 0
    // 保留空章所占的全书章号。目录独立于勾选结果，只带编号和标题。
    for (const row of rows) {
      chapterNo++
      const content = String(row.content ?? '')
      if (!content.trim()) continue
      const id = Number(row.id)
      const title = String(row.title ?? '')
      chapterOptions.push({ id, chapterNo, title })
      if (picked.length < n && (!selected || selected.has(id))) picked.push({ chapterId: id, chapterNo, title, content })
    }
    const report = analyzeGoldenThree({ chapters: picked, n, selected: Boolean(selected), config })
    return { report, chapterOptions, picked }
  }

  router.get('/:novelId/golden-three', readLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const n = Math.max(1, Math.min(10, Math.trunc(Number(req.query.n) || 3)))
      const ids = req.query.chapterIds === undefined ? undefined : String(req.query.chapterIds).split(',').map(Number)
      if (ids?.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
        res.status(400).json({ error: '所选章节编号无效，请重新选择。' })
        return
      }
      const openingStyle = req.query.openingStyle
      if (openingStyle !== undefined && !isOpeningStyle(openingStyle)) {
        res.status(400).json({ error: '未知开篇写法，请重新选择。' })
        return
      }
      const { report, chapterOptions, picked } = goldenThreeForNovel(novelId, n, ids, {
        openingStyle,
        expectConflict: req.query.expectConflict === undefined ? undefined : req.query.expectConflict !== '0',
        expectPower: req.query.expectPower === undefined ? undefined : req.query.expectPower !== '0'
      })
      const op = getOpeningPlan(db, novelId)
      const suggestions = [...op.suggestions]
      if (report.summary.issues.length) suggestions.unshift({ code: 'GOLDEN_THREE_ISSUES', message: '所查章节有 ' + report.summary.issues.length + ' 项建议复核' })
      // 必须跟随卷序、章号筛选与空章过滤，不能直接取库中最早插入的一章。
      const density = firstScreenConflictDensity(picked[0]?.content ?? '')
      const thresholdCounts = buildFirstScreenCounts(report)
      const lowDensity = report.config.expectConflict !== false && density.lowSignalDensity
      const thresholdVerdict = { counts: thresholdCounts, verdict: verdictFromCounts(thresholdCounts), lowDensity, density }
      const base = { novelId, ...report, chapterOptions, hookTypes: listHookTypes(), openingPlan: op.plan, suggestions, thresholdVerdict }
      if (req.query.review === '1') {
        if (!picked.length) {
          res.json({ ...base, review: null, reviewDegraded: true })
          return
        }
        const framing = [
          openingStyle && `开篇写法：${OPENING_STYLES[openingStyle].label}`,
          !report.config.expectConflict && '不要求直接冲突',
          !report.config.expectPower && '不要求特殊能力',
          openingStyle === 'slow-ensemble' && '对话与章尾钩子只作观察，不据此判为缺陷',
          report.chapters.length < 3 && '只看已有正文，不评价未写或未选的章节'
        ].filter(Boolean).join('。')
        const r = await reviewGoldenThreeWithDeps(deps, { report, chapters: picked, framing })
        res.json({ ...base, review: r.review, reviewDegraded: r.degraded }); return
      }
      res.json(base)
    } catch (err) { next(err) }
  })

  // 战役十 A7-2（D179）：平台 rubric 表驱动只读建议层（不写 review_round/review_finding、不参与硬门禁、不触发自动修）
  router.get('/:novelId/platform-rubric', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const rawPlatform = typeof req.query.platform === 'string' ? req.query.platform.trim() : ''
      const platform = rawPlatform || publishPlatformKey(db, novelId)
      if (!(PLATFORM_RUBRIC_KEYS as readonly string[]).includes(platform)) {
        res.status(400).json({ error: `未知平台：${platform}，可选 ${PLATFORM_RUBRIC_KEYS.join('/')}`, options: [...PLATFORM_RUBRIC_KEYS] })
        return
      }
      const ids = req.query.chapterIds
        ? String(req.query.chapterIds).split(',').map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0)
        : undefined
      const all = loadOrderedNovelChapters(db, novelId).map((c, i) => ({ id: c.id, chapterNo: i + 1, title: String(c.title ?? ''), content: String(c.content ?? '') }))
      const picked = ids && ids.length ? all.filter((c) => ids.includes(c.id)) : all
      const result = evaluatePlatformRubric({
        platform,
        chapters: picked.map((c) => ({
          chapterNo: c.chapterNo,
          title: c.title,
          content: c.content,
          metrics: { endingHook: classifyHook(c.content).kind !== 'none' ? 1 : 0 }
        }))
      })
      res.json({ novelId, ...result })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/opening-plan', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const data = getOpeningPlan(db, novelId)
      const { report } = goldenThreeForNovel(novelId, 3)
      const suggestions = [...data.suggestions]
      if (report.summary.issues.length) suggestions.push({ code: 'GOLDEN_THREE_ISSUES', message: `按默认写法检查了 ${report.summary.chapterCount} 章，有 ${report.summary.issues.length} 项可复核` })
      res.json({ ...data, suggestions, goldenThree: report.summary })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/opening-plan', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ template: z.string().min(1).max(60), llm: z.boolean().optional() }).parse(req.body ?? {})
      if (body.llm === true) {
        const tpl = getOpeningTemplate(body.template)
        if (!tpl) { res.status(400).json({ error: `未知开篇套路：${body.template}` }); return }
        const novel = db.prepare('SELECT title, framing_json FROM novel WHERE id = ?').get(novelId) as { title: string; framing_json: string } | undefined
        const lp = getLengthPolicy(db, novelId)
        const planChapters = db.prepare(
          `SELECT c.title FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
           WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 999999), c.id LIMIT 3`
        ).all(novelId) as Array<{ title: string }>
        const framing = String(novel?.framing_json ?? '')
        const r = await draftOpeningPlanLlmWithDeps(
          { ...deps, fallback: () => buildOpeningPlanData(db, novelId, body.template) },
          {
            title: String(novel?.title ?? ''),
            framing,
            template: { id: tpl.id, name: tpl.name, beats: tpl.beats },
            wordTarget: lp.target,
            chapters: planChapters.map((c, i) => ({ chapterNo: i + 1, title: c.title }))
          }
        )
        saveOpeningPlanData(novelId, r.plan)
        res.json({ ok: true, novelId, saved: true, plan: r.plan, suggestions: [], degraded: r.degraded, planSource: r.degraded ? 'rule' : 'ai' }); return
      }
      const plan = saveOpeningPlan(db, novelId, body.template)
      res.json({ ok: true, novelId, saved: true, plan, suggestions: [] })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/payoff-loop', readLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const base = getPayoffLoop(db, novelId)
      if (req.query.review === '1') {
        const r = await reviewPayoffLoopWithDeps(deps, { result: base, chaptersText: payoffChaptersText(novelId) })
        res.json({ ...base, review: r.review, reviewDegraded: r.degraded }); return
      }
      res.json(base)
    } catch (err) { next(err) }
  })

  router.get('/:novelId/tension-policy', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(getTensionPolicy(db, novelId))
    } catch (err) { next(err) }
  })

  router.put('/:novelId/tension-policy', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ volumes: z.array(z.unknown()).min(1), confirmRelease: z.boolean().optional(), reason: z.string().max(500).optional() }).parse(req.body ?? {})
      res.json(saveTensionPolicy(db, novelId, body))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/foreshadow-cross', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(listForeshadowCross(db, novelId))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/foreshadow-cross', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ setup: z.string().min(1).max(5000), plantedChapter: z.number().int().positive(), planChapter: z.number().int().positive().nullable().optional(), tier: z.string().max(20).optional(), code: z.string().max(30).optional() }).parse(req.body ?? {})
      res.status(201).json({ novelId, ...createForeshadowF01(db, novelId, body) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/foreshadow-cross/:foreshadowId/transition', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const id = Number(req.params.foreshadowId)
      if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: 'foreshadowId 必须为正整数' }); return }
      const body = z.object({ action: z.enum(['plan', 'resolve', 'reopen']), chapterNo: z.number().int().positive().optional(), note: z.string().max(500).optional() }).parse(req.body ?? {})
      res.json({ novelId, ...transitionForeshadowF01(db, novelId, id, body) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/character-stages', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const characters = listCharacters(db, novelId)
      const relations = listRelations(db, novelId)
      const issues: Array<{ code: string; detail: string; characterId?: number; relationId?: number }> = []
      for (const c of characters) {
        const label = CHARACTER_TIER_LABELS[c.tier] ?? c.tier
        if (!c.tier) issues.push({ code: 'CHARACTER_TIER_MISSING', detail: `角色「${c.name}」尚未分级（主角/核心配角/功能角色）`, characterId: c.id })
        if ((c.tier === 'main' || c.tier === 'core') && !c.arcStage) issues.push({ code: 'ARC_STAGE_MISSING', detail: `${label || '主要'}角色「${c.name}」尚未填写弧光阶段`, characterId: c.id })
      }
      for (const r of relations) {
        if (!r.truth && !r.evidenceLevel) issues.push({ code: 'RELATION_STAGE_MISSING', detail: `关系「${r.fromName ?? r.fromId}→${r.toName ?? r.toId}（${r.relation}）」缺少真实关系/证据等级`, relationId: r.id })
      }
      res.json({
        ok: true, novelId,
        characters: characters.map((c) => ({ ...c, tierLabel: CHARACTER_TIER_LABELS[c.tier] ?? c.tier, arcStageLabel: ARC_STAGE_LABELS[c.arcStage] ?? c.arcStage })),
        relations, issues,
        labels: { tiers: CHARACTER_TIER_LABELS, arcStages: ARC_STAGE_LABELS }
      })
    } catch (err) { next(err) }
  })

  // ---------- 战役八（D177）：状态投影 / 轻检 / 别名候选队列 / 生成前预算规划 ----------
  router.get('/:novelId/state-projection', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({ chapterId: z.coerce.number().int().positive().optional(), promptBlock: z.coerce.boolean().optional() }).parse(req.query ?? {})
      let chapterId = q.chapterId
      if (!chapterId) {
        const row = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id DESC LIMIT 1').get(novelId) as { id: number } | undefined
        if (!row) { res.status(404).json({ error: '该书还没有章节，无法投影' }); return }
        chapterId = row.id
      }
      const projection = asOfChapter(db, novelId, chapterId)
      res.json({ ...projection, ...(q.promptBlock ? { promptBlock: projectionPromptBlock(db, novelId, chapterId) } : {}) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/light-check', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({ chapterId: z.coerce.number().int().positive().optional() }).parse(req.query ?? {})
      let chapterId = q.chapterId
      if (!chapterId) {
        const row = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id DESC LIMIT 1').get(novelId) as { id: number } | undefined
        if (!row) { res.json({ ok: true, novelId, chapterId: null, issues: [], count: 0, note: '该书还没有章节' }); return }
        chapterId = row.id
      }
      res.json(runLightCheck(db, novelId, chapterId))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/alias-queue', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({ status: z.enum(['pending', 'adopted', 'dismissed']).optional(), refresh: z.coerce.boolean().optional() }).parse(req.query ?? {})
      if (q.refresh) syncAliasCandidates(db, novelId, detectAliasConflicts(db, novelId))
      res.json(listAliasQueue(db, novelId, q.status))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/alias-queue/:candidateId/adopt', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ target: z.string().max(120).optional() }).parse(req.body ?? {})
      res.json(adoptAliasCandidate(db, novelId, Number(req.params.candidateId), body.target))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/alias-queue/:candidateId/dismiss', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(dismissAliasCandidate(db, novelId, Number(req.params.candidateId)))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/context/budget-plan', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({
        jobKind: z.enum(['chapter_draft', 'rewrite', 'review', 'settle', 'whole_book']).optional(),
        chapterWordTarget: z.coerce.number().int().min(200).max(20000).optional(),
        draftUnits: z.coerce.number().int().min(1).max(500).optional(),
        structuredItems: z.coerce.number().int().min(0).max(2000).optional(),
        budgetLimit: z.coerce.number().int().min(1000).max(500000).optional()
      }).parse(req.body ?? {})
      const lp = getLengthPolicy(db, novelId)
      res.json(planBudget({ ...body, chapterWordTarget: body.chapterWordTarget ?? lp.target }))
    } catch (err) { next(err) }
  })
  router.get('/:novelId/context/budget-plan', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = z.object({
        jobKind: z.enum(['chapter_draft', 'rewrite', 'review', 'settle', 'whole_book']).optional(),
        chapterWordTarget: z.coerce.number().int().min(200).max(20000).optional(),
        draftUnits: z.coerce.number().int().min(1).max(500).optional(),
        structuredItems: z.coerce.number().int().min(0).max(2000).optional(),
        budgetLimit: z.coerce.number().int().min(1000).max(500000).optional()
      }).parse(req.query ?? {})
      const lp = getLengthPolicy(db, novelId)
      res.json(planBudget({ ...q, chapterWordTarget: q.chapterWordTarget ?? lp.target }))
    } catch (err) { next(err) }
  })

  return router
}
