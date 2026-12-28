// P0-4 修复：consistency 与 materials 的写/分析路由加限流（超限 429）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { createMaterialsRouter } from '../server/src/routes/materials'
import { createWorldsRouter } from '../server/src/routes/worlds'
import { createVolumesRouter } from '../server/src/routes/volumes'
import { createChapterExecutionRouter } from '../server/src/routes/chapters'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function makeApp(db: DatabaseSync): express.Express {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createConsistencyRouter(db))
  app.use('/api/materials', createMaterialsRouter(db))
  app.use(apiErrorMiddleware)
  return app
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>, app = makeApp(db)): Promise<T> {
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s))
  })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

describe('P0-4 限流（express-rate-limit）', () => {
  it('materials POST /lexicon 超限返回 429', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '限流书').lastInsertRowid)
    await withServer(db, async (base) => {
      const body = JSON.stringify({ entries: [{ id: 'e1', text: '剑光如雪' }] })
      let status = 0
      for (let i = 0; i < 40; i++) {
        const r = await fetch(`${base}/api/materials/lexicon`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
        status = r.status
        if (status === 429) break
      }
      expect(status).toBe(429)
      void novelId
    })
  })

  it('consistency 写路由（gate）超限返回 429', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '限流书').lastInsertRowid)
    await withServer(db, async (base) => {
      const body = JSON.stringify({ text: '他推开门。', contract: {} })
      let status = 0
      for (let i = 0; i < 80; i++) {
        const r = await fetch(`${base}/api/novels/${novelId}/consistency/gate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body })
        status = r.status
        if (status === 429) break
      }
      expect(status).toBe(429)
    })
  })

  it.each([
    ['world generate', '/api/novels/not-a-number/world/generate'],
    ['volume generate', '/api/novels/not-a-number/volumes/generate'],
    ['beats generate', '/api/novels/not-a-number/volumes/not-a-number/beats/generate'],
    ['chapter generate', '/api/novels/not-a-number/chapters/not-a-number/generate'],
    ['chapter candidates', '/api/novels/not-a-number/chapters/not-a-number/candidates'],
    ['chapter review', '/api/novels/not-a-number/chapters/not-a-number/review'],
    ['chapter fix', '/api/novels/not-a-number/chapters/not-a-number/fix'],
    ['chapter proofread', '/api/novels/not-a-number/chapters/not-a-number/proofread']
  ])('%s rejects the 11th request before route work', async (_name, path) => {
    const db = makeDb()
    const app = express()
    app.use(express.json())
    app.use('/api/novels', createWorldsRouter(db))
    app.use('/api/novels', createVolumesRouter(db))
    app.use('/api/novels', createChapterExecutionRouter(db))
    app.use(apiErrorMiddleware)
    await withServer(db, async (base) => {
      const statuses: number[] = []
      for (let i = 0; i < 11; i++) {
        const r = await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}'
        })
        statuses.push(r.status)
      }
      expect(statuses.slice(0, 10).every((status) => status !== 429)).toBe(true)
      expect(statuses[10]).toBe(429)
    }, app)
  })
})
