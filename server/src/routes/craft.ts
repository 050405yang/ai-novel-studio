/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * craft.ts —— P6 场景推演 + 事件规划 路由（只读确定性、零模型）。
 * 挂载：/api/novels
 *   GET /:novelId/craft/scene-sim?chapter=N  → simulateScenes
 *   GET /:novelId/craft/event-plan           → planEvents
 */
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { simulateScenes } from '../services/craft/sceneSim'
import { planEvents } from '../services/craft/eventPlan'
import { planPacingForVolume } from '../services/craft/pacing'
import { deconstructNovel } from '../services/craft/deconstruct'
import { buildVolumeSummaryCandidate } from '../services/story/volumeSummary'
import { analyzeImpact } from '../services/story/impactAnalysis'
import { analyzeReferenceText } from '../services/craft/referenceStudy'
import { simulate, summarizeSimulation, type PlannerInput } from '../services/craft/planner'
import { guardNovel } from './novelGuard'

const sceneQuery = z.object({ chapter: z.coerce.number().int().min(1).max(100000).optional() })
const pacingQuery = z.object({ volumeId: z.coerce.number().int().min(1).max(1000000).optional() })
const deconstructQuery = z.object({ chapter: z.coerce.number().int().min(1).max(100000).optional() })
const volumeSummaryQuery = z.object({ volumeId: z.coerce.number().int().min(1).max(1000000) })
const impactBody = z.object({
  change: z.string().min(1).max(2000),
  keywords: z.array(z.string().min(1).max(40)).max(30).optional(),
  maxChapters: z.number().int().min(1).max(200).optional(),
})
const referenceBody = z.object({ text: z.string().min(1).max(500_000) })
const plannerBody = z.object({
  world: z.record(z.string(), z.unknown()).default({}),
  agents: z.array(z.object({ id: z.string().min(1).max(80), priority: z.number().optional(), goal: z.record(z.string(), z.unknown()).optional() }).catchall(z.unknown())).max(30).default([]),
  actions: z.array(z.object({ id: z.string().max(80).optional(), by: z.string().max(80).optional(), label: z.string().max(120).optional(), cost: z.number().optional(), pre: z.record(z.string(), z.unknown()).optional(), eff: z.record(z.string(), z.unknown()).optional() }).catchall(z.unknown())).max(200).default([]),
  rounds: z.number().int().min(1).max(20).optional(),
  maxExpansions: z.number().int().min(50).max(20000).optional(),
  maxPlanSteps: z.number().int().min(1).max(40).optional(),
  variants: z.array(z.object({ label: z.string().max(80).optional(), set: z.record(z.string(), z.unknown()).default({}) })).max(10).optional()
})

export function createCraftRouter(db: DatabaseSync): Router {
  const router = Router()
  const readLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })

  router.get('/:novelId/craft/scene-sim', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = sceneQuery.parse(req.query ?? {})
      res.json(simulateScenes(db, novelId, { chapter: q.chapter }))
    } catch (err) {
      next(err)
    }
  })

  router.get('/:novelId/craft/event-plan', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(planEvents(db, novelId))
    } catch (err) {
      next(err)
    }
  })

  // 节拍板校验（网文节奏）：卷的节拍覆盖 + 张力曲线 + 爽点空窗 + 实测对差
  router.get('/:novelId/craft/pacing', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = pacingQuery.parse(req.query ?? {})
      const result = planPacingForVolume(db, novelId, q.volumeId)
      if (!result) {
        res.status(404).json({ error: 'volume not found' })
        return
      }
      res.json(result)
    } catch (err) {
      next(err)
    }
  })

  // 确定性拆书：把某章或全书正文拆成「五门骨架 + 场景曲线 + 台词指纹 + 文风指纹」（零模型、可复现）
  router.get('/:novelId/craft/deconstruct', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = deconstructQuery.parse(req.query ?? {})
      res.json(deconstructNovel(db, novelId, { chapter: q.chapter }))
    } catch (err) {
      next(err)
    }
  })

  // 卷摘要候选（确定性、零模型）：已写章摘要汇总 + 未回收伏笔 + 在场角色；不直接改正文
  router.get('/:novelId/craft/volume-summary', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = volumeSummaryQuery.parse(req.query ?? {})
      const result = buildVolumeSummaryCandidate(db, novelId, q.volumeId)
      if (!result) {
        res.status(404).json({ error: 'volume not found' })
        return
      }
      res.json(result)
    } catch (err) {
      next(err)
    }
  })

  const impactLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  router.post('/:novelId/craft/impact-analysis', impactLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = impactBody.parse(req.body ?? {})
      res.json(analyzeImpact(db, novelId, body))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/craft/reference-study', impactLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = referenceBody.parse(req.body ?? {})
      res.json({ ...analyzeReferenceText(body.text), novelId })
    } catch (err) {
      next(err)
    }
  })

  // 剧情推演（多角色 GOAP + 计划干涉检测 + 反事实；纯计算、同一输入同结果）
  const plannerLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false })
  router.post('/:novelId/craft/planner/simulate', plannerLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = plannerBody.parse(req.body ?? {})
      const sim = simulate(body as PlannerInput)
      res.json({ ok: true, novelId, ...sim, report: summarizeSimulation(sim) })
    } catch (err) {
      next(err)
    }
  })

  return router
}
