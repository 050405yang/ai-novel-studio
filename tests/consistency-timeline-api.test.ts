// P1 迁移：时间线一致性 API（只读、零模型调用）与取数服务
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelTimeline } from '../server/src/services/consistency/novelTimeline'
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
  app.use(apiErrorMiddleware)
  return app
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const server: Server = await new Promise((resolve) => {
    const s = makeApp(db).listen(0, () => resolve(s))
  })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

function seedBook(db: DatabaseSync): number {
  const novelId = Number(
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '时间线测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const insert = db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')"
  )
  insert.run(novelId, volumeId, '第1章', '三月初七，他到了青云山。三日后动手。')
  insert.run(novelId, volumeId, '第2章', '一个月后，深秋的风吹过山门。')
  insert.run(novelId, volumeId, '第3章', '风吹过山谷，他叹了口气。')
  return novelId
}

describe('P1 时间线一致性 API', () => {
  it('GET /:novelId/consistency/timeline 返回冲突列表（含原句）且为 camelCase', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/timeline`)
      expect(res.status).toBe(200)
      const body = await res.json() as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(3)
      expect(Array.isArray(body.conflicts)).toBe(true)
      expect(body.conflicts.some((c: any) => c.code === 'SEASON')).toBe(true)
      expect(typeof body.conflicts[0].detail).toBe('string')
      expect(body.report).toContain('时间线一致性')
    })
  })

  it('只读：扫描不修改任何章节内容', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelTimeline(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
  })

  it('书不存在返回 404；无数值错误参数', async () => {
    const db = makeDb()
    await withServer(db, async (base) => {
      const missing = await fetch(`${base}/api/novels/99999/consistency/timeline`)
      expect(missing.status).toBe(404)
      const bad = await fetch(`${base}/api/novels/abc/consistency/timeline`)
      expect(bad.status).toBe(400)
    })
  })

  it('空书（无章节）返回空结果而不是 500', async () => {
    const db = makeDb()
    const novelId = Number(
      db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('空', '空书').lastInsertRowid
    )
    const r = analyzeNovelTimeline(db, novelId)
    expect(r).toBeTruthy()
    expect(r.checkedChapters).toBe(0)
  })
})
