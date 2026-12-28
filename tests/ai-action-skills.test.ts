// selection AI actions inject the matched writing-craft skill (skill routing for ai-action route)
import { describe, expect, it, vi, beforeEach } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { registerChapterAiActionRoutes } from '../server/src/routes/chapters/aiAction'
import { apiErrorMiddleware } from '../server/src/services/apiError'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))
import { callLlmJson } from '../server/src/services/jsonSafe'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

function seed(db: DatabaseSync): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('i', 't').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, 'v', 0).lastInsertRowid)
  const chapterId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, 'c1', ?, 'written')").run(novelId, volumeId, 'old text here and there').lastInsertRowid)
  return { novelId, chapterId }
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const router = express.Router()
  registerChapterAiActionRoutes(router, db)
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', router)
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    server.close()
  }
}

beforeEach(() => {
  vi.mocked(callLlmJson).mockReset()
  vi.mocked(callLlmJson).mockResolvedValue({ content: 'rewritten' } as never)
})

describe('ai-action skill routing', () => {
  it('polish injects 描写与去 AI 味 skill block', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seed(db)
    await withServer(db, async (base) => {
      const r = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/ai-action`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'polish', selection: 'sample text' })
      })
      expect(r.status).toBe(200)
      const args = vi.mocked(callLlmJson).mock.calls[0]
      const prompt = (args[2] as { messages: Array<{ content: string }> }).messages[0].content
      expect(prompt).toContain('【本章写作技法（按需加载）】')
      expect(prompt).toContain('### 描写与去 AI 味')
    })
    db.close()
  })

  it('dialogue injects 对话与潜台词; conflict injects 冲突与张力; continue injects 章节开头与节奏', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seed(db)
    await withServer(db, async (base) => {
      const post = async (action: string): Promise<string> => {
        vi.mocked(callLlmJson).mockClear()
        const r = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/ai-action`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action, selection: 'x', cursorPosition: 3 })
        })
        expect(r.status).toBe(200)
        const args = vi.mocked(callLlmJson).mock.calls[0]
        return (args[2] as { messages: Array<{ content: string }> }).messages[0].content
      }
      expect(await post('dialogue')).toContain('### 对话与潜台词')
      expect(await post('conflict')).toContain('### 冲突与张力')
      expect(await post('continue')).toContain('### 章节开头与节奏')
    })
    db.close()
  })
})
