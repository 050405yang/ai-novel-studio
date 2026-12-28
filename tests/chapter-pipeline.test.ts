// 战役二（D168）：章节状态机、settle 证据校验/去重/采纳/幂等批处理、材料包十段、资源规则
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSettleRouter } from '../server/src/routes/settle'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { getChapterStage, setChapterStage, ALLOWED_TRANSITIONS, advanceStageSafely, backfillChapterStages } from '../server/src/services/settle/stage'
import { validateEvidenceQuote } from '../server/src/services/settle/evidence'
import { createSettleRun, processSettleRun, listCandidates } from '../server/src/services/settle/settleRunner'
import { adoptCandidate, rejectCandidate, batchDecide } from '../server/src/services/settle/settleAdopt'
import { buildMaterialSections } from '../server/src/services/settle/materials'
import { seedDemoNovel } from '../server/src/services/bookCore/demoSeed'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createSettleRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}`) } finally { server.close() }
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function seedBook(db: DatabaseSync): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('测试书','物忆')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, title, summary, goal_json, content, status, stage) VALUES (?, '第一章', '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, '黄昏时，林默站在铺子门口。那只楠木盒很旧。林默决定明天去城南。老陈说这东西不在明面上。雨夜里，有人敲了敲门。').lastInsertRowid)
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '楠木盒', 'item', '旧盒')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '老陈', 'roster', '')").run(novelId)
  return { novelId, chapterId }
}

describe('v35 迁移与章节生命周期状态机', () => {
  it('迁移幂等、v35 表与 auto_settle 存在', () => {
    const db = makeDb()
    applyMigrations(db)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(35)
    for (const t of ['settle_run', 'settle_candidate', 'style_sample', 'chapter_material']) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t)).toBeTruthy()
    }
    const cols = (db.prepare('PRAGMA table_info(novel)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(cols).toContain('auto_settle')
    db.close()
  })

  it('合法迁移/跨级推进/非法迁移拒绝/历史记录/回填', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    expect(getChapterStage(db, chapterId).stage).toBe('drafted')
    expect(ALLOWED_TRANSITIONS.drafted).toContain('reviewed')
    expect(() => setChapterStage(db, chapterId, 'settled' as never)).toThrow(/不能从/)
    setChapterStage(db, chapterId, 'reviewed', { by: 'tester', reason: '审完' })
    const s = getChapterStage(db, chapterId)
    expect(s.stage).toBe('reviewed')
    expect(s.history[s.history.length - 1]).toMatchObject({ from: 'drafted', to: 'reviewed', by: 'tester', reason: '审完' })
    expect(() => setChapterStage(db, chapterId, 'outlined')).toThrow()
    advanceStageSafely(db, chapterId, 'settled', { by: 'job' })
    expect(getChapterStage(db, chapterId).stage).toBe('settled')
    db.prepare("UPDATE chapter SET status = 'written', stage = 'planned' WHERE id = ?").run(chapterId)
    expect(backfillChapterStages(db)).toBeGreaterThanOrEqual(1)
    expect(getChapterStage(db, chapterId).stage).toBe('drafted')
    void novelId
    db.close()
  })
})

describe('settle 证据校验与候选闭环', () => {
  it('逐字命中（带偏移）/不命中拒收/超长拒收', () => {
    const content = '黄昏时，林默站在铺子门口。'
    expect(validateEvidenceQuote(content, '林默站在铺子门口')).toMatchObject({ ok: true, offset: 4 })
    expect(validateEvidenceQuote(content, '林默跑了')).toMatchObject({ ok: false, offset: -1 })
    expect(validateEvidenceQuote(content, '')).toMatchObject({ ok: false })
    expect(validateEvidenceQuote(content, '字'.repeat(301))).toMatchObject({ ok: false })
  })

  it('提取→候选拒收无效证据→采纳写库（世界事实/角色/关系/时间线/伏笔/摘要/记忆）→拒绝需理由', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const run = createSettleRun(db, novelId, { chapterId }, false)
    processSettleRun(db, run.id)
    const all = listCandidates(db, novelId, { runId: run.id })
    expect(all.length).toBeGreaterThan(0)
    const kinds = new Set(all.map((c) => c.kind))
    expect(kinds.has('chapter_summary')).toBe(true)
    expect(kinds.has('world_fact')).toBe(true)
    expect(kinds.has('character_update')).toBe(true)
    expect(kinds.has('timeline_event')).toBe(true)
    for (const c of all) {
      expect(c.evidenceOffset).toBeGreaterThanOrEqual(0)
      expect(validateEvidenceQuote('黄昏时，林默站在铺子门口。那只楠木盒很旧。林默决定明天去城南。老陈说这东西不在明面上。雨夜里，有人敲了敲门。', c.evidenceQuote).ok).toBe(true)
    }
    const before = all.length
    const run2 = createSettleRun(db, novelId, { chapterId }, false)
    processSettleRun(db, run2.id)
    const after = listCandidates(db, novelId, {}).length
    expect(after).toBe(before) // 同章同 kind 同 quote 去重
    const badReject = db.prepare("SELECT * FROM settle_candidate WHERE novel_id = ? AND kind = 'world_fact' LIMIT 1").get(novelId) as Record<string, unknown>
    expect(() => rejectCandidate(db, novelId, Number(badReject.id), '')).toThrow(/理由/)
    const res = batchDecide(db, novelId, all.map((c) => c.id), 'adopt')
    expect(res.ok).toBe(true)
    expect(res.adopted.length).toBe(all.length)
    expect((db.prepare('SELECT COUNT(*) AS c FROM world_fact WHERE novel_id = ?').get(novelId) as { c: number }).c).toBeGreaterThanOrEqual(1)
    const ch = db.prepare("SELECT background FROM character WHERE novel_id = ? AND name = '林默'").get(novelId) as { background: string }
    expect(ch.background.length).toBeGreaterThan(0)
    expect((db.prepare('SELECT COUNT(*) AS c FROM timeline_event WHERE novel_id = ?').get(novelId) as { c: number }).c).toBeGreaterThanOrEqual(1)
    expect((db.prepare('SELECT COUNT(*) AS c FROM memory_entry WHERE novel_id = ?').get(novelId) as { c: number }).c).toBeGreaterThanOrEqual(1)
    expect((db.prepare('SELECT COUNT(*) AS c FROM foreshadow WHERE novel_id = ?').get(novelId) as { c: number }).c).toBeGreaterThanOrEqual(1)
    db.close()
  })

  it('不合法证据不落库（直接调用 adopt 前的证据门禁 + API 往返）', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    await withServer(db, async (base) => {
      const r = await fetch(`${base}/api/novels/${novelId}/settle/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId })
      })
      expect(r.status).toBe(202)
      const runId = ((await r.json()) as { run: { id: number } }).run.id
      for (let i = 0; i < 30; i++) {
        const runs = await (await fetch(`${base}/api/novels/${novelId}/settle/runs`)).json() as { runs: Array<{ id: number; status: string }> }
        if (runs.runs.find((x) => x.id === runId)?.status === 'done') break
        await wait(30)
      }
      const cands = await (await fetch(`${base}/api/novels/${novelId}/settle/candidates?status=pending`)).json() as { candidates: Array<{ id: number }> }
      expect(cands.candidates.length).toBeGreaterThan(0)
      const first = cands.candidates[0]
      const adopt = await fetch(`${base}/api/novels/${novelId}/settle/candidates/${first.id}/adopt`, { method: 'POST' })
      expect(adopt.status).toBe(200)
      expect(((await adopt.json()) as { ok: boolean }).ok).toBe(true)
      const rejectEmpty = await fetch(`${base}/api/novels/${novelId}/settle/candidates/${cands.candidates[1].id}/reject`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: '' })
      })
      expect(rejectEmpty.status).toBe(400)
      const material = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/materials`)
      expect(material.status).toBe(200)
      const m = await material.json() as { sections: Array<{ key: string; completeness: string }>; counts: { full: number; empty: number } }
      expect(m.sections).toHaveLength(10)
      expect(m.sections.find((s) => s.key === 'task_outline')?.completeness).toBe('full')
      const sup = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/materials/supplement`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sectionKey: 'tentative_warnings', content: '本章注意节奏收放' })
      })
      expect(sup.status).toBe(201)
      const m2 = await (await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/materials`)).json() as { sections: Array<{ key: string; completeness: string; supplements: unknown[] }> }
      expect(m2.sections.find((s) => s.key === 'tentative_warnings')?.supplements).toHaveLength(1)
      const preview = await (await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/materials`)).json() as { sections: Array<{ key: string; completeness: string }> }
      expect(preview.sections.find((s) => s.key === 'source_versions')).toBeTruthy()
    })
    db.close()
  })
})

