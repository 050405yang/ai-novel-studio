// 战役七（D176）：卷级张力 policy + 已写正文锁定（release_mismatch）+ TR 触点 + 路由
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { getTensionPolicy, saveTensionPolicy } from '../server/src/services/consistency/arc/volumePolicy'

function setup(written: boolean): { db: DatabaseSync; novelId: number; volId: number } {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('曲线书')").run().lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  const text = written ? '“你凭什么？”他怒吼着冲上去，刀光一闪，血溅在地上。' : ''
  for (let n = 1; n <= 3; n++) db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, ?)").run(novelId, volId, `第${n}章`, text, written ? 'written' : 'planned')
  return { db, novelId, volId }
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use('/api/novels', createConsistencyRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}

describe('卷级张力 policy', () => {
  it('无已写正文：可自由保存（version 递增），默认 policy 列出卷，评估含 TR 触点', () => {
    const { db, novelId, volId } = setup(false)
    const before = getTensionPolicy(db, novelId)
    expect(before.policy.volumes[0].volumeId).toBe(volId)
    expect(before.policy.volumes[0].peak).toBe(0.85)
    const saved = saveTensionPolicy(db, novelId, {
      volumes: [{ volumeId: volId, start: 0.3, peak: 0.9, end: 0.4, rewardLevelTarget: 4, tr: [{ id: 'TR-001', chapterNo: 2, type: '情绪触动', note: '当众翻盘' }] }]
    })
    expect(saved.policy.version).toBe(1)
    expect(saved.policy.volumes[0].peak).toBe(0.9)
    expect(saved.evaluation[0].trHits[0].id).toBe('TR-001')
    expect(saved.evaluation[0].trHits[0].exists).toBe(false)
    expect(saved.evaluation[0].issues.map((i) => i.code)).toContain('TR_CHAPTER_MISSING')
    db.close()
  })

  it('已写正文锁定：改曲线默认拒绝（TENSION_POLICY_RELEASE_MISMATCH + 受影响章），confirmRelease 才放行并记录', async () => {
    const { db, novelId, volId } = setup(true)
    const base = { volumeId: volId, start: 0.3, peak: 0.9, end: 0.4, rewardLevelTarget: 3, tr: [] }
    let err: { status?: number; code?: string; release_mismatch?: { affectedChapters: number[] } } = {}
    try { saveTensionPolicy(db, novelId, { volumes: [base] }) } catch (e) { err = e as typeof err }
    expect(err.status).toBe(409)
    expect(err.code).toBe('TENSION_POLICY_RELEASE_MISMATCH')
    expect(err.release_mismatch?.affectedChapters.length).toBe(3)
    await withServer(db, async (b) => {
      const res = await fetch(`${b}/${novelId}/tension-policy`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ volumes: [base] }) })
      expect(res.status).toBe(409)
      const body = await res.json() as { code: string; release_mismatch: { affectedChapters: number[] } }
      expect(body.code).toBe('TENSION_POLICY_RELEASE_MISMATCH')
      expect(body.release_mismatch.affectedChapters).toEqual([1, 2, 3])
      const ok = await fetch(`${b}/${novelId}/tension-policy`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ volumes: [base], confirmRelease: true, reason: '作者确认重排曲线' }) })
      expect(ok.status).toBe(200)
      const saved = await ok.json() as { policy: { version: number; confirmations: Array<{ affectedChapters: number[] }> } }
      expect(saved.policy.version).toBe(1)
      expect(saved.policy.confirmations.length).toBe(1)
      expect(saved.policy.confirmations[0].affectedChapters).toEqual([1, 2, 3])
    })
    db.close()
  })
})
