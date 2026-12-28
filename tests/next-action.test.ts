// 战役八（D177）：整本书 next-action 聚合（唯一主行动 + 阻塞项；复用 computeChapterState；不跑重链路）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { computeNovelNextAction } from '../server/src/services/story/nextAction'
import { computeChapterState } from '../server/src/services/settle/prewrite'
import { createSettleRouter } from '../server/src/routes/settle'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

describe('整本书 next-action', () => {
  it('无章节：stage=build，唯一主行动为建书，带 NO_CHAPTERS 阻塞项', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('空书')").run().lastInsertRowid)
    const r = computeNovelNextAction(db, novelId)
    expect(r.stage).toBe('build')
    expect(r.nextAction.key).toBe('build-book')
    expect(r.blockers.map((b) => b.code)).toContain('NO_CHAPTERS')
    expect(r.command.name).toBe('build-book')
    db.close()
  })
  it('第一章已沉淀、第二章未细化：active 指向第二章，nextAction 与 computeChapterState 完全一致', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('流程书')").run().lastInsertRowid)
    const c1 = Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status, stage) VALUES (?, '一', '正文一', 'done', 'settled')").run(novelId).lastInsertRowid)
    const c2 = Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status, stage) VALUES (?, '二', '', 'planned', 'planned')").run(novelId).lastInsertRowid)
    const r = computeNovelNextAction(db, novelId)
    expect(r.activeChapterId).toBe(c2)
    expect(r.settledChapters).toBe(1)
    expect(r.totalChapters).toBe(2)
    const chState = computeChapterState(db, novelId, c2)
    expect(r.nextAction.key).toBe(chState.nextAction.key)
    expect(r.nextAction.label).toBe(chState.nextAction.label)
    expect(r.stage).toBe('outline')
    expect(r.command.chapterId).toBe(c2)
    expect(c1).toBeGreaterThan(0)
    db.close()
  })
  it('全部章节沉淀：stage=export；未裁决阻断项作为 blockers 列出', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('完本')").run().lastInsertRowid)
    const c1 = Number(db.prepare("INSERT INTO chapter (novel_id, title, content, status, stage) VALUES (?, '一', '正文一', 'done', 'settled')").run(novelId).lastInsertRowid)
    const roundId = Number(db.prepare("INSERT INTO review_round (novel_id, chapter_id, chapter_no, fingerprint) VALUES (?, ?, 1, 'h')").run(novelId, c1).lastInsertRowid)
    db.prepare("INSERT INTO review_finding (round_id, novel_id, chapter_id, chapter_no, module, code, severity, blocking, message, quote, disposition) VALUES (?, ?, ?, 1, 'consistency', 'X', 'block', 1, '未裁决', '正文', 'pending')").run(roundId, novelId, c1)
    const r = computeNovelNextAction(db, novelId)
    expect(r.stage).toBe('export')
    expect(r.nextAction.key).toBe('export')
    expect(r.blockers.length).toBeGreaterThan(0)
    db.close()
  })
  it('路由 GET /next-action：200 返回阶段/主行动/阻塞项/命令入口', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('路由书')").run().lastInsertRowid)
    db.prepare("INSERT INTO chapter (novel_id, title, content, status, stage) VALUES (?, '一', '', 'planned', 'planned')").run(novelId)
    const app = express(); app.use(express.json()); app.use('/api/novels', createSettleRouter(db)); app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/next-action`)
      expect(res.status).toBe(200)
      const j = await res.json() as { ok: boolean; stage: string; nextAction: { key: string }; command: { name: string } }
      expect(j.ok).toBe(true)
      expect(j.stage).toBe('outline')
      expect(j.nextAction.key).toBe('outline')
      expect(j.command.name).toBe('outline')
    } finally { server.close(); db.close() }
  })
})
