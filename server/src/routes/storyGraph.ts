// 故事图谱路由：GET /api/novels/:novelId/story/graph?chapter=&maxNodes=&maxEdges=
//   · 实体（角色/章节/伏笔/事实/势力）+ 关系 + 原句证据 + 章号；
//   · chapter 只取前 N 个已写章（防剧透）；只读、零模型。
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { buildNovelStoryGraph } from '../services/story/storyGraph'

const graphQuery = z.object({
  chapter: z.coerce.number().int().min(1).max(100000).optional(),
  maxNodes: z.coerce.number().int().min(2).max(400).optional(),
  maxEdges: z.coerce.number().int().min(1).max(500).optional()
})

export function createStoryGraphRouter(db: DatabaseSync): Router {
  const router = Router()
  const readLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  router.get('/:novelId/story/graph', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = graphQuery.parse(req.query ?? {})
      res.json(buildNovelStoryGraph(db, novelId, q))
    } catch (err) { next(err) }
  })
  return router
}
