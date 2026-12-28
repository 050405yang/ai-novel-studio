// 战役六（D175）：章节目标冻结 + 必现/必避/线索到期判定（含路由）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createReviewRouter } from '../server/src/routes/review'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import {
  collectGoalInputs, extractGoalMarkers, freezeChapterGoal, getGoalSnapshot, runChapterGoalCheck
} from '../server/src/services/review/chapterGoalFreeze'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
function seedChapter(db: DatabaseSync, content: string, opts: { summary?: string; goal?: unknown; title?: string } = {}): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('目标书','x')").run().lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, ?, ?, ?, ?, 'written', 'drafted')"
  ).run(novelId, volId, opts.title ?? '第一章', opts.summary ?? '', JSON.stringify(opts.goal ?? {}), content).lastInsertRowid)
  return { novelId, chapterId }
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

describe('章节目标冻结', () => {
  it('解析【第N章必现】标记（中/英文冒号变体、仅取本章）', () => {
    const ms = extractGoalMarkers([
      '【第2章必现】：他拿出玉佩；【第3章必现】别的章节内容',
      '【第 2 章必现】: 门外有人敲门。\n【第2章必现】：他拿出玉佩'
    ], 2)
    expect(ms.map((m) => m.text)).toEqual(['他拿出玉佩', '门外有人敲门'])
  })

  it('收集目标输入：keyEvents / mustAvoid（含约束与契约禁区）/ clueDeadlines', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedChapter(db, '正文', {
      goal: { keyEvents: ['他拿出玉佩', { text: '门外有人', quote: '门外有人' }], mustAvoid: ['手机'], clueDeadlines: [{ content: '密信', dueChapter: 2 }] }
    })
    db.prepare('UPDATE novel SET constraints_json = ? WHERE id = ?').run(JSON.stringify([{ keyword: '汽车', mode: 'forbid', enabled: true }]), novelId)
    db.prepare("INSERT INTO contract_part (novel_id, key, state, body, version) VALUES (?, 'taboos', 'confirmed', '不可出现现代枪械；禁止说教', 1)").run(novelId)
    const data = collectGoalInputs(db, novelId, chapterId)
    expect(data.keyEvents.map((e) => e.text)).toEqual(['他拿出玉佩', '门外有人'])
    expect(data.mustAvoid).toEqual(expect.arrayContaining(['手机', '汽车', '不可出现现代枪械', '禁止说教']))
    expect(data.clueDeadlines[0]).toEqual({ content: '密信', dueChapter: 2 })
    db.close()
  })

  it('必现缺失 evidenceMissing / 禁止项命中带逐字 quote / 线索逾期 → 落库 finding 且 verdict=REJECT', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedChapter(db, '他拿出玉佩，却把手机放在桌上。', {
      summary: '【第1章必现】：推开木门',
      goal: { keyEvents: ['他拿出玉佩'], mustAvoid: ['手机'], clueDeadlines: [{ content: '密信', dueChapter: 1 }] }
    })
    const r = await runChapterGoalCheck(db, novelId, chapterId)
    const byCode = (code: string) => r.findings.find((f) => f.code === code)
    expect(byCode('GOAL_MUST_APPEAR_MISSING')).toBeTruthy()
    expect(byCode('GOAL_MUST_APPEAR_MISSING')?.evidenceMissing).toBe(true)
    expect(byCode('GOAL_MUST_APPEAR_MISSING')?.severity).toBe('block')
    const hit = byCode('GOAL_MUST_AVOID_HIT')
    expect(hit?.quote).toContain('手机')
    expect('他拿出玉佩，却把手机放在桌上。'.includes(String(hit?.quote))).toBe(true)
    expect(hit?.evidenceMissing).toBe(false)
    const overdue = byCode('GOAL_CLUE_OVERDUE')
    expect(overdue?.evidenceMissing).toBe(true)
    expect(overdue?.severity).toBe('warn')
    expect(r.round?.findings.length).toBe(3)
    expect(r.round?.verdict).toBe('REJECT')
    expect(r.round?.findings.every((f) => /^ch-\d+-[0-9a-f]{12}$/.test(f.findingId))).toBe(true)
    expect(r.round?.findings.every((f) => f.stableFactKey.startsWith('goal:'))).toBe(true)
    expect(r.round?.findings.find((f) => f.code === 'GOAL_MUST_AVOID_HIT')?.sectionRef).toMatch(/^para-/)
    db.close()
  })

  it('无必现标记时逐条核对 keyEvents（缺失给 evidence_missing）', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedChapter(db, '他推开门，屋里没有人。', { goal: { keyEvents: ['他拿出玉佩'] } })
    const r = await runChapterGoalCheck(db, novelId, chapterId)
    const f = r.findings.find((x) => x.code === 'GOAL_KEY_EVENT_MISSING')
    expect(f).toBeTruthy()
    expect(f?.evidenceMissing).toBe(true)
    expect(f?.severity).toBe('warn')
    db.close()
  })

  it('快照含内容哈希：正文改后旧快照 stale，再核对 stalePrevious=true 并重建', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedChapter(db, '他推开门。', { summary: '【第1章必现】：推开木门' })
    const fz = freezeChapterGoal(db, novelId, chapterId)
    expect(fz.snapshot.stale).toBe(false)
    expect(fz.snapshot.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(getGoalSnapshot(db, novelId, chapterId)?.stale).toBe(false)
    db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run('他推开木门，风雪灌进来。', chapterId)
    expect(getGoalSnapshot(db, novelId, chapterId)?.stale).toBe(true)
    const r = await runChapterGoalCheck(db, novelId, chapterId)
    expect(r.stalePrevious).toBe(true)
    expect(r.findings.some((f) => f.code === 'GOAL_MUST_APPEAR_MISSING')).toBe(false)
    expect(r.snapshot.stale).toBe(false)
    db.close()
  })

  it('路由：goal-check / goal-snapshot 返回快照与 round', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedChapter(db, '他推开门。', { summary: '【第1章必现】：推开木门' })
    await withServer(db, async (base) => {
      const post = await fetch(`${base}/${novelId}/review/goal-check`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId })
      })
      expect(post.status).toBe(200)
      const body = await post.json() as { ok: boolean; snapshot: { snapshotHash: string }; round: { id: number } }
      expect(body.ok).toBe(true)
      expect(body.snapshot.snapshotHash).toMatch(/^[0-9a-f]{16}$/)
      expect(body.round.id).toBeGreaterThan(0)
      const get = await fetch(`${base}/${novelId}/review/goal-snapshot?chapterId=${chapterId}`)
      expect(get.status).toBe(200)
      const gb = await get.json() as { snapshot: { stale: boolean } }
      expect(gb.snapshot.stale).toBe(false)
    })
    db.close()
  })
})
