// 章节执行路由：手动创建章节（P23 批3 N2，空章后续可生成/编辑）
import type { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { createChapter } from '../../services/chapterCreate'

export function registerChapterCreateRoutes(router: Router, db: DatabaseSync): void {
  router.post('/:novelId/chapters', (req, res, next) => {
    try {
      const novelId = Number(req.params.novelId)
      const input = z
        .object({
          title: z.string().max(200).default(''),
          volumeId: z.number().int().positive().nullable().optional(),
          operationId: z.string().trim().min(1).max(200).optional()
        })
        .parse(req.body ?? {})
      const result = createChapter(db, novelId, input)
      res.status(result.replayed ? 200 : 201).json(result)
    } catch (err) {
      next(err)
    }
  })
}
