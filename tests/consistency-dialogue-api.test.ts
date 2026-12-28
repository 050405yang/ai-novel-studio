// P4 迁移：对白工程 API（只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelDialogue } from '../server/src/services/consistency/novelDialogue'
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
  const novelId = Number(
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '对白测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  ins.run(novelId, volumeId, '第1章', '林昭推开门：“你来晚了。”\n\n沈砚笑道：“路上有事。”\n\n“什么事？”林昭问。')
  ins.run(novelId, volumeId, '第2章', '“走吧。”林昭说。\n\n“好。”沈砚答。')
  return novelId
}

describe('P4 对白工程 API', () => {
  it('GET /:novelId/consistency/dialogue 返回对白体检与报告', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/dialogue?characters=${encodeURIComponent('林昭,沈砚')}`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(2)
      expect(body.ok).toBe(true)
      expect(body.summary.quotes).toBeGreaterThan(0)
      expect(body.report).toContain('对话体检')
    })
  })

  it('mode=voices / manner 返回对应结构', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const voices = (await (await fetch(`${base}/api/novels/${novelId}/consistency/dialogue?mode=voices`)).json()) as any
      expect(voices.mode).toBe('voices')
      expect(voices.voices).toBeTruthy()
      const manner = (await (await fetch(`${base}/api/novels/${novelId}/consistency/dialogue?mode=manner`)).json()) as any
      expect(Array.isArray(manner.hits)).toBe(true)
    })
  })

  it('只读：扫描不改章节；404/400 语义', async () => {
    const db = makeDb()
    const novelId = seed(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelDialogue(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/dialogue`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/dialogue?mode=bad`)).status).toBe(400)
    })
  })
})
