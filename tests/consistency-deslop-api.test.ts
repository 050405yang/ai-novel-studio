// P5 迁移：去 AI 味工作台 API（只读、零模型调用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { analyzeNovelDeslop } from '../server/src/services/consistency/novelDeslop'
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
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '去味测试书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  ins.run(novelId, volumeId, '第1章', '他心中一动，不由自主地笑了。虽然他嘴上不说，但是心里明白。\n\n他忽然感到一阵紧张。\n\n「不是逃避，而是选择。」他说道。')
  ins.run(novelId, volumeId, '第2章', '众人不禁倒吸一口凉气。空气仿佛凝固了。\n\n「众所周知，实力为尊。」长老缓缓道。')
  return novelId
}

describe('P5 去 AI 味工作台 API', () => {
  it('GET /:novelId/consistency/deslop 返回指令清单与 brief', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/deslop`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.novelId).toBe(novelId)
      expect(body.checkedChapters).toBe(2)
      expect(body.ok).toBe(true)
      expect(body.instructions.length).toBeGreaterThan(0)
      expect(body.brief).toContain('去 AI 味改写 brief')
    })
  })

  it('level 参数与 404/400 语义', async () => {
    const db = makeDb()
    const novelId = seed(db)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/consistency/deslop?level=light`)
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.level.key).toBe('light')
      expect((await fetch(`${base}/api/novels/99999/consistency/deslop`)).status).toBe(404)
      expect((await fetch(`${base}/api/novels/${novelId}/consistency/deslop?level=bad`)).status).toBe(400)
    })
  })

  it('只读：扫描不改章节', async () => {
    const db = makeDb()
    const novelId = seed(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    analyzeNovelDeslop(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
  })
})
