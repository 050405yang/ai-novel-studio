// P2 迁移：人物关系 API（只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelRelation } from '../server/src/services/consistency/novelRelation'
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
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '人物关系测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const insert = db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')"
  )
  insert.run(novelId, volumeId, '第1章', '林昭走上青云山。「师兄，等等我。」林昭回头。沈砚笑道：「你走得太慢。」\n\n林昭与沈砚并肩而行。')
  insert.run(novelId, volumeId, '第2章', '「林兄，今日一战，可要当心。」林昭抱拳。沈砚点头，与林昭一起迎敌。')
  insert.run(novelId, volumeId, '第3章', '沈砚冷笑：「阿昭，你太天真了。」林昭咬牙：「你竟敢背叛宗门！」\n\n沈砚出手，两人决裂。')
  return novelId
}

describe('P2 人物关系 API', () => {
  it('GET /:novelId/consistency/relation 返回人物/配对/报告', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/relation?characters=${encodeURIComponent('林昭,沈砚')}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(3)
      expect(body.ok).toBe(true)
      expect(Array.isArray(body.characters)).toBe(true)
      expect(body.characters.some((c: any) => c.name === '林昭')).toBe(true)
      expect(body.report).toContain('人物共现')
    })
  })

  it('mode=attitude 返回关系温度与称谓', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/relation?mode=attitude&characters=${encodeURIComponent('林昭,沈砚')}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.mode).toBe('attitude')
      expect(Array.isArray(body.attitudePairs)).toBe(true)
      expect(body.attitudePairs.length).toBeGreaterThan(0)
    })
  })

  it('只读：扫描不修改章节内容；书不存在 404；非法 mode 400', async () => {
    const db = makeDb()
    const novelId = seedBook(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelRelation(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/relation`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/relation?mode=bad`)).status).toBe(400)
    })
  })
})