describe('材料包十段聚合与演示书提取', () => {
  it('buildMaterialSections 输出十段并标记 full/partial/empty', () => {
    const segments = [
      { key: 'task', label: '任务', chars: 100, tokens: 60, source: 'goal', version: 'v1', completeness: 'full' as const },
      { key: 'style', label: '写法', chars: 30, tokens: 20, source: 'style', version: 'v1', completeness: 'partial' as const }
    ]
    const out = buildMaterialSections(segments, [{ id: 1, sectionKey: 'tentative_warnings', content: '补充', source: 'manual' }])
    expect(out.sections).toHaveLength(10)
    expect(out.sections.find((s) => s.key === 'task_outline')?.completeness).toBe('full')
    expect(out.sections.find((s) => s.key === 'style_samples')?.completeness).toBe('partial')
    expect(out.sections.find((s) => s.key === 'tentative_warnings')?.completeness).toBe('full')
    expect(out.sections.find((s) => s.key === 'facts_continuity')?.completeness).toBe('empty')
    expect(out.counts.empty).toBeGreaterThan(0)
  })

  it('演示书跑 settle：候选覆盖世界事实/角色/伏笔且证据均在正文内；再次运行不重复', () => {
    const db = makeDb()
    const { novelId } = seedDemoNovel(db)
    const run = createSettleRun(db, novelId, {}, false)
    processSettleRun(db, run.id)
    const cands = listCandidates(db, novelId, { runId: run.id })
    expect(cands.length).toBeGreaterThan(5)
    const chapters = db.prepare('SELECT id, content FROM chapter WHERE novel_id = ?').all(novelId) as Array<{ id: number; content: string }>
    for (const c of cands) {
      const ch = chapters.find((x) => x.id === c.chapterId)
      expect(ch).toBeTruthy()
      expect(validateEvidenceQuote(ch!.content, c.evidenceQuote).ok).toBe(true)
    }
    const totalBefore = listCandidates(db, novelId, {}).length
    const run2 = createSettleRun(db, novelId, {}, false)
    processSettleRun(db, run2.id)
    expect(listCandidates(db, novelId, {}).length).toBe(totalBefore)
    db.close()
  })

  it('adoptCandidate 对重复候选二次采纳被拒（状态守卫）', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const run = createSettleRun(db, novelId, { chapterId }, false)
    processSettleRun(db, run.id)
    const c = listCandidates(db, novelId, { runId: run.id })[0]
    adoptCandidate(db, novelId, c.id)
    expect(() => adoptCandidate(db, novelId, c.id)).toThrow(/已处置/)
    db.close()
  })
})
