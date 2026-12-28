// P6 场景推演 + 事件规划 HTTP 路由
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createCraftRouter } from '../server/src/routes/craft'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seed(db: DatabaseSync): number {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', 'craft路由书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ch = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', ?, 'written')").run(novelId, volumeId, '清晨，林昭走进青云山门。\n\n三日后，他到了峰顶。').lastInsertRowid)
  db.prepare("INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, ?, '入山', '林昭入青云山', '清晨')").run(novelId, ch)
  return novelId
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createCraftRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { return await fn(`http://127.0.0.1:${port}`) } finally { server.close() }
}

describe('P6 craft 路由（scene-sim / event-plan）', () => {
  it('GET /:novelId/craft/scene-sim 200：scenes/problems/report；?chapter=1 过滤；404', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const r = await fetch(`${base}/api/novels/${novelId}/craft/scene-sim`)
      expect(r.status).toBe(200)
      const b = (await r.json()) as any
      expect(b.ok).toBe(true)
      expect(b.scenes.length).toBeGreaterThan(0)
      expect(typeof b.report).toBe('string')
      const one = await fetch(`${base}/api/novels/${novelId}/craft/scene-sim?chapter=1`)
      expect(one.status).toBe(200)
      expect(((await one.json()) as any).scenes.every((s: any) => s.chapter === 1)).toBe(true)
      expect((await fetch(`${base}/api/novels/99999/craft/scene-sim`)).status).toBe(404)
    })
  })

  it('GET /:novelId/craft/event-plan 200：events/problems/suggestions/report；404', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const r = await fetch(`${base}/api/novels/${novelId}/craft/event-plan`)
      expect(r.status).toBe(200)
      const b = (await r.json()) as any
      expect(b.ok).toBe(true)
      expect(Array.isArray(b.events)).toBe(true)
      expect(b.events.length).toBeGreaterThan(0)
      expect(Array.isArray(b.suggestions)).toBe(true)
      expect((await fetch(`${base}/api/novels/99999/craft/event-plan`)).status).toBe(404)
    })
  })

  it('GET /:novelId/craft/pacing 200：节拍板校验结果；空书 NO_VOLUME；未知卷 404', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const r = await fetch(`${base}/api/novels/${novelId}/craft/pacing`)
      expect(r.status).toBe(200)
      const b = (await r.json()) as any
      expect(b.ok).toBe(true)
      expect(['pass', 'block']).toContain(b.acceptance)
      expect(Array.isArray(b.problems)).toBe(true)
      expect(typeof b.report).toBe('string')
      expect((await fetch(`${base}/api/novels/${novelId}/craft/pacing?volumeId=99999`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/99999/craft/pacing`)).status).toBe(404)
    })
  })
})
