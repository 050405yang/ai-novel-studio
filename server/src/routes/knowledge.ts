/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * routes/knowledge.ts —— 信息可见性知识层 + 多角色场景推演视角包（只读分析 + 显式写入）。
 * 挂载：/api/novels
 *   GET  /:novelId/knowledge?chapter=N                 → 规则 + 推导矩阵 + 审计 + 知识包 + 正文扫描
 *   POST /:novelId/knowledge/rules                     → 整表保存规则（归一化校验，失败不改）
 *   POST /:novelId/knowledge/cognition                 → 追加认知行
 *   GET  /:novelId/story/simulation?chapter=N          → 逐角色视角包（他人不知道的显式隔离）
 */
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { knowledgeReport, saveKnowledgeLedger, addCognition, getKnowledgeLedger, listCognition } from '../services/story/novelKnowledge'
import { buildSceneSimulation } from '../services/story/simulation'
import { deriveKnowledge } from '../services/story/knowledge'
import { loadOrderedNovelChapters } from '../services/consistency/novelChapters'

const chapterQuery = z.object({ chapter: z.coerce.number().int().min(1).max(100000).optional() })
const simulationQuery = z.object({
  chapter: z.coerce.number().int().min(1).max(100000).optional(),
  characterIds: z.string().max(2000).optional()
})
const rulesBody = z.object({
  groups: z.record(z.string(), z.array(z.string())).optional(),
  rules: z.array(z.record(z.string(), z.unknown())).max(500).default([])
})
const cognitionBody = z.object({
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(200)
})

export function createKnowledgeRouter(db: DatabaseSync): Router {
  const router = Router()
  const readLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false })

  router.get('/:novelId/knowledge', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = chapterQuery.parse(req.query ?? {})
      res.json(knowledgeReport(db, novelId, { chapter: q.chapter }))
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/knowledge/rules', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = rulesBody.parse(req.body ?? {})
      const saved = saveKnowledgeLedger(db, novelId, { groups: body.groups ?? {}, rules: body.rules })
      if (!saved.ok) {
        res.status(400).json({ ok: false, error: '可见性规则校验失败', problems: saved.problems })
        return
      }
      res.json(saved)
    } catch (err) {
      next(err)
    }
  })

  router.post('/:novelId/knowledge/cognition', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = cognitionBody.parse(req.body ?? {})
      const added = addCognition(db, novelId, body.items)
      if (!added.ok) {
        res.status(400).json({ ok: false, error: '认知行校验失败', problems: added.problems })
        return
      }
      res.status(201).json(added)
    } catch (err) {
      next(err)
    }
  })

  // 多角色场景推演视角包：逐角色「亲历事件 / 知道 / 不知道 / 目标 / 冲突」（只装配，不生成正文）
  router.get('/:novelId/story/simulation', readLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const q = simulationQuery.parse(req.query ?? {})
      const rows = loadOrderedNovelChapters(db, novelId)
      const at = q.chapter !== undefined && q.chapter >= 1 && q.chapter <= rows.length ? q.chapter : rows.length
      const chapterRow = rows[at - 1]
      let goal: Record<string, unknown> = {}
      try { goal = JSON.parse(String((chapterRow as unknown as { goal_json?: string })?.goal_json ?? '{}')) as Record<string, unknown> } catch { goal = {} }

      const chars = db.prepare('SELECT id, name, profile_json FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as unknown as Array<{ id: number; name: string; profile_json: string }>
      const characters = chars.map((c) => {
        let profile: Record<string, unknown> = {}
        try { profile = JSON.parse(c.profile_json || '{}') as Record<string, unknown> } catch { profile = {} }
        const desc = [profile.identity, profile.personality].filter(Boolean).join('；')
        const goals = profile.goal ? [String(profile.goal)] : []
        return { id: String(c.id), name: c.name, summary: desc, goals }
      })
      const events = db.prepare('SELECT id, title, content, chapter_id FROM timeline_event WHERE novel_id = ? ORDER BY id LIMIT 200').all(novelId) as unknown as Array<{ id: number; title: string; content: string; chapter_id: number | null }>

      const ledger = getKnowledgeLedger(db, novelId)
      const cognition = listCognition(db, novelId)
      const characterIds = q.characterIds
        ? q.characterIds.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)
        : undefined
      const perspective: Record<string, { knows: string[]; unknown: string[] }> = {}
      for (const c of characters) {
        const derived = deriveKnowledge(ledger, { cognition, cast: [c.name], chapter: at })
        perspective[c.id] = {
          knows: derived.rows.filter((r) => r.state === 'knows').map((r) => r.info),
          unknown: derived.rows.filter((r) => r.state === 'must-not-know').map((r) => r.info)
        }
      }
      const result = buildSceneSimulation({
        characters,
        characterIds,
        events: events.map((e) => ({ id: `ev:${e.id}`, title: e.title || e.content.slice(0, 60), summary: e.content, status: 'planned', chapter: e.chapter_id ? 0 : null })),
        goal: String(goal.goal ?? goal.summary ?? ''),
        conflict: String(goal.conflict ?? ''),
        setting: String(goal.setting ?? ''),
        perspective
      })
      res.json({ ok: true, novelId, chapter: at, ...result })
    } catch (err) {
      next(err)
    }
  })

  return router
}
