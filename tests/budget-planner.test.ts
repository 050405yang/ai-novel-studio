// 战役八（D177）：生成前任务预算规划（纯函数、超限 split-required、原因码与拆分点）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { planBudget } from '../server/src/services/context/budget'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'

describe('生成前任务预算规划', () => {
  it('预算充足：ready，breakdown 含草稿单元/结构化项/模板开销，splits 为空', () => {
    const p = planBudget({ jobKind: 'chapter_draft', chapterWordTarget: 2200, draftUnits: 1, structuredItems: 0, budgetLimit: 30000 })
    expect(p.decision).toBe('ready')
    expect(p.ok).toBe(true)
    expect(p.reasonCodes).toEqual([])
    expect(p.splits).toEqual([])
    expect(p.breakdown.draftUnitTokens).toBe(Math.ceil(2200 * 1.2) + 600)
    expect(p.estimatedTokens).toBe(p.breakdown.draftTokens + p.breakdown.structuredTokens + p.breakdown.templateOverhead)
  })
  it('超限：split-required + 原因码 + 可执行拆分点，拆分覆盖全部草稿单元且每批不超限', () => {
    const p = planBudget({ jobKind: 'whole_book', chapterWordTarget: 2200, draftUnits: 40, structuredItems: 30, budgetLimit: 30000 })
    expect(p.decision).toBe('split-required')
    expect(p.reasonCodes).toContain('ESTIMATED_EXCEEDS_BUDGET')
    expect(p.splits.length).toBeGreaterThan(1)
    expect(p.splits.reduce((a, s) => a + s.units, 0)).toBe(40)
    for (const s of p.splits) expect(s.units * p.breakdown.draftUnitTokens + p.breakdown.templateOverhead).toBeLessThanOrEqual(p.budgetLimit)
    expect(p.suggestion).toContain('拆为')
  })
  it('路由 POST/GET budget-plan：读取书的篇幅目标并返回预算计划', async () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('预算书')").run().lastInsertRowid)
    const app = express(); app.use(express.json()); app.use('/api/novels', createConsistencyRouter(db)); app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const post = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/context/budget-plan`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jobKind: 'review', structuredItems: 20, budgetLimit: 1500 })
      })
      expect(post.status).toBe(200)
      const j = await post.json() as { decision: string; reasonCodes: string[] }
      expect(j.decision).toBe('split-required')
      expect(j.reasonCodes.length).toBeGreaterThan(0)
      const get = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/context/budget-plan?jobKind=chapter_draft`)
      expect(get.status).toBe(200)
    } finally { server.close(); db.close() }
  })
})
