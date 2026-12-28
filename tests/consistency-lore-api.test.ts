// P2 迁移：设定一致性 API（只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelLore } from '../server/src/services/consistency/novelLore'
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
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '设定一致性测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const insert = db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')"
  )
  insert.run(novelId, volumeId, '第1章', '他踏入筑基期。\n\n筑基期极难。\n\n筑基期之后再无退路。')
  insert.run(novelId, volumeId, '第2章', '筑基境难成。\n\n筑基境少有。\n\n筑基境之后是金丹期。')
  return novelId
}

describe('P2 设定一致性 API', () => {
  it('GET /:novelId/consistency/lore 返回异写组与报告', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/lore?mode=terms`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(2)
      expect(Array.isArray(body.groups)).toBe(true)
      expect(body.groups.some((g: any) => g.canonical === '筑基期')).toBe(true)
      expect(body.report).toContain('设定一致性')
    })
  })

  it('GET 支持 terms/ladder 查询参数（逗号分隔）并按 mode=rank 排阶梯', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/lore?mode=rank&ladder=${encodeURIComponent('筑基境,金丹期')}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.mode).toBe('rank')
      expect(Array.isArray(body.ladder)).toBe(true)
      const terms = body.ladder.map((x: any) => x.term)
      expect(terms).toContain('筑基境')
      expect(terms).toContain('金丹期')
      expect(terms.indexOf('金丹期')).toBeLessThan(terms.indexOf('筑基境'))
    })
  })

  it('只读：扫描不修改章节内容；书不存在 404；非法参数 400', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelLore(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/lore`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/abc/consistency/lore`)).status).toBe(400)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/lore?mode=bad`)).status).toBe(400)
    })
  })
})
