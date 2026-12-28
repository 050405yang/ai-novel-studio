import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { listCraftCards, craftCardCategories, recallCraftCards } from '../services/craft/cards'
import { listGenreProfiles, getGenreProfile, updateGenreProfile } from '../services/craft/genreProfiles'
import {
  listInspirations, getInspiration, createInspiration, patchInspiration, deleteInspiration,
  SEVEN_ELEMENTS, type SevenElementsInput
} from '../services/inspire/inspirations'
import { createNovel, sevenElementsSchema } from '../services/bookCore/createNovel'
import {
  precheckReference, runReferenceAnalysis, getReferenceBook, retryFailedBatches,
  mechanismToInspiration, mechanismToCraftCard, analyzeBatchDeterministic, type RawBatch
} from '../services/reference/analyze'
import { analyzeBatchWithLlmWithDeps } from '../services/reference/analyzeBatchLlm'
import { getPromptTemplate } from '../prompts/promptAsset'
import { ANALYZE_PROMPT } from '../prompts/seedAssets'
import { callLlmJson } from '../services/jsonSafe'

// 战役四（D170）：知识卡库 / 题材 profile / 灵感池与七要素建书 / 参考书证据化拆书
export function createCampaign4Router(db: DatabaseSync): Router {
  const router = Router()

  // ---------- 知识卡 ----------
  router.get('/craft-cards', (req, res) => {
    const q = z.object({
      q: z.string().max(100).optional(), category: z.string().max(40).optional(),
      limit: z.coerce.number().int().min(1).max(200).optional()
    }).parse(req.query ?? {})
    res.json({ ok: true, cards: listCraftCards(db, q), categories: craftCardCategories(), total: Number((db.prepare("SELECT COUNT(*) AS c FROM craft_card WHERE status = 'active'").get() as { c: number }).c) })
  })

  router.get('/craft-cards/recall', (req, res) => {
    const q = z.object({ q: z.string().min(1).max(500), limit: z.coerce.number().int().min(3).max(8).optional() }).parse(req.query ?? {})
    res.json({ ok: true, cards: recallCraftCards(db, q.q, q.limit ?? 5), topK: q.limit ?? 5 })
  })

  router.post('/craft-cards', (req, res, next) => {
    try {
      const input = z.object({
        category: z.string().min(1).max(40), title: z.string().min(1).max(120),
        keywords: z.string().max(200).optional().default(''), summary: z.string().max(500).optional().default(''),
        detail: z.string().max(5000).optional().default(''), instruction: z.string().max(500).optional().default(''),
        goodExample: z.string().max(500).optional().default(''), badExample: z.string().max(500).optional().default(''),
        pitfalls: z.string().max(500).optional().default('')
      }).parse(req.body ?? {})
      const code = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
      const rid = db.prepare(
        `INSERT INTO craft_card (code, category, title, keywords, intend_phrases, genres_json, instruction, summary, detail, good_example, bad_example, pitfalls, extra_json, source, status, weight)
         VALUES (?, ?, ?, ?, '', '["通用"]', ?, ?, ?, ?, ?, ?, '{}', 'custom', 'active', 1)`
      ).run(code, input.category, input.title, input.keywords || input.title, input.instruction, input.summary, input.detail, input.goodExample, input.badExample, input.pitfalls)
      res.status(201).json({ ok: true, id: Number(rid.lastInsertRowid), code })
    } catch (err) { next(err) }
  })

  // ---------- 题材 profile ----------
  router.get('/genre-profiles', (_req, res) => {
    res.json({ ok: true, profiles: listGenreProfiles(db), elements: SEVEN_ELEMENTS })
  })
  router.get('/genre-profiles/:key', (req, res) => {
    const p = getGenreProfile(db, String(req.params.key))
    if (!p) { res.status(404).json({ error: '题材 profile 不存在' }); return }
    res.json({ ok: true, profile: p })
  })
  router.patch('/genre-profiles/:key', (req, res, next) => {
    try {
      const input = z.record(z.string(), z.unknown()).parse(req.body ?? {})
      const p = updateGenreProfile(db, String(req.params.key), input as Record<string, never>)
      if (!p) { res.status(404).json({ error: '题材 profile 不存在' }); return }
      res.json({ ok: true, profile: p })
    } catch (err) { next(err) }
  })

  // ---------- 灵感池 + 七要素建书 ----------
  router.get('/inspirations', (req, res) => {
    const q = z.object({ status: z.string().max(20).optional(), q: z.string().max(100).optional() }).parse(req.query ?? {})
    res.json({ ok: true, inspirations: listInspirations(db, q), elements: SEVEN_ELEMENTS })
  })
  router.post('/inspirations', (req, res, next) => {
    try {
      const input = z.object({
        title: z.string().min(1).max(200), body: z.string().max(10_000).optional().default(''),
        tags: z.array(z.string().max(30)).max(20).optional().default([]),
        status: z.enum(['inbox', 'candidate', 'adopted', 'dropped']).optional(),
        source: z.string().max(40).optional(), reference: z.record(z.string(), z.unknown()).optional(),
        operationKey: z.string().max(80).optional()
      }).parse(req.body ?? {})
      res.status(201).json({ ok: true, inspiration: createInspiration(db, input) })
    } catch (err) { next(err) }
  })
  router.patch('/inspirations/:id', (req, res, next) => {
    try {
      const input = z.object({
        title: z.string().min(1).max(200).optional(), body: z.string().max(10_000).optional(),
        tags: z.array(z.string().max(30)).max(20).optional(), status: z.enum(['inbox', 'candidate', 'adopted', 'dropped']).optional()
      }).parse(req.body ?? {})
      res.json({ ok: true, inspiration: patchInspiration(db, Number(req.params.id), input) })
    } catch (err) { next(err) }
  })
  router.delete('/inspirations/:id', (req, res) => {
    res.json(deleteInspiration(db, Number(req.params.id)))
  })

  router.post('/inspirations/:id/create-novel', (req, res, next) => {
    try {
      const insp = getInspiration(db, Number(req.params.id))
      const input = z.object({
        title: z.string().max(120).optional(), sevenElements: sevenElementsSchema.optional()
      }).parse(req.body ?? {})
      const elements: SevenElementsInput = (input.sevenElements ?? {
        coreIdea: insp.title,
        protagonistDesire: insp.body.slice(0, 200) || '（待补充主角欲望）'
      }) as SevenElementsInput
      const r = createNovel(db, { title: input.title, inspiration: insp.body || insp.title, sevenElements: elements, inspirationId: insp.id })
      res.status(201).json({ ok: true, novelId: r.id, title: r.title })
    } catch (err) { next(err) }
  })

  // ---------- 参考书证据化拆书 ----------
  router.post('/reference/precheck', (req, res, next) => {
    try {
      const input = z.object({ filename: z.string().min(1).max(200), text: z.string().min(1).max(5_000_000) }).parse(req.body ?? {})
      res.json({ ok: true, ...precheckReference(input.filename, input.text) })
    } catch (err) { next(err) }
  })
  router.post('/reference/analyze', async (req, res, next) => {
    try {
      const input = z.object({
        filename: z.string().min(1).max(200), text: z.string().min(1).max(5_000_000),
        fromChapter: z.number().int().positive().optional(), toChapter: z.number().int().positive().optional(),
        batchSize: z.number().int().min(2000).max(40_000).optional(), llm: z.boolean().optional()
      }).parse(req.body ?? {})
      const llmAnalyzer = input.llm === true
        ? (text: string) => async (batchText: string, batchStart: number, chapterIndex: number): Promise<RawBatch> => {
          const deterministic = (): RawBatch => analyzeBatchDeterministic(batchText, batchStart, chapterIndex)
          const r = await analyzeBatchWithLlmWithDeps({
            getTemplate: (t) => getPromptTemplate(db, t, ANALYZE_PROMPT),
            callJson: (messages, ctx) => callLlmJson(db, 'extraction', { messages, maxTokens: 4096 }, (o) => o, ctx?.label ?? 'analyze-batch'),
            deterministic
          }, {
            batch: batchText,
            range: { chapterFrom: chapterIndex, chapterTo: chapterIndex },
            batchRange: { text, start: batchStart, end: batchStart + batchText.length, chapterIndex }
          })
          return r.batch
        }
        : null
      res.json({ ok: true, ...(await runReferenceAnalysis(db, input, llmAnalyzer ? { analyzer: llmAnalyzer(input.text) } : {})) })
    } catch (err) { next(err) }
  })
  router.get('/reference/books/:id', (req, res, next) => {
    try {
      res.json({ ok: true, ...getReferenceBook(db, Number(req.params.id)) })
    } catch (err) { next(err) }
  })
  router.post('/reference/books/:id/retry', async (req, res, next) => {
    try {
      const input = z.object({ text: z.string().min(1).max(5_000_000) }).parse(req.body ?? {})
      res.json({ ok: true, ...(await retryFailedBatches(db, Number(req.params.id), input.text)) })
    } catch (err) { next(err) }
  })
  router.post('/reference/mechanisms/:id/to-inspiration', (req, res, next) => {
    try { res.status(201).json({ ok: true, ...mechanismToInspiration(db, Number(req.params.id)) }) }
    catch (err) { next(err) }
  })
  router.post('/reference/mechanisms/:id/to-craft-card', (req, res, next) => {
    try { res.status(201).json({ ok: true, ...mechanismToCraftCard(db, Number(req.params.id)) }) }
    catch (err) { next(err) }
  })

  return router
}
