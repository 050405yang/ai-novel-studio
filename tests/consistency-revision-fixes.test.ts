// P0 修复回归：修订提案 accept 的正确性（word_count / 条件保存 / 不可重复 accept / 错误码语义）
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
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '修订提案回归书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const chapterId = Number(
    db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', '原稿正文：三日后动手。', 'written')").run(novelId, volumeId).lastInsertRowid
  )
  return { novelId, chapterId }
}

describe('P0-1 修订提案 accept 正确性', () => {
  it('accept 后 word_count 与正文汉字数一致', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const proposal = '提案正文：改为五日后动手，且要带上玉佩与长剑。'
    const r = proposeRevision(db, novelId, chapterId, { content: proposal, reason: '时间线更一致' })
    acceptRevision(db, novelId, chapterId, r.versionId, { expectedContent: '原稿正文：三日后动手。', operationId: 'acc-1' })
    const row = db.prepare('SELECT content, word_count FROM chapter WHERE id = ?').get(chapterId) as { content: string; word_count: number }
    expect(row.content).toBe(proposal)
    expect(row.word_count).toBe((proposal.match(/[\u4e00-\u9fff]/g) ?? []).length)
  })

  it('accept 走条件保存：expectedContent 不匹配 → 409 CHAPTER_CONTENT_CONFLICT 且正文不变', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const r = proposeRevision(db, novelId, chapterId, { content: '提案正文：改为五日后动手。', reason: 'x' })
    expect(() => acceptRevision(db, novelId, chapterId, r.versionId, { expectedContent: '不是当前正文', operationId: 'acc-bad' })).toThrow(/正文已修改|冲突|conflict/i)
    const row = db.prepare('SELECT content FROM chapter WHERE id = ?').get(chapterId) as { content: string }
    expect(row.content).toBe('原稿正文：三日后动手。')
  })

  it('同一提案不可重复 accept（第二次被拒，正文不被重复写）', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const r = proposeRevision(db, novelId, chapterId, { content: '提案正文：改为五日后动手。', reason: 'x' })
    acceptRevision(db, novelId, chapterId, r.versionId, { expectedContent: '原稿正文：三日后动手。', operationId: 'acc-1' })
    expect(() => acceptRevision(db, novelId, chapterId, r.versionId, { expectedContent: '提案正文：改为五日后动手。', operationId: 'acc-2' })).toThrow(/已接受|已经接受|accepted/i)
    // 已接受的提案不再出现在 listRevisions 的待处理列表
    const list = listRevisions(db, novelId, chapterId)
    expect(list.some((x) => x.versionId === r.versionId)).toBe(false)
  })

  it('HTTP：accept 传未知 versionId → 404；同内容提案 → 400（不再被吞成 500）', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    await withServer(db, async (base) => {
      const unknown = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions/999999/accept`, { method: 'POST' })
      expect(unknown.status).toBe(404)
      const same = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '原稿正文：三日后动手。', reason: 'x' }),
      })
      expect(same.status).toBe(400)
    })
  })

  it('HTTP：accept 后返回 200 且 word_count 正确；重复 accept → 409', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    await withServer(db, async (base) => {
      const created = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: '提案正文：改为五日后动手。', reason: 'x' }),
      })
      const { versionId } = (await created.json()) as { versionId: number }
      const acc = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions/${versionId}/accept`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedContent: '原稿正文：三日后动手。', operationId: 'acc-http-1' }),
      })
      expect(acc.status).toBe(200)
      const row = db.prepare('SELECT content, word_count FROM chapter WHERE id = ?').get(chapterId) as { content: string; word_count: number }
      expect(row.content).toBe('提案正文：改为五日后动手。')
      expect(row.word_count).toBe(11)

      const again = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/revisions/${versionId}/accept`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ expectedContent: '提案正文：改为五日后动手。', operationId: 'acc-http-2' }),
      })
      expect(again.status).toBe(409)
    })
  })
})
