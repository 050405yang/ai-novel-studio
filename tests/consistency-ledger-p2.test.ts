// P2 修复：账本 sync 清理失效旧条目 / 天数取整 / 返回耗时；共享读章层按卷序排序；300 章基准
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { syncLedgerFromAnalysis, listLedgerEntries } from '../server/src/services/consistency/ledger'
import { loadOrderedNovelChapters } from '../server/src/services/consistency/novelChapters'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seedNovel(db: DatabaseSync): number {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '账本 P2 书').lastInsertRowid)
  const volA = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '卷一', 0).lastInsertRowid)
  const volB = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '卷二', 1).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  // 章 id 与卷序交错：卷二先建（id 小），卷一后建（id 大）——检验按卷 order_index 排
  ins.run(novelId, volB, '卷二·一', '「第二卷的内容。」林昭说。')
  ins.run(novelId, volA, '卷一·一', '三日内他必须交出东西。\n\n「第一卷的内容。」林昭说。')
  db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '林昭', '{}', 'roster')").run(novelId)
  return novelId
}

describe('P2-1 账本 sync', () => {
  it('返回 durationMs；天数取整（不再出现 1.3333 天）', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const r = syncLedgerFromAnalysis(db, novelId)
    expect(typeof r.durationMs).toBe('number')
    expect(r.durationMs).toBeGreaterThanOrEqual(0)
    const pledges = listLedgerEntries(db, novelId, 'pledge')
    for (const p of pledges) expect(p.value).toMatch(/^[\d.]+(天|分|时)?$/)
    expect(pledges.some((p) => p.value.includes('3天') || p.value.includes('3 天'))).toBe(true)
  })

  it('清理失效旧条目：分析结果消失后（删章/改内容），旧账本行不再残留', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    syncLedgerFromAnalysis(db, novelId)
    expect(listLedgerEntries(db, novelId, 'pledge').length).toBeGreaterThan(0)
    // 删除全部章节后重 sync → pledge 类应清空（新分析无 pledge）
    db.prepare('DELETE FROM chapter WHERE novel_id = ?').run(novelId)
    const r2 = syncLedgerFromAnalysis(db, novelId)
    expect(r2.byKind.some((x) => x.kind === 'pledge')).toBe(false)
    expect(listLedgerEntries(db, novelId, 'pledge').length).toBe(0)
  })
})

describe('P2-2 共享读章层（按卷序）', () => {
  it('loadOrderedNovelChapters 按 volume.order_index, chapter.id 排序（不按卷 id）', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const chapters = loadOrderedNovelChapters(db, novelId)
    expect(chapters.map((c) => c.title)).toEqual(['卷一·一', '卷二·一'])
  })
})

describe('P2-4 300 章基准（内存库，记录耗时）', () => {
  it('300 章合成书：六路分析与结构预检在合理时间内完成', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '300章基准').lastInsertRowid)
    const vol = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    db.exec('BEGIN')
    for (let i = 1; i <= 300; i++) {
      const text = `第${i}日，林昭到了青云山。山风很冷。他缩了缩脖子，抬眼望去，只见云雾翻涌。\n\n「你来晚了。」沈砚说。\n\n林昭没有说话。他握紧手里的剑，一步一步走进山门。`
      ins.run(novelId, vol, `第${i}章`, text)
    }
    db.exec('COMMIT')
    db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '林昭', '{}', 'roster')").run(novelId)
    db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '沈砚', '{}', 'roster')").run(novelId)

    const { analyzeNovelTimeline } = await import('../server/src/services/consistency/novelTimeline')
    const { analyzeNovelLore } = await import('../server/src/services/consistency/novelLore')
    const { analyzeNovelRelation } = await import('../server/src/services/consistency/novelRelation')
    const { analyzeNovelDialogue } = await import('../server/src/services/consistency/novelDialogue')
    const { analyzeNovelArc } = await import('../server/src/services/consistency/novelArc')
    const { analyzeNovelForeshadow } = await import('../server/src/services/consistency/novelForeshadow')
    const { runStructuralPrecheck } = await import('../server/src/services/director/structuralCheck')

    const t0 = Date.now()
    analyzeNovelTimeline(db, novelId)
    analyzeNovelLore(db, novelId)
    analyzeNovelRelation(db, novelId)
    analyzeNovelDialogue(db, novelId)
    analyzeNovelArc(db, novelId)
    analyzeNovelForeshadow(db, novelId)
    const elapsed = Date.now() - t0
    const t1 = Date.now()
    const pre = runStructuralPrecheck(db, novelId)
    const preElapsed = Date.now() - t1
    // 记录到控制台（基准数据，写进事实文档）：不设硬上限（避免机器差异导致 flaky），只断言能在 60s 内完成
    console.log(`[bench] 300ch 6-analysis=${elapsed}ms structuralPrecheck=${preElapsed}ms verdict=${pre.verdict}`)
    expect(elapsed).toBeLessThan(60_000)
    expect(preElapsed).toBeLessThan(60_000)
  }, 120_000)
})
