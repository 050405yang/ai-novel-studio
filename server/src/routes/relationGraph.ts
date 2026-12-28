// 人物关系图谱路由（专用关系图界面）：GET /api/novels/:novelId/relation/graph?chapter=&maxNodes=
//   · chapter：只分析前 N 个已写章节（剧透安全/按阅读进度切片）；
//   · 内部复用 analyzeNovelRelation(mode=all) + buildRelationGraph（只读、零模型）。
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { loadOrderedNovelChapters } from '../services/consistency/novelChapters'
import { analyzeNovelRelation } from '../services/consistency/novelRelation'
import { buildRelationGraph } from '../services/consistency/relationGraph'

const graphQuery = z.object({
  chapter: z.coerce.number().int().min(1).max(100000).optional(),
  maxNodes: z.coerce.number().int().min(2).max(60).optional()
})

export function createRelationGraphRouter(db: DatabaseSync): Router {
  const router = Router()
  const readLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  router.get('/:novelId/relation/graph', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = graphQuery.parse(req.query ?? {})
      const allRows = loadOrderedNovelChapters(db, novelId)
      const rows = q.chapter !== undefined ? allRows.slice(0, q.chapter) : allRows
      if (rows.length === 0) {
        res.json({ ok: true, novelId, nodes: [], edges: [], chains: [], checkedChapters: 0, truncated: false, message: '还没有已写正文——先写章节再查看关系图。' })
        return
      }
      const report = analyzeNovelRelation(db, novelId, { rows, mode: 'all' })
      const graph = buildRelationGraph(report, { maxNodes: q.maxNodes })
      res.json({ novelId, chapter: q.chapter ?? rows.length, totalChapters: allRows.length, ...graph })
    } catch (err) { next(err) }
  })
  return router
}
