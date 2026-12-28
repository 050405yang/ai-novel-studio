/**
 * materials.ts —— 素材库路由（P6：词料库 + 热点库；全局素材，不隶属某一本书）。
 * 挂载：/api/materials
 *   GET/POST /lexicon、GET /lexicon/all、POST /lexicon/text、DELETE /lexicon/:id
 *   GET/POST /hotspots、POST /hotspots/text、DELETE /hotspots/:id
 */
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import {
  importLexicon, importLexiconText, deleteLexicon, recallLexiconStore, listLexicon,
  listHotspots, importHotspots, importHotspotsText, deleteHotspot, recallHotspotsStore,
} from '../services/story/materialsStore'
import { collectHotspots, HOTSPOT_SOURCES } from '../services/story/hotspotCollect'

const listParam = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((v) => (Array.isArray(v) ? v : v ? v.split(/[,\n]/).map((s) => s.trim()).filter(Boolean) : undefined))

const lexiconQuery = z.object({
  tags: listParam,
  kind: z.enum(['word', 'phrase', 'sentence', 'name', 'idea']).optional(),
  query: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
})

const hotspotQuery = z.object({
  tags: listParam,
  query: z.string().max(200).optional(),
  since: z.string().max(20).optional(),
  until: z.string().max(20).optional(),
  category: z.enum(['title', 'society', 'meme', 'history', 'other']).optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
})

const lexiconBody = z.object({ entries: z.array(z.record(z.string(), z.unknown())).max(500) })
const lexiconTextBody = z.object({ text: z.string().max(200_000) })
const hotspotBody = z.object({ cards: z.array(z.record(z.string(), z.unknown())).max(500) })
const hotspotTextBody = z.object({ text: z.string().max(200_000) })
const hotspotCollectBody = z.object({
  source: z.string().min(1).max(40),
  keyword: z.string().max(60).optional(),
  limit: z.number().int().min(1).max(30).optional(),
  category: z.enum(['title', 'society', 'meme', 'history', 'other']).optional(),
  date: z.string().max(20).optional()
})

export function createMaterialsRouter(db: DatabaseSync): Router {
  const router = Router()
  // P0-4：素材库写路由限流（CodeQL js/missing-rate-limiting；仿 settings.ts:41 写法）
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  const textImportLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false })

  router.get('/lexicon', (req, res, next) => {
    try {
      const q = lexiconQuery.parse(req.query ?? {})
      res.json(recallLexiconStore(db, q))
    } catch (err) { next(err) }
  })

  router.post('/lexicon', writeLimit, (req, res, next) => {
    try {
      const body = lexiconBody.parse(req.body ?? {})
      const r = importLexicon(db, body.entries)
      res.status(r.ok ? 201 : 400).json(r)
    } catch (err) { next(err) }
  })

  router.get('/lexicon/all', (_req, res, next) => {
    try { res.json({ entries: listLexicon(db) }) } catch (err) { next(err) }
  })

  router.post('/lexicon/text', textImportLimit, (req, res, next) => {
    try {
      const body = lexiconTextBody.parse(req.body ?? {})
      const r = importLexiconText(db, body.text)
      res.status(r.ok ? 201 : 400).json(r)
    } catch (err) { next(err) }
  })

  router.delete('/lexicon/:id', writeLimit, (req, res, next) => {
    try {
      const ok = deleteLexicon(db, String(req.params.id))
      if (!ok) { res.status(404).json({ error: 'lexicon entry not found' }); return }
      res.json({ ok: true })
    } catch (err) { next(err) }
  })

  router.get('/hotspots', (req, res, next) => {
    try {
      const q = hotspotQuery.parse(req.query ?? {})
      res.json(recallHotspotsStore(db, q))
    } catch (err) { next(err) }
  })

  router.get('/hotspots/all', (_req, res, next) => {
    try { res.json({ cards: listHotspots(db) }) } catch (err) { next(err) }
  })

  router.post('/hotspots', writeLimit, (req, res, next) => {
    try {
      const body = hotspotBody.parse(req.body ?? {})
      const r = importHotspots(db, body.cards)
      res.status(r.ok ? 201 : 400).json(r)
    } catch (err) { next(err) }
  })

  router.post('/hotspots/text', textImportLimit, (req, res, next) => {
    try {
      const body = hotspotTextBody.parse(req.body ?? {})
      const r = importHotspotsText(db, body.text)
      res.status(r.ok ? 201 : 400).json(r)
    } catch (err) { next(err) }
  })

  // 热点库联网采集：只访问固定白名单源；采集→合并去重→入库（只存卡片摘要，不写正文）
  const collectLimit = rateLimit({ windowMs: 60_000, limit: 6, standardHeaders: true, legacyHeaders: false })
  router.post('/hotspots/collect', collectLimit, async (req, res, next) => {
    try {
      const body = hotspotCollectBody.parse(req.body ?? {})
      if (!HOTSPOT_SOURCES[body.source]) {
        res.status(400).json({ ok: false, code: 'HOTSPOT_SOURCE_UNKNOWN', error: `未知采集源；可用 ${Object.keys(HOTSPOT_SOURCES).join(' / ')}` })
        return
      }
      const r = await collectHotspots({ ...body, existing: listHotspots(db) })
      if (!r.ok) {
        res.status(502).json({ ok: false, code: r.code, error: r.report })
        return
      }
      const saved = importHotspots(db, r.cards)
      if (!saved.ok) {
        res.status(400).json({ ok: false, error: '采集结果写库校验失败', problems: saved.problems })
        return
      }
      res.json({ ok: true, source: body.source, fetched: r.fetched, added: r.added, skipped: r.skipped, total: r.cards.length, report: r.report })
    } catch (err) { next(err) }
  })

  router.delete('/hotspots/:id', writeLimit, (req, res, next) => {
    try {
      const ok = deleteHotspot(db, String(req.params.id))
      if (!ok) { res.status(404).json({ error: 'hotspot not found' }); return }
      res.json({ ok: true })
    } catch (err) { next(err) }
  })

  return router
}
