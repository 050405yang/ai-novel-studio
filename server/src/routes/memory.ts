// 长期记忆路由（P0 熔炼）：/api/novels（用 long-memory 与既有回灌记忆面 /:novelId/memory 区分）
//   GET    /:novelId/long-memory?owner=&kind=     列出作者级（跨书）+ 本书级记忆
//   POST   /:novelId/long-memory                  手动记录（owner=author 存 novel_id=0 跨书共享）
//   DELETE /:novelId/long-memory/:entryId         删除
//   POST   /:novelId/long-memory/sync             从 fact/ledger_entry 确定性沉淀本书记忆（幂等）
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { listMemory, upsertMemory, deleteMemory, syncBookMemoryFromState } from '../services/story/memory'

const listQuery = z.object({
  owner: z.enum(['author', 'book']).optional(),
  kind: z.string().max(30).optional(),
  layer: z.enum(['book', 'genre', 'workflow']).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional()
})
const writeBody = z.object({
  owner: z.enum(['author', 'book']).optional().default('book'),
  kind: z.string().min(1).max(30),
  text: z.string().min(1).max(2000),
  source: z.string().max(80).optional(),
  chapterId: z.coerce.number().int().min(1).nullable().optional(),
  note: z.string().max(300).optional(),
  layer: z.enum(['book', 'genre', 'workflow']).optional()
})

export function createMemoryRouter(db: DatabaseSync): Router {
  const router = Router()
  const readLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })

  router.get('/:novelId/long-memory', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = listQuery.parse(req.query ?? {})
      res.json({ ok: true, novelId, entries: listMemory(db, novelId, q) })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/long-memory', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = writeBody.parse(req.body ?? {})
      res.status(201).json(upsertMemory(db, novelId, body))
    } catch (err) { next(err) }
  })

  router.delete('/:novelId/long-memory/:entryId', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const entryId = Number(req.params.entryId)
      res.json(deleteMemory(db, novelId, entryId))
    } catch (err) { next(err) }
  })

  router.post('/:novelId/long-memory/sync', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(syncBookMemoryFromState(db, novelId))
    } catch (err) { next(err) }
  })

  return router
}
