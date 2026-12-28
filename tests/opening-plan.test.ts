// 战役七（D176）：开篇套路表 + 黄金三章规划（保存/读取/联动建议/路由）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { OPENING_TEMPLATES, buildOpeningPlanData, getOpeningPlan, saveOpeningPlan } from '../server/src/services/craft/openingPlan'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  const novelId = Number(db.prepare("INSERT INTO novel (title, framing_json) VALUES ('开篇书', ?)").run(JSON.stringify({ genre: '都市悬疑' })).lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  for (let n = 1; n <= 3; n++) db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, '', 'planned')").run(novelId, volId, `第${n}章`)
  return db
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use('/api/novels', createConsistencyRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}

describe('开篇套路与三章规划', () => {
  it('4 种自写开篇套路，字段齐全且 id 唯一', () => {
    expect(OPENING_TEMPLATES.length).toBe(4)
    expect(new Set(OPENING_TEMPLATES.map((t) => t.id)).size).toBe(4)
    for (const t of OPENING_TEMPLATES) {
      expect(t.name && t.premise && t.caution).toBeTruthy()
      expect(t.beats.length).toBe(3)
      expect(t.genres.length).toBeGreaterThan(0)
    }
  })

  it('buildOpeningPlanData 生成三章规划（定位/必现/钩子类型/字数目标/冲突等级）并绑定章节；保存后可读', () => {
    const db = makeDb()
    const novelId = 1
    const data = buildOpeningPlanData(db, novelId, 'crisis_cold')
    expect(data.chapters.length).toBe(3)
    expect(data.chapters.map((c) => c.chapterNo)).toEqual([1, 2, 3])
    expect(data.chapters.every((c) => c.chapterId !== null)).toBe(true)
    expect(data.chapters.every((c) => c.positioning && c.mustInclude.length > 0 && c.wordTarget > 0)).toBe(true)
    expect(data.chapters.every((c) => c.conflictLevel >= 1 && c.conflictLevel <= 5)).toBe(true)
    expect(data.chapters[0].openingHookType).toBeTruthy()
    expect(data.chapters[0].endingHookType).toBeTruthy()
    saveOpeningPlan(db, novelId, 'crisis_cold')
    const got = getOpeningPlan(db, novelId)
    expect(got.saved).toBe(true)
    expect(got.plan?.templateId).toBe('crisis_cold')
    expect(got.templates.length).toBe(4)
    expect(got.hookTypes.length).toBeGreaterThanOrEqual(10)
    db.close()
  })

  it('未知套路 400；未保存时 GET 给出缺失建议；POST 保存 + GET 读取并联动体检', async () => {
    const db = makeDb()
    expect(() => buildOpeningPlanData(db, 1, 'nope')).toThrow()
    await withServer(db, async (base) => {
      const empty = await (await fetch(`${base}/1/opening-plan`)).json() as { saved: boolean; suggestions: Array<{ code: string }> }
      expect(empty.saved).toBe(false)
      expect(empty.suggestions.map((s) => s.code)).toContain('OPENING_PLAN_MISSING')
      const bad = await fetch(`${base}/1/opening-plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ template: 'nope' }) })
      expect(bad.status).toBe(400)
      const ok = await fetch(`${base}/1/opening-plan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ template: 'mystery_hook' }) })
      expect(ok.status).toBe(200)
      const body = await ok.json() as { saved: boolean; plan: { chapters: unknown[] } }
      expect(body.saved).toBe(true)
      expect(body.plan.chapters.length).toBe(3)
      const got = await (await fetch(`${base}/1/opening-plan`)).json() as { saved: boolean; goldenThree: { chapterCount: number } }
      expect(got.saved).toBe(true)
      expect(got.goldenThree.chapterCount).toBe(0)
    })
    db.close()
  })
})
