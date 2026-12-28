// 战役六（D175）：人工确认快照（apply/ignore/waive、作者重开、正文变更 stale、路由）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createReviewRouter } from '../server/src/routes/review'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { runReview } from '../server/src/services/consistency/reviewFindings'
import {
  listConfirmations, reopenFindingConfirmation, resolveFindingConfirmation
} from '../server/src/services/review/confirmation'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
function seedWithFindings(db: DatabaseSync): { novelId: number; chapterId: number; findingIds: number[] } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('确认书','x')").run().lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, '第一章', '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, volId, '他仿佛站在门口，缓缓抬头。'.repeat(20)).lastInsertRowid)
  const r = runReview(db, novelId, { chapterId })
  return { novelId, chapterId, findingIds: r.round.findings.map((f) => f.id) }
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createReviewRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}

describe('人工确认快照与作者重开', () => {
  it('apply / ignore / waive 持久化并映射 disposition/status；同一 finding 仅一行确认快照', () => {
    const db = makeDb()
    const { novelId, chapterId, findingIds } = seedWithFindings(db)
    expect(findingIds.length).toBeGreaterThanOrEqual(3)
    const [a, b, c] = findingIds
    const applied = resolveFindingConfirmation(db, novelId, a, { action: 'apply', reason: '按建议修改' })
    expect(applied.confirmation.action).toBe('apply')
    expect(applied.confirmation.origin).toBe('author')
    expect(applied.confirmation.followUp).toBe('fixed')
    expect(applied.confirmation.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(applied.confirmation.staleNeedsReview).toBe(false)
    expect(applied.finding.status).toBe('confirmed')
    expect(applied.finding.disposition).toBe('fixed')
    expect(applied.finding.origin).toBe('author')
    expect(applied.finding.authorReopened).toBe(false)

    const ignored = resolveFindingConfirmation(db, novelId, b, { action: 'ignore', reason: '风格选择，保留' })
    expect(ignored.confirmation.action).toBe('ignore')
    expect(ignored.finding.status).toBe('ignored')
    expect(ignored.finding.disposition).toBe('retained')
    expect(ignored.finding.followUp).toBe('skipped')

    const waived = resolveFindingConfirmation(db, novelId, c, { action: 'waive', reason: '作者豁免该规则' })
    expect(waived.finding.status).toBe('waived')
    expect(waived.finding.disposition).toBe('retained')

    // 同一 finding 再操作只更新同一行（UNIQUE chapter_id + finding_id）
    resolveFindingConfirmation(db, novelId, a, { action: 'waive', reason: '改为豁免' })
    const list = listConfirmations(db, novelId, { chapterId })
    expect(list.confirmations.length).toBe(3)
    expect(list.confirmations.find((x) => x.findingId === applied.confirmation.findingId)?.action).toBe('waive')
    db.close()
  })

  it('ignore/waive 必须填理由；非法 action 被拒；未确认不可重开', () => {
    const db = makeDb()
    const { novelId, findingIds } = seedWithFindings(db)
    expect(() => resolveFindingConfirmation(db, novelId, findingIds[0], { action: 'ignore', reason: ' ' })).toThrow(/必须填写理由/)
    expect(() => resolveFindingConfirmation(db, novelId, findingIds[0], { action: 'waive', reason: '' })).toThrow(/必须填写理由/)
    expect(() => resolveFindingConfirmation(db, novelId, findingIds[0], { action: 'bogus' })).toThrow(/action 必须是/)
    expect(() => reopenFindingConfirmation(db, novelId, findingIds[0])).toThrow(/尚未确认/)
    db.close()
  })

  it('作者重开：authorReopened=1、status 回 open、followUp 回 open；重开后仍可再次确认', () => {
    const db = makeDb()
    const { novelId, findingIds } = seedWithFindings(db)
    const f = findingIds[0]
    resolveFindingConfirmation(db, novelId, f, { action: 'waive', reason: '先豁免' })
    const reopened = reopenFindingConfirmation(db, novelId, f, { reason: '再检查后决定修改', followUp: 'open' })
    expect(reopened.confirmation.authorReopened).toBe(true)
    expect(reopened.confirmation.followUp).toBe('open')
    expect(reopened.finding.authorReopened).toBe(true)
    expect(reopened.finding.status).toBe('open')
    expect(reopened.finding.disposition).toBe('pending')
    const again = resolveFindingConfirmation(db, novelId, f, { action: 'apply', reason: '确认改' })
    expect(again.confirmation.authorReopened).toBe(false)
    expect(again.finding.status).toBe('confirmed')
    db.close()
  })

  it('正文 content_hash 变化后已确认/忽略项标 staleNeedsReview', () => {
    const db = makeDb()
    const { novelId, chapterId, findingIds } = seedWithFindings(db)
    resolveFindingConfirmation(db, novelId, findingIds[0], { action: 'apply' })
    db.prepare("UPDATE chapter SET content = ?, updated_at = datetime('now') WHERE id = ?").run('改后的正文。'.repeat(30), chapterId)
    const list = listConfirmations(db, novelId, { chapterId })
    expect(list.confirmations.length).toBe(1)
    expect(list.confirmations[0].staleNeedsReview).toBe(true)
    db.close()
  })

  it('路由：POST confirm / reopen 与 GET confirmations 正常，错误动作 400', async () => {
    const db = makeDb()
    const { novelId, findingIds } = seedWithFindings(db)
    const f = findingIds[0]
    await withServer(db, async (base) => {
      const bad = await fetch(`${base}/${novelId}/review/findings/${f}/confirm`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ignore', reason: '' })
      })
      expect(bad.status).toBe(400)
      const ok = await fetch(`${base}/${novelId}/review/findings/${f}/confirm`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'waive', reason: '作者豁免测试' })
      })
      expect(ok.status).toBe(200)
      const ob = await ok.json() as { confirmation: { action: string }; finding: { status: string } }
      expect(ob.confirmation.action).toBe('waive')
      expect(ob.finding.status).toBe('waived')
      const reopen = await fetch(`${base}/${novelId}/review/findings/${f}/reopen`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: '重开' })
      })
      expect(reopen.status).toBe(200)
      const rb = await reopen.json() as { confirmation: { authorReopened: boolean } }
      expect(rb.confirmation.authorReopened).toBe(true)
      const list = await fetch(`${base}/${novelId}/review/confirmations`)
      expect(list.status).toBe(200)
      const lb = await list.json() as { confirmations: Array<{ staleNeedsReview: boolean }> }
      expect(lb.confirmations.length).toBe(1)
      expect(lb.confirmations[0].staleNeedsReview).toBe(false)
    })
    db.close()
  })
})
