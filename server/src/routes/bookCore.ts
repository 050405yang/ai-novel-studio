import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import {
  listContractParts, saveContractPart, getLengthPolicy, saveLengthPolicy,
  getBrief, saveBrief, confirmBriefField, getFirst30Promises, saveFirst30Promises
} from '../services/bookCore/contracts'
import {
  listWorldEntries, createWorldEntry, updateWorldEntry, deleteWorldEntry,
  listWorldFacts, appendWorldFact
} from '../services/bookCore/worldbook'
import {
  listRelations, createRelation, patchRelation, deleteRelation
} from '../services/bookCore/characters'
import { getVolumePlan, saveVolumePlan, getChapterOutline, saveChapterOutline } from '../services/bookCore/structures'
import { completeNovel, cancelCompletion, getCompletion } from '../services/bookCore/completion'
import { countUnresolvedBlocking } from '../services/consistency/reviewFindings'

const entryBody = z.object({
  name: z.string().min(1).max(200),
  type: z.string().max(40).optional(),
  aliases: z.union([z.array(z.string()), z.string()]).optional(),
  description: z.string().max(20_000).optional(),
  status: z.string().max(20).optional(),
  firstChapter: z.number().int().positive().nullable().optional(),
  tags: z.union([z.array(z.string()), z.string()]).optional()
})
const entryPatch = entryBody.partial()

