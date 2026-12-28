// P3 迁移：写前门禁接入保存链（PATCH 传 content 时跑 checkGates）
// 纪律：门禁默认开启且不可关闭；BLOCK 拒绝保存并返回闸门；WARN 必须给 ack 理由才放行。
// P0-3 修复：AI_NOVEL_SAVE_GATE 开关已移除；契约来自 chapter.gate_json（服务端）或请求体 gate。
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

describe('P3 保存链写前门禁', () => {
  it('未传门禁契约时保存照旧通过（不破坏现有保存链）', async () => {
    await fixture(async (db, patch) => {
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'op1', content: '新正文。' })
      expect(res.status).toBe(200)
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('新正文。')
    })
  })

  it('传 gate.musts 且命中：保存通过', async () => {
    await fixture(async (db, patch) => {
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'op2', content: '他握着青冥玉佩。', gate: { musts: [{ label: '玉佩', value: '玉佩' }] } })
      expect(res.status).toBe(200)
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('他握着青冥玉佩。')
    })
  })

  it('must 缺项：409 GATE_REJECTED，正文不落库', async () => {
    await fixture(async (db, patch) => {
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'op3', content: '他空着手来了。', gate: { musts: [{ label: '玉佩', value: '玉佩' }] } })
      expect(res.status).toBe(409)
      const body = (await res.json()) as any
      expect(body.code).toBe('GATE_REJECTED')
      expect(body.gates.find((g: any) => g.id === 'must').status).toBe('BLOCK')
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('原稿正文。')
      expect(db.prepare("SELECT count(*) AS n FROM chapter_save_receipt WHERE operation_id='op3'").get()?.n).toBe(0)
    })
  })

  it('WARN 未确认：409 GATE_REJECTED（unacknowledged 列项）；给理由后放行', async () => {
    await fixture(async (db, patch) => {
      const gate = { wordTarget: { target: 100, tolerance: 0.2 } }
      const blocked = await patch({ expectedContent: '原稿正文。', operationId: 'op4', content: '一二三。', gate })
      expect(blocked.status).toBe(409)
      const b1 = (await blocked.json()) as any
      expect(b1.code).toBe('GATE_REJECTED')
      expect(b1.unacknowledged).toContain('wordGate')
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('原稿正文。')

      const ok = await patch({ expectedContent: '原稿正文。', operationId: 'op5', content: '一二三。', gate, gateAcks: [{ ruleId: 'wordGate', reason: '悬疑留白，故意短' }] })
      expect(ok.status).toBe(200)
      expect(db.prepare('SELECT content FROM chapter WHERE id=1').get()?.content).toBe('一二三。')
    })
  })

  it('AI_NOVEL_SAVE_GATE 开关已移除：设置 off 仍走门禁（不可绕过）', async () => {
    process.env.AI_NOVEL_SAVE_GATE = 'off'
    await fixture(async (db, patch) => {
      const res = await patch({ expectedContent: '原稿正文。', operationId: 'op6', content: '空手。', gate: { musts: [{ label: '玉佩', value: '玉佩' }] } })
      expect(res.status).toBe(409)
    })
  })

  it('只改元数据（不传 content）不触发门禁', async () => {
    await fixture(async (db, patch) => {
      const res = await patch({ title: '改名后', gate: { musts: [{ label: '玉佩', value: '玉佩' }] } })
      expect(res.status).toBe(200)
      expect(db.prepare('SELECT title FROM chapter WHERE id=1').get()?.title).toBe('改名后')
    })
  })
})
