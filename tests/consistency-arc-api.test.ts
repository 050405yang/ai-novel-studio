// P4 迁移：长程结构 API（三线/张力/在场/伏笔汇总；只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelArc } from '../server/src/services/consistency/novelArc'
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

function seed(db: DatabaseSync): number {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '长程结构测试书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  ins.run(novelId, volumeId, '第1章', '林昭拔出刀，吼道：「滚！」血溅了一地。沈砚站在一旁。')
  ins.run(novelId, volumeId, '第2章', '风平浪静的一天。林昭走在山路上。')
  ins.run(novelId, volumeId, '第3章', '林昭又遇到了麻烦，对方冷笑：「你也不看看自己。」')
  return novelId
}

describe('P4 长程结构 API', () => {
  it('GET /:novelId/consistency/arc 返回张力/在场/报告', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/arc?characters=${encodeURIComponent('林昭,沈砚')}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(3)
      expect(body.tension.ok).toBe(true)
      expect(body.presence.ok).toBe(true)
      expect(body.report).toContain('全书结构体检')
    })
  })

  it('传 strands（章节号:线名）返回线束分析', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const strands = encodeURIComponent('1:主线,2:主线,3:主线')
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/arc?strands=${strands}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.strands?.ok).toBe(true)
      expect(body.report).toContain('一、线束')
    })
  })

  it('只读：扫描不改章节；404 语义', async () => {
    const db = makeDb()
    const novelId = seed(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelArc(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/arc`)).status).toBe(404)
    })
  })
})
