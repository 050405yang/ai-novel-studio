// P3 迁移：正文修订提案（不直接改正文；提案落到章节版本链，确认后由版本恢复采用）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { proposeRevision, acceptRevision, listRevisions } from '../server/src/services/consistency/revision'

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

function seedBook(db: DatabaseSync): { novelId: number; chapterId: number } {
  const novelId = Number(
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '修订提案测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const chapterId = Number(
    db
      .prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', '原稿正文：三日后动手。', 'written')")
      .run(novelId, volumeId).lastInsertRowid
  )
  return { novelId, chapterId }
}

describe('P3 正文修订提案（不直接改正文）', () => {
  it('提案写入 chapter_version 链，正文 content 保持不变；列表可见', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const r = proposeRevision(db, novelId, chapterId, { content: '提案正文：改为五日后动手。', reason: '时间线更一致' })
    expect(r.ok).toBe(true)
    expect(r.chapterId).toBe(chapterId)
    const ch = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapterId) as { content: string }
    expect(ch.content).toBe('原稿正文：三日后动手。')
    const v = db.prepare('SELECT content, note FROM chapter_version WHERE id = ?').get(r.versionId) as { content: string; note: string }
    expect(v.content).toBe('提案正文：改为五日后动手。')
    expect(v.note).toContain('修订提案')
    const list = listRevisions(db, novelId, chapterId)
    expect(list.some((x) => x.versionId === r.versionId)).toBe(true)
  })

  it('同一提案可被接受：接受时才改为正文，并保留接受前快照', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const r = proposeRevision(db, novelId, chapterId, { content: '提案正文：改为五日后动手。', reason: '时间线更一致' })
    const before = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapterId) as { content: string }
    const accepted = acceptRevision(db, novelId, chapterId, r.versionId)
    expect(accepted.ok).toBe(true)
    const after = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapterId) as { content: string }
    expect(after.content).toBe('提案正文：改为五日后动手。')
    expect(before.content).toBe('原稿正文：三日后动手。')
    const snap = db.prepare("SELECT content FROM chapter_version WHERE chapter_id = ? AND note LIKE '%接受提案前%' ORDER BY id DESC LIMIT 1").get(chapterId) as { content: string } | undefined
    expect(snap?.content).toBe('原稿正文：三日后动手。')
  })

  it('空提案 / 无变化提案 / 参数错误被拒', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    expect(() => proposeRevision(db, novelId, chapterId, { content: '   ', reason: 'x' })).toThrow(/空/)
    expect(() => proposeRevision(db, novelId, chapterId, { content: '原稿正文：三日后动手。', reason: 'x' })).toThrow(/相同/)
    expect(() => proposeRevision(db, novelId, chapterId, { content: '新正文', reason: '' })).toThrow(/理由/)
  })

  it('API：POST /:novelId/chapters/:chapterId/revisions 返回 201；POST .../revisions/:versionId/accept 采用；404/400 语义', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    await withServer(db, async (base) => {
      const created = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '提案正文：改为五日后动手。', reason: '时间线更一致' }),
      })
      expect(created.status).toBe(201)
      const body = (await created.json()) as { versionId: number }
      expect(body.versionId).toBeGreaterThan(0)

      const list = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions`)
      expect(list.status).toBe(200)
      expect(((await list.json()) as { revisions: Array<{ versionId: number }> }).revisions.some((x) => x.versionId === body.versionId)).toBe(true)

      const accepted = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions/${body.versionId}/accept`, { method: 'POST' })
      expect(accepted.status).toBe(200)
      const row = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapterId) as { content: string }
      expect(row.content).toBe('提案正文：改为五日后动手。')

      const missing = await fetch(`${base}/api/novels/99999/chapters/${chapterId}/revisions`)
      expect(missing.status).toBe(404)
      const bad = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: '', reason: '' }),
      })
      expect(bad.status).toBe(400)
    })
  })
})
