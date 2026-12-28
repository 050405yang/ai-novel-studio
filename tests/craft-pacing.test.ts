// 节拍板校验（craft/pacing.ts）：卷节拍覆盖 + 张力曲线 + 爽点空窗 + 实测对差
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { planPacingForVolume, measureTension } from '../server/src/services/craft/pacing'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seedNovel(db: DatabaseSync): number {
  return Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '节拍书').lastInsertRowid)
}

describe('节拍板校验（craft/pacing）', () => {
  it('覆盖完整的卷：pass，无 block；曲线峰值 ≥ 0.7；有爽点兑现', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const insBeat = db.prepare('INSERT INTO beat (volume_id, title, summary, order_index) VALUES (?, ?, ?, ?)')
    const b1 = Number(insBeat.run(volId, '开局铺垫', JSON.stringify({ purpose: '主角日常铺垫', emotionCurve: '平静' }), 0).lastInsertRowid)
    const b2 = Number(insBeat.run(volId, '冲突升级', JSON.stringify({ purpose: '与反派冲突', emotionCurve: '紧张' }), 1).lastInsertRowid)
    const b3 = Number(insBeat.run(volId, '高潮决战', JSON.stringify({ purpose: '决战高潮，打脸逆袭', emotionCurve: '爆发' }), 2).lastInsertRowid)
    const b4 = Number(insBeat.run(volId, '收束过渡', JSON.stringify({ purpose: '收束与伏笔', emotionCurve: '回落' }), 3).lastInsertRowid)
    const insCh = db.prepare("INSERT INTO chapter (novel_id, volume_id, beat_id, title, content, status) VALUES (?, ?, ?, ?, ?, 'written')")
    insCh.run(novelId, volId, b1, '第1章', '他走进院子。天色还早。')
    insCh.run(novelId, volId, b2, '第2章', '“你到底想干什么？”他怒道。')
    insCh.run(novelId, volId, b2, '第3章', '双方对峙，冲突一触即发。')
    insCh.run(novelId, volId, b3, '第4章', '“杀！”刀光一闪，血溅当场。“你死定了！”她冷笑。他吼道：“滚！”')
    insCh.run(novelId, volId, b4, '第5章', '雨停了，他转身离开。')

    const r = planPacingForVolume(db, novelId, volId)!
    expect(r.acceptance).toBe('pass')
    expect(r.targetChapters).toBe(5)
    expect(r.problems.filter((p) => p.level === 'block')).toEqual([])
    expect(r.peak).toBeGreaterThanOrEqual(0.7)
    expect(r.curve.some((c) => c.payoff)).toBe(true)
    expect(r.actual).not.toBeNull()
    expect(r.actual!.rows.length).toBe(5)
    expect(r.report).toContain('节拍板校验')
    db.close()
  })

  it('结构问题：节拍没分到章 → BEAT_NO_CHAPTER（block）；章没挂节拍 → CHAPTER_NO_BEAT（warn）+ GAP（block）', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const insBeat = db.prepare('INSERT INTO beat (volume_id, title, summary, order_index) VALUES (?, ?, ?, ?)')
    const b1 = Number(insBeat.run(volId, '开局铺垫', JSON.stringify({ purpose: '日常铺垫' }), 0).lastInsertRowid)
    insBeat.run(volId, '空节拍', JSON.stringify({ purpose: '冲突' }), 1)
    const insCh = db.prepare("INSERT INTO chapter (novel_id, volume_id, beat_id, title, content, status) VALUES (?, ?, ?, ?, '', 'planned')")
    insCh.run(novelId, volId, b1, '第1章')
    insCh.run(novelId, volId, null, '第2章')

    const r = planPacingForVolume(db, novelId, volId)!
    const codes = r.problems.map((p) => p.code)
    expect(codes).toContain('BEAT_NO_CHAPTER')
    expect(codes).toContain('CHAPTER_NO_BEAT')
    expect(codes).toContain('GAP')
    expect(r.acceptance).toBe('block')
    db.close()
  })

  it('无卷：返回 NO_VOLUME block 结果（不抛错）', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const r = planPacingForVolume(db, novelId)!
    expect(r.problems.map((p) => p.code)).toContain('NO_VOLUME')
    expect(r.acceptance).toBe('block')
    db.close()
  })

  it('无节拍：NO_BEATS；无峰值：NO_PEAK（全低张力）', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', '', 'planned')").run(novelId, volId)
    let r = planPacingForVolume(db, novelId, volId)!
    expect(r.problems.map((p) => p.code)).toContain('NO_BEATS')

    const b1 = Number(db.prepare('INSERT INTO beat (volume_id, title, summary, order_index) VALUES (?, ?, ?, 0)').run(volId, '过渡', JSON.stringify({ purpose: '日常过渡' })).lastInsertRowid)
    db.prepare('UPDATE chapter SET beat_id = ? WHERE volume_id = ?').run(b1, volId)
    r = planPacingForVolume(db, novelId, volId)!
    expect(r.problems.map((p) => p.code)).toContain('NO_PEAK')
    db.close()
  })

  it('measureTension：有对话/冲突词的文本张力高于平淡文本', () => {
    const calm = measureTension('他走进院子。天色还早。桌上有一杯茶。')
    const tense = measureTension('“你到底想干什么？”他怒道。“杀！”刀光一闪，血溅当场。她冷笑：“滚！”')
    expect(tense).toBeGreaterThan(calm)
    expect(tense).toBeGreaterThan(0.4)
  })

  it('节拍可选字段 conflictLevel/rewardLevel/payoffTarget：合法值驱动张力与兑现，非法值回退并 warn（兼容旧数据）', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
    const insBeat = db.prepare('INSERT INTO beat (volume_id, title, summary, order_index) VALUES (?, ?, ?, ?)')
    const b1 = Number(insBeat.run(volId, '蓄势', JSON.stringify({ purpose: '日常', emotionCurve: '低', conflictLevel: 2, rewardLevel: 1, payoffTarget: '无' }), 0).lastInsertRowid)
    const b2 = Number(insBeat.run(volId, '兑现', JSON.stringify({ purpose: '转折', emotionCurve: '高', conflictLevel: 5, rewardLevel: 5, payoffTarget: '当众打脸' }), 1).lastInsertRowid)
    const insCh = db.prepare("INSERT INTO chapter (novel_id, volume_id, beat_id, title, content, status) VALUES (?, ?, ?, ?, '', 'planned')")
    insCh.run(novelId, volId, b1, '第1章')
    insCh.run(novelId, volId, b2, '第2章')
    const ok = planPacingForVolume(db, novelId, volId)!
    expect(ok.beats.find((b) => b.id === b1)?.conflictLevel).toBe(2)
    expect(ok.beats.find((b) => b.id === b1)?.payoffTarget).toBe('无')
    expect(ok.beats.find((b) => b.id === b2)?.tension).toBeGreaterThanOrEqual(0.85)
    expect(ok.beats.find((b) => b.id === b2)?.payoff).toBe(true)
    expect(ok.warnings.map((w) => w.code)).not.toContain('BEAT_FIELD_INVALID')
    // 非法值：9 超出 1–5 → 回退旧口径并 warn，不抛错
    db.prepare('UPDATE beat SET summary = ? WHERE id = ?').run(JSON.stringify({ purpose: '日常', conflictLevel: 9, rewardLevel: 0 }), b1)
    const bad = planPacingForVolume(db, novelId, volId)!
    expect(bad.warnings.filter((w) => w.code === 'BEAT_FIELD_INVALID').length).toBeGreaterThanOrEqual(1)
    expect(bad.beats.find((b) => b.id === b1)?.conflictLevel).toBeNull()
    db.close()
  })
})
