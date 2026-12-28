// P5 迁移：文风体检 API（只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelStyle } from '../server/src/services/consistency/novelStyle'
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
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '文风测试书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  ins.run(novelId, volumeId, '第1章', '三月初七，林昭到了青云山。山风很冷。他缩了缩脖子，抬眼望去，只见云雾翻涌。\n\n「你来晚了。」沈砚说。')
  ins.run(novelId, volumeId, '第2章', '夜里，林昭翻来覆去睡不着。他忽然听见门外有动静。\n\n「谁？」他低声问。\n\n沈砚推门进来，摇了摇头。')
  ins.run(novelId, volumeId, '第3章', '第二天一早，两人沿着山路往上走。林昭不时回头张望。\n\n「怕什么。」沈砚淡淡地说。')
  return novelId
}

describe('P5 文风体检 API', () => {
  it('GET /:novelId/consistency/style 返回二十维指纹与报告', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/style`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(3)
      expect(body.fingerprint?.values).toBeTruthy()
      expect(Object.keys(body.fingerprint.values).length).toBe(20)
      expect(body.report).toContain('文风体检')
    })
  })

  it('mode=calibrate 返回基线 JSON', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/style?mode=calibrate`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.level).toBe('calibrate')
      expect(body.json?.values).toBeTruthy()
    })
  })

  it('只读：扫描不改章节；404/400 语义', async () => {
    const db = makeDb()
    const novelId = seed(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelStyle(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    await withServer(db, async (base) => {
      expect((await fetch(`${base}/api/novels/99999/consistency/style`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/style?mode=bad`)).status).toBe(400)
    })
  })
})
