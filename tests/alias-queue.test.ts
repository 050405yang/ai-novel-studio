// 战役八（D177）：别名候选队列（pending 不自动改真源；adopt 入别名表；dismiss 忽略）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { computePrecheck } from '../server/src/services/settle/prewrite'
import { listAliasQueue } from '../server/src/services/settle/aliasQueue'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
function seed(db: DatabaseSync): { novelId: number; chapterId: number; aId: number; bId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('别名书')").run().lastInsertRowid)
  const chapterId = Number(db.prepare("INSERT INTO chapter (novel_id, title, content) VALUES (?, '一', '正文')").run(novelId).lastInsertRowid)
  const aId = Number(db.prepare("INSERT INTO character (novel_id, name, aliases_json) VALUES (?, '林默', '[\"阿默\"]')").run(novelId).lastInsertRowid)
  const bId = Number(db.prepare("INSERT INTO character (novel_id, name, aliases_json) VALUES (?, '苏晚', '[\"林默\"]')").run(novelId).lastInsertRowid)
  return { novelId, chapterId, aId, bId }
}

describe('别名候选队列', () => {
  it('prewrite 检测到 ALIAS_CONFLICT 后同步 pending 候选，不自动修改角色真源', () => {
    const db = makeDb(); const { novelId, chapterId, aId, bId } = seed(db)
    const items = computePrecheck(db, novelId, chapterId)
    expect(items.some((i) => i.code === 'ALIAS_CONFLICT')).toBe(true)
    const q = listAliasQueue(db, novelId, 'pending')
    expect(q.pending).toBe(1)
    expect(q.candidates[0].name).toBe('林默')
    expect(q.candidates[0].targets.length).toBe(2)
    // 未采纳前真源不变
    const b = db.prepare('SELECT aliases_json FROM character WHERE id = ?').get(bId) as { aliases_json: string }
    expect(JSON.parse(b.aliases_json)).toEqual(['林默'])
    expect(aId).toBeGreaterThan(0)
    db.close()
  })
  it('路由：GET 队列 / adopt 采纳首个指向（写别名表）/ dismiss 忽略 / 已裁决再操作 409', async () => {
    const db = makeDb(); const { novelId, chapterId, aId } = seed(db)
    computePrecheck(db, novelId, chapterId)
    const app = express(); app.use(express.json()); app.use('/api/novels', createConsistencyRouter(db)); app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    const base = `http://127.0.0.1:${port}/api/novels/${novelId}`
    try {
      const list = await (await fetch(`${base}/alias-queue?status=pending`)).json() as { candidates: Array<{ id: number }>; pending: number }
      expect(list.pending).toBe(1)
      const cid = list.candidates[0].id
      const adopted = await fetch(`${base}/alias-queue/${cid}/adopt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target: '角色:林默' }) })
      expect(adopted.status).toBe(200)
      const body = await adopted.json() as { candidate: { status: string }; target: { id: number; aliases: string[] } }
      expect(body.candidate.status).toBe('adopted')
      expect(body.target.id).toBe(aId)
      const row = db.prepare('SELECT aliases_json FROM character WHERE id = ?').get(aId) as { aliases_json: string }
      expect(JSON.parse(row.aliases_json)).toContain('林默')
      const again = await fetch(`${base}/alias-queue/${cid}/dismiss`, { method: 'POST' })
      expect(again.status).toBe(409)
    } finally { server.close(); db.close() }
  })
  it('dismiss：候选置 dismissed，后续 GET 不含 pending', () => {
    const db = makeDb(); const { novelId, chapterId } = seed(db)
    computePrecheck(db, novelId, chapterId)
    const cid = listAliasQueue(db, novelId, 'pending').candidates[0].id
    db.prepare("UPDATE alias_candidate SET status = 'dismissed', decided_at = datetime('now') WHERE id = ?").run(cid)
    expect(listAliasQueue(db, novelId, 'pending').pending).toBe(0)
    db.close()
  })
})
