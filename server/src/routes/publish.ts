// 战役五（D174）：发布资料 / 平台检查 / 平台格式润色 路由
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import {
  adoptPublishField, generatePublishKit, getPublishKit, runPublishCheck, savePublishKit
} from '../services/publish/publishKit'
import { polishNovelPlatform } from '../services/publish/platformPolish'

export function createPublishRouter(db: DatabaseSync): Router {
  const router = Router()
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const fieldSchema = z.object({
    key: z.string().min(1).max(40),
    value: z.string().max(8000).optional(),
    status: z.enum(['suggested', 'confirmed', 'needs_verify', 'blank']).optional(),
    source: z.enum(['author', 'ai', 'rule', '']).optional()
  })

  router.get('/:novelId/publish-kit', (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(getPublishKit(db, novelId))
    } catch (err) { next(err) }
  })

  router.put('/:novelId/publish-kit', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({
        platform: z.string().max(20).optional(),
        fields: z.array(fieldSchema).max(20).optional()
      }).parse(req.body ?? {})
      const kit = savePublishKit(db, novelId, body)
      res.json({ ok: true, kit })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/publish-kit/adopt', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ key: z.string().min(1).max(40), source: z.enum(['author', 'ai']).optional() }).parse(req.body ?? {})
      const field = adoptPublishField(db, novelId, body.key, body.source ?? 'author')
      res.json({ ok: true, field })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/publish-kit/generate', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ platform: z.string().max(20).optional() }).parse(req.body ?? {})
      const result = await generatePublishKit(db, novelId, body.platform)
      res.json({ ok: true, kit: result.kit, generated: result.generated })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/publish-check', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({
        platform: z.string().max(20).optional(),
        chapterIds: z.array(z.number().int().positive()).max(2000).optional()
      }).parse(req.body ?? {})
      res.json(runPublishCheck(db, novelId, body))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/publish-polish', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({
        platform: z.string().max(20).optional(),
        chapterIds: z.array(z.number().int().positive()).max(2000).optional(),
        apply: z.boolean().optional()
      }).parse(req.body ?? {})
      res.json(polishNovelPlatform(db, novelId, body))
    } catch (err) { next(err) }
  })

  return router
}
