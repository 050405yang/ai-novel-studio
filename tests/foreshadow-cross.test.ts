// 战役七（D176）：伏笔跨章 F-01 状态机（open|closed、埋设/计划/回收章位校验、自动流转）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import {
  listForeshadowCross, createForeshadowF01, transitionForeshadowF01, autoAdvanceForeshadow
} from '../server/src/services/consistency/foreshadow'

function makeDb(): { db: DatabaseSync; novelId: number } {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('伏笔书')").run().lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  for (let n = 1; n <= 8; n++) db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, '', 'planned')").run(novelId, volId, `第${n}章`)
  return { db, novelId }
}
function codeOf(fn: () => unknown): string {
  try { fn() } catch (e) { return String((e as { code?: string }).code ?? '') }
  return ''
}

describe('伏笔跨章 F-01 状态机', () => {
  it('创建：生成 F-01 编号与 open 状态；计划章早于埋设章被拒（F01_PLAN_BEFORE_PLANT）', () => {
    const { db, novelId } = makeDb()
    const r = createForeshadowF01(db, novelId, { setup: '铜片上的刻字', plantedChapter: 2, planChapter: 6, tier: '核心' })
    expect(r.row.code).toBe('F-01')
    expect(r.row.plantedChapter).toBe(2)
    expect(r.row.planChapter).toBe(6)
    expect(r.row.state).toBe('open')
    expect(r.row.valid).toBe(true)
    expect(codeOf(() => createForeshadowF01(db, novelId, { setup: 'x', plantedChapter: 5, planChapter: 3 }))).toBe('F01_PLAN_BEFORE_PLANT')
    expect(codeOf(() => createForeshadowF01(db, novelId, { setup: '', plantedChapter: 1 }))).toBe('F01_SETUP_REQUIRED')
    db.close()
  })

  it('非法转移：回收早于埋设/重复回收/未回收重开/无回收章 closed；合法 resolve→reopen', () => {
    const { db, novelId } = makeDb()
    const { row } = createForeshadowF01(db, novelId, { setup: '旧钥匙', plantedChapter: 3, planChapter: 6 })
    expect(codeOf(() => transitionForeshadowF01(db, novelId, row.id, { action: 'resolve', chapterNo: 2 }))).toBe('F01_RESOLVE_BEFORE_PLANT')
    expect(codeOf(() => transitionForeshadowF01(db, novelId, row.id, { action: 'resolve' }))).toBe('F01_CHAPTER_REQUIRED')
    expect(codeOf(() => transitionForeshadowF01(db, novelId, row.id, { action: 'reopen' }))).toBe('F01_NOT_CLOSED')
    const resolved = transitionForeshadowF01(db, novelId, row.id, { action: 'resolve', chapterNo: 6 })
    expect(resolved.row.state).toBe('closed')
    expect(resolved.row.resolvedChapter).toBe(6)
    expect(codeOf(() => transitionForeshadowF01(db, novelId, row.id, { action: 'resolve', chapterNo: 7 }))).toBe('F01_ALREADY_CLOSED')
    const reopened = transitionForeshadowF01(db, novelId, row.id, { action: 'reopen' })
    expect(reopened.row.state).toBe('open')
    expect(reopened.row.resolvedChapter).toBeNull()
    // 直接造一条 closed 但无回收章的坏数据 → 列出时标 invalid
    db.prepare("INSERT INTO foreshadow (novel_id, content, status, code, planted_chapter, f01_state) VALUES (?, '坏数据', '已回收', 'F-99', 1, 'closed')").run(novelId)
    const list = listForeshadowCross(db, novelId)
    const bad = list.rows.find((r) => r.code === 'F-99')!
    expect(bad.valid).toBe(false)
    expect(bad.problems.map((p) => p.code)).toContain('F01_CLOSED_NEEDS_CHAPTER')
    expect(list.summary.invalid).toBe(1)
    db.close()
  })

  it('自动流转：settle 采纳后补埋设章，已有回收章的置 closed', () => {
    const { db, novelId } = makeDb()
    const vol = db.prepare('SELECT id FROM volume WHERE novel_id = ?').get(novelId) as { id: number }
    const chId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '章', '正文', 'written')").run(novelId, vol.id).lastInsertRowid)
    const id = Number(db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, '信物', 'laid')").run(novelId, chId).lastInsertRowid)
    const r = autoAdvanceForeshadow(db, novelId)
    expect(r.planted).toBe(1)
    expect(r.closed).toBe(0)
    db.prepare('UPDATE foreshadow SET payoff_chapter = 20 WHERE id = ?').run(id)
    const r2 = autoAdvanceForeshadow(db, novelId)
    expect(r2.closed).toBe(1)
    const row = listForeshadowCross(db, novelId).rows.find((x) => x.id === id)!
    expect(row.state).toBe('closed')
    db.close()
  })
})
