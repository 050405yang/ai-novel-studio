import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { rateLimit } from 'express-rate-limit'
import { z } from 'zod'
import { guardNovel } from './novelGuard'
import { applyPolishBatches, POLISH_BATCHES, type PolishBatch, type PolishChange, type PolishResult } from '../services/polish/rules'
import { checkFidelity } from '../services/polish/fidelity'
import { diffLines } from '../services/diff'
import { createProposal } from '../services/consistency/proposals'
import { advanceStageSafely } from '../services/settle/stage'
import { persistSnapshotVersion } from '../services/chapterGeneration/persistence'
import { getPlatformProfile, PLATFORM_RULE_NOTICE, type PlatformProfile } from '../data/platformProfiles'
import { publishPlatformKey, buildPlatformBrief } from '../services/publish/publishKit'
import {
  STYLE_SCENE_TYPES, listStyleSamples, addStyleSample, rateStyleSample, deleteStyleSample
} from '../services/style/samples'
import { getPromptTemplate } from '../prompts/promptAsset'
import { POLISH_PROMPT_SEEDS } from '../prompts/seedAssets'
import { polishBatchWithLlm, POLISH_BATCH_KINDS, POLISH_DEFAULT_MAX_TOKENS, type PolishCallContext, type PolishMessage } from '../services/polish/llmPolish'
import { callLlmJson } from '../services/jsonSafe'