export function createBookCoreRouter(db: DatabaseSync): Router {
  const router = Router()

  // ---------- 作品契约六部 ----------
  router.get('/:novelId/contracts', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json({ ok: true, novelId, ...listContractParts(db, novelId) })
  })

  router.put('/:novelId/contracts/:key', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({ body: z.string().max(20_000).default(''), state: z.string().optional() }).parse(req.body ?? {})
      const r = saveContractPart(db, novelId, String(req.params.key), input)
      res.json({ novelId, ...r, readiness: listContractParts(db, novelId).readiness })
    } catch (err) { next(err) }
  })

  // ---------- 篇幅设定 ----------
  router.get('/:novelId/length-policy', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json({ ok: true, novelId, policy: getLengthPolicy(db, novelId), defaults: { target: 2000, min: 1800, max: 3200 } })
  })

  router.put('/:novelId/length-policy', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        target: z.number().int().positive().optional(),
        min: z.number().int().positive().optional(),
        max: z.number().int().positive().optional()
      }).parse(req.body ?? {})
      res.json({ ok: true, novelId, policy: saveLengthPolicy(db, novelId, input) })
    } catch (err) { next(err) }
  })

  // ---------- 世界书条目与事实 ----------
  router.get('/:novelId/worldbook/entries', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json({ ok: true, novelId, entries: listWorldEntries(db, novelId) })
  })

  router.post('/:novelId/worldbook/entries', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = entryBody.parse(req.body ?? {})
      res.status(201).json({ ok: true, entry: createWorldEntry(db, novelId, input) })
    } catch (err) { next(err) }
  })

  router.patch('/:novelId/worldbook/entries/:entryId', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = entryPatch.parse(req.body ?? {})
      res.json({ ok: true, entry: updateWorldEntry(db, novelId, Number(req.params.entryId), input) })
    } catch (err) { next(err) }
  })

  router.delete('/:novelId/worldbook/entries/:entryId', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(deleteWorldEntry(db, novelId, Number(req.params.entryId)))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/worldbook/facts', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    const entryId = req.query.entryId !== undefined ? Number(req.query.entryId) : undefined
    res.json({ ok: true, novelId, facts: listWorldFacts(db, novelId, Number.isInteger(entryId) ? entryId : undefined) })
  })

  router.post('/:novelId/worldbook/facts', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        entryId: z.number().int().positive().nullable().optional(),
        chapterId: z.number().int().positive().nullable().optional(),
        fact: z.string().min(1).max(5000),
        evidenceQuote: z.string().max(1000).optional()
      }).parse(req.body ?? {})
      res.status(201).json({ ok: true, fact: appendWorldFact(db, novelId, input) })
    } catch (err) { next(err) }
  })

  // ---------- 角色关系边 ----------
  router.get('/:novelId/character-relations', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json({ ok: true, novelId, relations: listRelations(db, novelId) })
  })

  router.post('/:novelId/character-relations', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        fromId: z.number().int().positive(), toId: z.number().int().positive(),
        relation: z.string().min(1).max(200), note: z.string().max(2000).optional(),
        sinceChapter: z.number().int().positive().nullable().optional(),
        surface: z.string().max(500).optional(), truth: z.string().max(500).optional(), trigger: z.string().max(500).optional(),
        gainLoss: z.string().max(500).optional(), afterChange: z.string().max(500).optional(),
        evidenceLevel: z.string().max(100).optional(), knowledgeState: z.string().max(500).optional()
      }).parse(req.body ?? {})
      res.status(201).json({ ok: true, relation: createRelation(db, novelId, input) })
    } catch (err) { next(err) }
  })

  router.patch('/:novelId/character-relations/:relationId', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        relation: z.string().min(1).max(200).optional(), note: z.string().max(2000).optional(),
        sinceChapter: z.number().int().positive().nullable().optional(),
        surface: z.string().max(500).optional(), truth: z.string().max(500).optional(), trigger: z.string().max(500).optional(),
        gainLoss: z.string().max(500).optional(), afterChange: z.string().max(500).optional(),
        evidenceLevel: z.string().max(100).optional(), knowledgeState: z.string().max(500).optional()
      }).parse(req.body ?? {})
      res.json({ ok: true, relation: patchRelation(db, novelId, Number(req.params.relationId), input) })
    } catch (err) { next(err) }
  })

  router.delete('/:novelId/character-relations/:relationId', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(deleteRelation(db, novelId, Number(req.params.relationId)))
    } catch (err) { next(err) }
  })

  // ---------- 卷纲 / 章细纲 ----------
  router.get('/:novelId/volumes/:volumeId/plan', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json({ ok: true, plan: getVolumePlan(db, novelId, Number(req.params.volumeId)) })
    } catch (err) { next(err) }
  })

  router.put('/:novelId/volumes/:volumeId/plan', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({ sections: z.unknown().optional(), timeline: z.unknown().optional(), state: z.string().optional() }).parse(req.body ?? {})
      res.json({ ok: true, plan: saveVolumePlan(db, novelId, Number(req.params.volumeId), input) })
    } catch (err) { next(err) }
  })

  router.get('/:novelId/chapters/:chapterId/outline', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json({ ok: true, outline: getChapterOutline(db, novelId, Number(req.params.chapterId)) })
    } catch (err) { next(err) }
  })

  router.put('/:novelId/chapters/:chapterId/outline', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({ locator: z.unknown().optional(), units: z.unknown().optional(), state: z.string().optional() }).parse(req.body ?? {})
      res.json({ ok: true, outline: saveChapterOutline(db, novelId, Number(req.params.chapterId), input) })
    } catch (err) { next(err) }
  })

  // ---------- 完本 / 取消完本 ----------
  router.get('/:novelId/completion', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json({ ok: true, ...getCompletion(db, novelId) })
  })
  router.post('/:novelId/complete', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const blocking = countUnresolvedBlocking(db, novelId)
      if (blocking.count > 0) {
        res.status(409).json({
          code: 'REVIEW_BLOCKING_PENDING',
          error: `存在 ${blocking.count} 条未裁决的阻断项（strict 审读），请先在审读面板处置后再确认完本`,
          blockingCount: blocking.count
        })
        return
      }
      res.json(completeNovel(db, novelId))
    } catch (err) { next(err) }
  })
  router.post('/:novelId/uncomplete', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(cancelCompletion(db, novelId))
    } catch (err) { next(err) }
  })

  // ---------- 战役七（D176）：开书 brief（author_locked|ai_suggested）与第 3/10/30 章兑现契约 ----------
  router.get('/:novelId/brief', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json(getBrief(db, novelId))
  })

  router.put('/:novelId/brief', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        source: z.enum(['author', 'ai']).optional(),
        fields: z.array(z.object({ key: z.string().min(1), value: z.unknown().optional(), status: z.string().optional() })).max(40)
      }).parse(req.body ?? {})
      res.json(saveBrief(db, novelId, input))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/brief/:key/confirm', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(confirmBriefField(db, novelId, String(req.params.key)))
    } catch (err) { next(err) }
  })

  router.get('/:novelId/first30-promises', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    res.json(getFirst30Promises(db, novelId))
  })

  router.put('/:novelId/first30-promises', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const input = z.object({
        promises: z.array(z.object({
          chapterNo: z.number().int().min(1).max(30), content: z.string().min(1).max(1000),
          status: z.string().optional(), evidenceQuote: z.string().max(1000).optional(),
          evidenceChapterId: z.number().int().positive().nullable().optional()
        })).max(60)
      }).parse(req.body ?? {})
      res.json(saveFirst30Promises(db, novelId, input))
    } catch (err) { next(err) }
  })

  return router
}
