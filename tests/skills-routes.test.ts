// 技能路由 API（solutions.ts）：GET/POST/PATCH/DELETE /api/skills 与 tags 字段
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSolutionsRouter } from '../server/src/routes/solutions'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api', createSolutionsRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

describe('技能路由 API（/api/skills）', () => {
  it('GET 返回 tags；POST 建新技能带 tags；PATCH 改 name/description/body_md/tags；404 校验', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const list = (await (await fetch(`${base}/api/skills`)).json()) as { skills: Array<{ name: string; tags: string }> }
      expect(list.skills.length).toBeGreaterThanOrEqual(8)
      expect(list.skills.every((s) => typeof s.tags === 'string')).toBe(true)

      const created = await fetch(`${base}/api/skills`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: '自定义技能X', description: 'd', body_md: '## 自检\n- ok', tags: 'custom,test' })
      })
      expect(created.status).toBe(201)
      const { id } = (await created.json()) as { id: number }

      const patched = await fetch(`${base}/api/skills/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ description: '新描述', tags: 'a,b', body_md: '## 改过\n正文' })
      })
      expect(patched.status).toBe(200)
      const relist = (await (await fetch(`${base}/api/skills`)).json()) as { skills: Array<{ id: number; description: string; tags: string; bodyMd: string }> }
      const mine = relist.skills.find((s) => s.id === id)!
      expect(mine.description).toBe('新描述')
      expect(mine.tags).toBe('a,b')
      expect(mine.bodyMd).toContain('改过')

      // 404：不存在
      expect((await fetch(`${base}/api/skills/99999`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ description: 'x' }) })).status).toBe(404)
      // 重名 409
      expect((await fetch(`${base}/api/skills`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '自定义技能X' }) })).status).toBe(409)
      // 删除
      expect((await fetch(`${base}/api/skills/${id}`, { method: 'DELETE' })).status).toBe(200)
    })
    db.close()
  })
})
