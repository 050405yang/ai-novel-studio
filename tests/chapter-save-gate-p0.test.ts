// P0-3 修复：写前门禁不可绕过（契约来自服务端 chapter.gate_json；移除 AI_NOVEL_SAVE_GATE 开关）
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import express from 'express'
import type { Server } from 'node:http'
import { applyMigrations } from '../server/src/db/migrate'
import { createVolumesRouter } from '../server/src/routes/volumes'
import { apiErrorMiddleware } from '../server/src/services/apiError'

async function fixture(run: (db: DatabaseSync, patch: (body: unknown) => Promise<Response>) => Promise<void>): Promise<void> {
  const db = new DatabaseSync(':memory:', { timeout: 5000, enableForeignKeyConstraints: true })
  applyMigrations(db)
  db.exec(
    "INSERT OR IGNORE INTO novel (id, title, inspiration) VALUES (1, '书', '灵感');"
    + "INSERT OR IGNORE INTO chapter (id, novel_id, title, content) VALUES (1, 1, '章', '原稿正文。')"
  )
  const app = express()
  app.use(express.json())
  app.use('/api', createVolumesRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    await run(db, (body) => fetch(`http://127.0.0.1:${port}/api/1/chapters/1`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
  } finally {
    await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())))
    db.close()
  }
}

afterEach(() => { delete process.env.AI_NOVEL_SAVE_GATE })

describe('P0-3 门禁不可绕过', () => {
  it('章节 gate_json 有契约且请求不传 gate：仍跑门禁，BLOCK 拒绝保存', async () => {
    await fixture(async (db, patch) => {
      db.prepare('UPDATE chapter SET gate_json = ? WHERE id = 1').run(JSON.stringify({ musts: [{ label: '玉佩', value: '玉佩' }] }))
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'p1', content: '他空着手来了。' })
      expect(res.status).toBe(409)
      const body = (await res.json()) as any
      expect(body.code).toBe('GATE_REJECTED')
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('原稿正文。')
    })
  })

  it('章节 gate_json 有契约且请求不传 gate：命中则保存通过', async () => {
    await fixture(async (db, patch) => {
      db.prepare('UPDATE chapter SET gate_json = ? WHERE id = 1').run(JSON.stringify({ musts: [{ label: '玉佩', value: '玉佩' }] }))
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'p2', content: '他握着青冥玉佩。' })
      expect(res.status).toBe(200)
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('他握着青冥玉佩。')
    })
  })

  it('AI_NOVEL_SAVE_GATE=off 不再生效（开关已移除）', async () => {
    process.env.AI_NOVEL_SAVE_GATE = 'off'
    await fixture(async (db, patch) => {
      db.prepare('UPDATE chapter SET gate_json = ? WHERE id = 1').run(JSON.stringify({ musts: [{ label: '玉佩', value: '玉佩' }] }))
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'p3', content: '空手。' })
      expect(res.status).toBe(409)
    })
  })

  it('请求体 gate 仍可覆盖服务端契约（但显式传 {} 视为无契约，不跳过服务端契约）', async () => {
    await fixture(async (db, patch) => {
      db.prepare('UPDATE chapter SET gate_json = ? WHERE id = 1').run(JSON.stringify({ musts: [{ label: '玉佩', value: '玉佩' }] }))
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'p4', content: '他握着青冥玉佩。', gate: {} })
      expect(res.status).toBe(200)
    })
  })
})