// 战役三（D169）：润色三批预览/应用、去AI味 diff 提案、风格样本 7 场景 CRUD
export function createPolishRouter(db: DatabaseSync): Router {
  const router = Router()
  const writeLimit = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false })
  const batchesSchema = z.array(z.enum(POLISH_BATCHES)).min(1).optional()
  // D172：保真核对的专名表（角色/世界书条目的名称与别名）
  const protectedFor = (novelId: number): Array<{ name: string; aliases: string[] }> => {
    const parse = (raw: unknown): string[] => { try { const v = JSON.parse(String(raw ?? '[]')); return Array.isArray(v) ? v.map(String) : [] } catch { return [] } }
    const chars = db.prepare('SELECT name, aliases_json FROM character WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
    const entries = db.prepare('SELECT name, aliases_json FROM world_entry WHERE novel_id = ?').all(novelId) as Array<{ name: string; aliases_json: string }>
    return [...chars, ...entries].map((r) => ({ name: r.name, aliases: parse(r.aliases_json) }))
  }

  // 预览与应用必须用相同的决策。模型保留原文是有效结果，仅执行失败才回退规则。
  const evaluatePolish = async (
    novelId: number,
    before: string,
    profile: PlatformProfile,
    { engine, batches }: { engine?: 'rule' | 'llm'; batches?: PolishBatch[] }
  ): Promise<{ degraded: boolean; result: PolishResult }> => {
    const rules = (degraded: boolean) => ({ degraded, result: applyPolishBatches(before, batches, profile) })
    if (engine !== 'llm') return rules(false)
    const protectedNames = protectedFor(novelId)
    const kinds: PolishBatch[] = batches && batches.length ? [...batches] : [...POLISH_BATCH_KINDS]
    const deps = {
      getTemplate: (taskType: string) => getPromptTemplate(db, taskType, POLISH_PROMPT_SEEDS[taskType] ?? ''),
      callJson: (messages: PolishMessage[], ctx: PolishCallContext) =>
        callLlmJson(db, 'extraction', { novelId, messages, maxTokens: POLISH_DEFAULT_MAX_TOKENS }, (o) => o, 'polish-' + ctx.batchKind),
      platformProfile: buildPlatformBrief(db, profile),
      checkFidelity: (b: string, a: string) => checkFidelity(b, a, protectedNames)
    }
    let current = before
    const changes: PolishChange[] = []
    try {
      for (const kind of kinds) {
        const r = await polishBatchWithLlm(deps, { content: current, before: current }, kind)
        if (r.degraded) return rules(true)
        if (r.content !== current) {
          changes.push({ batch: kind, rule: 'llm', from: current, to: r.content })
          current = r.content
        }
      }
    } catch {
      return rules(true)
    }
    return { degraded: false, result: { text: current, changes } }
  }

  router.post('/:novelId/chapters/:chapterId/polish/preview', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const body = z.object({ batches: batchesSchema, engine: z.enum(['rule', 'llm']).optional() }).parse(req.body ?? {})
      const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string } | undefined
      if (!ch) { res.status(404).json({ error: '章节不存在' }); return }
      const before = String(ch.content ?? '')
      const profile = getPlatformProfile(publishPlatformKey(db, novelId))
      const { result, degraded } = await evaluatePolish(novelId, before, profile, body)
      res.json({
        ...(body.engine === 'llm' ? { engine: 'llm' as const, degraded } : {}),
        ok: true, chapterId, before, after: result.text, changed: result.text !== before,
        changes: result.changes.slice(0, 200),
        diff: diffLines(before, result.text),
        fidelity: checkFidelity(before, result.text, protectedFor(novelId)),
        platform: { key: profile.key, name: profile.name, status: profile.status, note: profile.note, ruleNotice: PLATFORM_RULE_NOTICE },
        batches: STYLE_SCENE_TYPES.length > 0 ? POLISH_BATCHES : POLISH_BATCHES
      })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/polish/apply', writeLimit, async (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const body = z.object({ batches: batchesSchema, expectedContent: z.string().optional(), expectedAfter: z.string().optional(), engine: z.enum(['rule', 'llm']).optional() }).parse(req.body ?? {})
      const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { content: string } | undefined
      if (!ch) { res.status(404).json({ error: '章节不存在' }); return }
      const before = String(ch.content ?? '')
      if (body.expectedContent !== undefined && body.expectedContent !== before) {
        res.status(409).json({ code: 'CHAPTER_CONTENT_CONFLICT', error: '正文已变化，请重新预览润色结果' })
        return
      }
      const profile = getPlatformProfile(publishPlatformKey(db, novelId))
      const { result, degraded } = await evaluatePolish(novelId, before, profile, body)
      if (body.expectedAfter !== undefined && body.expectedAfter !== result.text) {
        res.status(409).json({ code: 'POLISH_PREVIEW_CHANGED', error: '润色结果与预览不一致，请重新预览' })
        return
      }
      const changed = result.text !== before
      if (changed && !result.text.trim()) { res.status(409).json({ error: '润色会清空正文，已停止应用' }); return }
      const wordCount = (result.text.match(/[\u4e00-\u9fff]/g) ?? []).length
      const response = {
        ...(body.engine === 'llm' ? { engine: 'llm' as const, degraded } : {}),
        ok: true, changed, content: result.text, wordCount, changes: changed ? result.changes.slice(0, 200) : [],
        ...(changed ? { diff: diffLines(before, result.text) } : {}),
        fidelity: checkFidelity(before, result.text, protectedFor(novelId)),
        platform: { key: profile.key, name: profile.name, status: profile.status, note: profile.note, ruleNotice: PLATFORM_RULE_NOTICE }
      }
      // 模型可能等待数秒。只在等待结束后加写锁，连同无改动的结果也必须复核底稿。
      let versionId: number | undefined
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId)
        if (current?.content !== before) {
          throw Object.assign(new Error('正文已变化，请重新预览润色结果'), { status: 409, code: 'CHAPTER_CONTENT_CONFLICT' })
        }
        if (changed) {
          versionId = persistSnapshotVersion(db, chapterId, before, '润色前快照')
          // N1：整章模型替换覆盖来源，局部格式清理与降级规则保留既有来源。
          if (body.engine === 'llm' && !degraded) {
            db.prepare("UPDATE chapter SET content = ?, word_count = ?, ai_words = ?, human_words = 0, updated_at = datetime('now') WHERE id = ? AND novel_id = ?")
              .run(result.text, wordCount, wordCount, chapterId, novelId)
          } else {
            db.prepare("UPDATE chapter SET content = ?, word_count = ?, updated_at = datetime('now') WHERE id = ? AND novel_id = ?")
              .run(result.text, wordCount, chapterId, novelId)
          }
        }
        db.exec('COMMIT')
      } catch (err) { db.exec('ROLLBACK'); throw err }
      if (changed) {
        try { advanceStageSafely(db, chapterId, 'polished', { by: 'polish' }) } catch { /* 阶段不阻断 */ }
      }
      res.json({ ...response, versionId })
    } catch (err) { next(err) }
  })

  router.post('/:novelId/chapters/:chapterId/deslop/proposal', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const chapterId = Number(req.params.chapterId)
      const body = z.object({ quote: z.string().min(1).max(300), hint: z.string().max(200).optional(), expectedContent: z.string().optional() }).parse(req.body ?? {})
      const proposal = createProposal(db, novelId, { chapterId, quote: body.quote, hint: body.hint ?? '去 AI 味确定性清理', expectedContent: body.expectedContent })
      res.status(201).json({ ok: true, proposal, diff: diffLines(proposal.beforeText, proposal.afterText) })
    } catch (err) { next(err) }
  })

  // ---------- 风格样本（7 场景） ----------
  router.get('/:novelId/style-samples', (req, res) => {
    const novelId = guardNovel(db, req.params.novelId, res)
    if (novelId == null) return
    const sceneType = typeof req.query.sceneType === 'string' && STYLE_SCENE_TYPES.some((s) => s.key === req.query.sceneType) ? req.query.sceneType : undefined
    res.json({ ok: true, novelId, sceneTypes: STYLE_SCENE_TYPES, samples: listStyleSamples(db, novelId, sceneType) })
  })

  router.post('/:novelId/style-samples', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({
        sceneType: z.enum(STYLE_SCENE_TYPES.map((s) => s.key) as [string, ...string[]]),
        text: z.string().min(1).max(5000),
        chapterId: z.number().int().positive().nullable().optional(),
        score: z.number().min(0).max(100).optional(),
        tags: z.array(z.string().max(30)).max(20).optional(),
        source: z.string().max(40).optional()
      }).parse(req.body ?? {})
      res.status(201).json({ ok: true, sample: addStyleSample(db, novelId, body) })
    } catch (err) { next(err) }
  })

  router.patch('/:novelId/style-samples/:id', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      const body = z.object({ score: z.number().min(0).max(100) }).parse(req.body ?? {})
      res.json({ ok: true, sample: rateStyleSample(db, novelId, Number(req.params.id), body.score) })
    } catch (err) { next(err) }
  })

  router.delete('/:novelId/style-samples/:id', writeLimit, (req, res, next) => {
    try {
      const novelId = guardNovel(db, req.params.novelId, res)
      if (novelId == null) return
      res.json(deleteStyleSample(db, novelId, Number(req.params.id)))
    } catch (err) { next(err) }
  })

  return router
}
