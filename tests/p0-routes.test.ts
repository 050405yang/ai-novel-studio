// P0 熔炼 API 路由：review/run|rounds|findings、memory、context-preview manifest
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createReviewRouter } from '../server/src/routes/review'
import { createMemoryRouter } from '../server/src/routes/memory'
import { registerChapterSearchRoutes } from '../server/src/routes/chapters/search'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createReviewRouter(db))
  app.use('/api/novels', createMemoryRouter(db))
  const chapterRouter = express.Router()
  registerChapterSearchRoutes(chapterRouter, db)
  app.use('/api/novels', chapterRouter)
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

describe('P0 熔炼路由', () => {
  it('review run → findings → PATCH 处置（保留需理由）→ rounds', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '审读路由测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const chapterId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, '第1章', '摘要', '{}', '他说,好。', 'written')").run(novelId, volId).lastInsertRowid)
    await withServer(db, async (base) => {
      const run = await fetch(`${base}/api/novels/${novelId}/review/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId, strict: true })
      })
      expect(run.status).toBe(200)
      const body = (await run.json()) as { ok: boolean; round: { id: number; findings: Array<{ id: number; code: string; blocking: boolean }> }; counts: Record<string, number> }
      expect(body.ok).toBe(true)
      expect(body.round.findings.length).toBeGreaterThan(0)
      const f = body.round.findings[0]
      expect(typeof f.id).toBe('number')

      const noReason = await fetch(`${base}/api/novels/${novelId}/review/findings/${f.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disposition: 'retained', reason: '' })
      })
      expect(noReason.status).toBe(400)
      expect(((await noReason.json()) as { error: string }).error).toContain('理由')

      const okPatch = await fetch(`${base}/api/novels/${novelId}/review/findings/${f.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disposition: 'retained', reason: '作者决定保留' })
      })
      expect(okPatch.status).toBe(200)
      expect(((await okPatch.json()) as { finding: { disposition: string } }).finding.disposition).toBe('retained')

      const rounds = await fetch(`${base}/api/novels/${novelId}/review/rounds?chapterId=${chapterId}&limit=5`)
      expect(rounds.status).toBe(200)
      const rBody = (await rounds.json()) as { rounds: Array<{ id: number; findings: Array<{ disposition: string }> }> }
      expect(rBody.rounds[0].id).toBe(body.round.id)
      expect(rBody.rounds[0].findings[0].disposition).toBe('retained')

      expect((await fetch(`${base}/api/novels/${novelId}/review/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId: 99999 }) })).status).toBe(404)
    })
    db.close()
  })

  it('memory POST/GET/DELETE/SYNC；context-preview 返回 manifest 段', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '记忆路由测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const chapterId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, '第1章', '摘要', '{}', '他来到渡口，风吹过水面。', 'written')").run(novelId, volId).lastInsertRowid)
    db.prepare('INSERT INTO fact (novel_id, chapter_id, content, confirmed) VALUES (?, ?, ?, 1)').run(novelId, chapterId, '主角的玉佩来自旧观星台')
    await withServer(db, async (base) => {
      const add = await fetch(`${base}/api/novels/${novelId}/long-memory`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'author', kind: 'style', text: '多写短句' })
      })
      expect(add.status).toBe(201)
      const added = (await add.json()) as { entry: { id: number; owner: string } }
      expect(added.entry.owner).toBe('author')

      const bad = await fetch(`${base}/api/novels/${novelId}/long-memory`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: 'author', kind: 'fact', text: 'x' })
      })
      expect(bad.status).toBe(400)

      const sync = await fetch(`${base}/api/novels/${novelId}/long-memory/sync`, { method: 'POST' })
      expect(sync.status).toBe(200)
      const sBody = (await sync.json()) as { facts: number }
      expect(sBody.facts).toBe(1)

      const list = await fetch(`${base}/api/novels/${novelId}/long-memory`)
      const lBody = (await list.json()) as { entries: Array<{ id: number; kind: string; owner: string }> }
      expect(lBody.entries.length).toBe(2)
      expect(lBody.entries.some((e) => e.owner === 'author')).toBe(true)
      expect(lBody.entries.some((e) => e.kind === 'fact')).toBe(true)

      const del = await fetch(`${base}/api/novels/${novelId}/long-memory/${added.entry.id}`, { method: 'DELETE' })
      expect(((await del.json()) as { deleted: boolean }).deleted).toBe(true)

      const preview = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/context-preview`)
      expect(preview.status).toBe(200)
      const pBody = (await preview.json()) as { sections: Array<{ key: string; label: string; chars: number; tokens: number; source: string; version: string; completeness: string }>; totalTokens: number; budgetLimit: number }
      const mem = pBody.sections.find((s) => s.key === 'memory')
      expect(mem).toBeTruthy()
      expect(mem?.completeness).toBe('full')
      expect(mem?.source).toBe('memory_entry')
      const task = pBody.sections.find((s) => s.key === 'task')
      expect(task?.completeness).toBe('full')
      expect(pBody.sections.some((s) => s.completeness === 'empty')).toBe(true)
    })
    db.close()
  })
})
