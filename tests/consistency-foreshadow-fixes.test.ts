// P1-1 修复：已回收伏笔不再被误报 PAYOFF_SAME；payoff_chapter 列可选
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { analyzeNovelForeshadow } from '../server/src/services/consistency/novelForeshadow'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seed(db: DatabaseSync): { novelId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '伏笔回收修复书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const chapterIds: number[] = []
  for (let i = 1; i <= 12; i++) {
    chapterIds.push(Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')").run(novelId, volumeId, `第${i}章`, `正文${i}`).lastInsertRowid))
  }
  const ins = db.prepare('INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, ?, ?)')
  ins.run(novelId, chapterIds[2], '青冥玉佩的来历 [plan:8][tier:核心]', 'laid')
  ins.run(novelId, chapterIds[0], '已回收的伏笔 [tier:支线]', 'paid')
  return { novelId, chapterIds }
}

describe('P1-1 伏笔已回收不误报 PAYOFF_SAME', () => {
  it('已回收（status=paid，无 payoff_chapter）不再报 PAYOFF_SAME，且归为已收', () => {
    const db = makeDb()
    const { novelId } = seed(db)
    const r = analyzeNovelForeshadow(db, novelId)
    expect(r.problems.some((p) => p.code === 'PAYOFF_SAME')).toBe(false)
    expect(r.closed).toBe(1)
    expect(r.open).toBe(1)
  })

  it('payoff_chapter 给了具体章号：不误报 PAYOFF_SAME，且仍计为已收', () => {
    const db = makeDb()
    const { novelId, chapterIds } = seed(db)
    db.prepare('UPDATE foreshadow SET payoff_chapter = 12 WHERE novel_id = ? AND status = ?').run(novelId, 'paid')
    const r = analyzeNovelForeshadow(db, novelId)
    expect(r.problems.some((p) => p.code === 'PAYOFF_SAME')).toBe(false)
    expect(r.closed).toBe(1)
    // 回收章 12（第 12 章）与埋设章 1 不同 → 不应报 PAYOFF_SAME；rows 只含未收条目，故此处只查问题列表
    expect(r.problems.some((p) => p.code === 'PAYOFF_LATE')).toBe(false)
    void chapterIds
  })
})
