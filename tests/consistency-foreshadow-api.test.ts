// P2 迁移：伏笔超期 API（只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelForeshadow } from '../server/src/services/consistency/novelForeshadow'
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

function seedBook(db: DatabaseSync): { novelId: number; chapterIds: number[] } {
  const novelId = Number(
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '伏笔测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const chapterIds: number[] = []
  for (let i = 1; i <= 12; i++) {
    chapterIds.push(Number(
      db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
        .run(novelId, volumeId, `第${i}章`, `正文${i}`).lastInsertRowid
    ))
  }
  const ins = db.prepare('INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, ?, ?)')
  ins.run(novelId, chapterIds[2], '青冥玉佩的来历 [plan:8][tier:核心]', 'laid')      // 第3章埋，计划第8章 → 超期
  ins.run(novelId, chapterIds[4], '街角新开的茶馆 [plan:20][tier:装饰]', 'laid')     // 未到期
  ins.run(novelId, chapterIds[0], '早已经收掉的伏笔 [tier:支线]', 'paid')            // 已回收
  return { novelId, chapterIds }
}

describe('P2 伏笔超期 API', () => {
  it('GET /:novelId/consistency/foreshadow 读取 foreshadow 表并报超期', async () => {
    const db = makeDb()
    const { novelId } = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/foreshadow`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.currentChapter).toBe(12)
      expect(body.ok).toBe(true)
      expect(body.closed).toBe(1)
      expect(body.open).toBe(2)
      expect(body.problems.some((p: any) => p.code === 'OVERDUE')).toBe(true)
      expect(body.report).toContain('伏笔账')
    })
  })

  it('支持 currentChapter 覆盖与 plan/tier 覆盖', async () => {
    const db = makeDb()
    const { novelId } = seedBook(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/foreshadow?currentChapter=3&plan=30&tier=支线`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.currentChapter).toBe(3)
      expect(body.problems.some((p: any) => p.code === 'OVERDUE')).toBe(false)
    })
  })

  it('只读：不修改 foreshadow 表；书不存在 404；非法参数 400', async () => {
    const db = makeDb()
    const { novelId } = seedBook(db)
    const before = db.prepare('SELECT * FROM foreshadow WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelForeshadow(db, novelId)
    const after = db.prepare('SELECT * FROM foreshadow WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/foreshadow`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/foreshadow?currentChapter=-1`)).status).toBe(400)
    })
  })
})
