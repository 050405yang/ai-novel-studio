import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { callLlm } from '../services/llm/caller'
import { invalidatePromptCache } from '../prompts/promptAsset'

// 战役四（D170）：提示词工作台端点——全量提示词资产（分组/变量/版本/启用/恢复/试跑）
interface PromptRow {
  id: number; name: string; task_type: string; template: string; slots_json: string; notes: string
  scope: string; category: string; variables_json: string; version: number; enabled: number; original_template?: string
}
function mapPrompt(r: PromptRow): Record<string, unknown> {
  let variables: unknown = []
  try { variables = JSON.parse(r.variables_json || '[]') } catch { variables = [] }
  let slots: unknown = {}
  try { slots = JSON.parse(r.slots_json || '{}') } catch { slots = {} }
  return {
    id: r.id, name: r.name, taskType: r.task_type, template: r.template, slots, notes: r.notes,
    scope: r.scope ?? 'global', category: r.category ?? '', variables, version: Number(r.version ?? 1),
    enabled: Number(r.enabled ?? 1) === 1, length: String(r.template ?? '').length
  }
}

export function createPromptsRouter(db: DatabaseSync): Router {
  const router = Router()

  router.get('/', (req, res) => {
    const q = z.object({ category: z.string().max(40).optional(), q: z.string().max(100).optional() }).parse(req.query ?? {})
    const rows = db.prepare('SELECT * FROM prompt_asset ORDER BY category, task_type, id').all() as unknown as PromptRow[]
    let prompts = rows.map(mapPrompt)
    if (q.category) prompts = prompts.filter((p) => p.category === q.category)
    if (q.q) {
      const needle = q.q.toLowerCase()
      prompts = prompts.filter((p) => `${p.name} ${p.taskType} ${p.notes}`.toLowerCase().includes(needle))
    }
    const categories = [...new Set(rows.map((r) => r.category || 'general'))]
    res.json({ prompts, categories, total: prompts.length })
  })

  router.patch('/:id', (req, res, next) => {
    try {
      const id = Number(req.params.id)
      const input = z.object({
        template: z.string().min(1).max(60_000).optional(),
        notes: z.string().max(200).optional(),
        enabled: z.boolean().optional()
      }).parse(req.body ?? {})
      const row = db.prepare('SELECT * FROM prompt_asset WHERE id = ?').get(id) as unknown as PromptRow | undefined
      if (!row) { res.status(404).json({ error: '提示词不存在' }); return }
      const nextTemplate = input.template !== undefined ? input.template : row.template
      const nextNotes = input.notes !== undefined ? input.notes : '已编辑（工作台）'
      const nextEnabled = input.enabled !== undefined ? (input.enabled ? 1 : 0) : Number(row.enabled ?? 1)
      const changed = nextTemplate !== row.template
      const nextVersion = Number(row.version ?? 1) + (changed ? 1 : 0)
      db.prepare('UPDATE prompt_asset SET template = ?, notes = ?, enabled = ?, version = ?, original_template = CASE WHEN original_template IS NULL OR original_template = \'\' THEN ? ELSE original_template END WHERE id = ?').run(
        nextTemplate, nextNotes, nextEnabled, nextVersion, row.template, id
      )
      if (changed) {
        db.prepare('INSERT INTO prompt_asset_version (prompt_id, version, template, note) VALUES (?, ?, ?, ?)').run(id, nextVersion, nextTemplate, nextNotes)
      }
      invalidatePromptCache()
      const updated = mapPrompt(db.prepare('SELECT * FROM prompt_asset WHERE id = ?').get(id) as unknown as PromptRow)
      res.json({ ok: true, prompt: updated })
    } catch (err) { next(err) }
  })

  router.get('/:id/versions', (req, res, next) => {
    try {
      const rows = db.prepare('SELECT id, version, template, note, created_at AS createdAt FROM prompt_asset_version WHERE prompt_id = ? ORDER BY id DESC LIMIT 20').all(Number(req.params.id))
      res.json({ ok: true, versions: rows })
    } catch (err) { next(err) }
  })

  router.post('/', (req, res, next) => {
    try {
      const input = z.object({
        name: z.string().min(1).max(60), template: z.string().min(1).max(60_000),
        notes: z.string().max(200).default(''), category: z.string().max(40).default('custom'),
        variables: z.record(z.string(), z.string()).optional().default({})
      }).parse(req.body ?? {})
      const rid = db.prepare(
        `INSERT INTO prompt_asset (name, task_type, template, slots_json, notes, original_template, scope, category, variables_json, version, enabled)
         VALUES (?, 'custom', ?, ?, ?, ?, 'global', ?, ?, 1, 1)`
      ).run(input.name, input.template, JSON.stringify({ variables: input.variables }), input.notes, input.template, input.category, JSON.stringify(input.variables))
      invalidatePromptCache()
      res.status(201).json({ id: Number(rid.lastInsertRowid) })
    } catch (err) { next(err) }
  })

  router.post('/:id/restore', (req, res, next) => {
    try {
      const id = Number(req.params.id)
      const row = db.prepare("SELECT original_template, template, version FROM prompt_asset WHERE id = ? AND original_template IS NOT NULL AND original_template != ''").get(id) as
        | { original_template: string; template: string; version: number } | undefined
      if (!row) {
        res.status(400).json({ error: '该提示词无出厂模板（自定义提示词无需还原）' })
        return
      }
      const nextVersion = Number(row.version ?? 1) + 1
      db.prepare("UPDATE prompt_asset SET template = ?, notes = '已还原出厂', version = ? WHERE id = ?").run(row.original_template, nextVersion, id)
      db.prepare('INSERT INTO prompt_asset_version (prompt_id, version, template, note) VALUES (?, ?, ?, ?)').run(id, nextVersion, row.original_template, '还原出厂模板')
      invalidatePromptCache()
      res.json({ ok: true })
    } catch (err) { next(err) }
  })

  // 试跑：无可用 API Key 时明确报错，不假装能跑
  router.post('/test', async (req, res, next) => {
    try {
      const input = z.object({
        template: z.string().min(1), vars: z.record(z.string(), z.string()).default({}), model: z.string().optional()
      }).parse(req.body)
      const providers = db.prepare("SELECT COUNT(*) AS c FROM provider WHERE api_key_encrypted IS NOT NULL AND api_key_encrypted != ''").get() as { c: number }
      if (Number(providers.c) === 0) {
        res.status(400).json({ code: 'NO_API_KEY', error: '未配置 API Key，无法试跑：请先到「设置」配置供应商与 API Key（试跑不会伪造结果）' })
        return
      }
      const text = input.template.replace(/\$\{(\w+)\}/g, (m, name: string) => input.vars[name] ?? m)
      const result = await callLlm(db, 'chat', {
        messages: [{ role: 'system', content: text }, { role: 'user', content: '按上述要求输出一段测试内容（简短即可）。' }],
        maxTokens: 300
      })
      res.json({ content: result.content, model: result.model })
    } catch (err) { next(err) }
  })

  return router
}
