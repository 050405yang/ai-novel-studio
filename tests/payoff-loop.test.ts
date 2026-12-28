// 战役七（D176）：爽点循环索引 RH（铺垫→释放→反应→衔接→强度递进）与断环/断供体检
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { analyzePayoffLoops, getPayoffLoop, type PayoffChapterInput } from '../server/src/services/story/payoffLoop'

function ch(no: number, content: string, opts: { summary?: string; title?: string; beat?: string } = {}): PayoffChapterInput {
  return { chapterId: no, chapterNo: no, title: opts.title ?? `第${no}章`, content, summary: opts.summary ?? '', beatPurpose: opts.beat ?? '', outlineText: '' }
}

describe('爽点循环索引 RH', () => {
  it('完整循环：铺垫(1)→释放(2)→反应(3)→衔接(4)，强度 1-5，gaps 为空', () => {
    const chapters = [
      ch(1, '主角被当众受辱，只能隐忍，回家后开始布局。'),
      ch(2, '他当众打脸对手，逆袭翻盘，拿下突破奖励，众人惊呼。'),
      ch(3, '对手脸色铁青，众人震惊不敢出声，纷纷议论。'),
      ch(4, '新的目标出现了，下一段线索指向城北。')
    ]
    const r = analyzePayoffLoops(9, chapters)
    expect(r.cycles.length).toBe(1)
    const c = r.cycles[0]
    expect(c.cycleId).toBe('RH-001')
    expect(c.setupChapter).toBe(1)
    expect(c.payoffChapter).toBe(2)
    expect(c.reactChapter).toBe(3)
    expect(c.linkChapter).toBe(4)
    expect(c.intensity).toBeGreaterThanOrEqual(2)
    expect(c.gaps).toEqual([])
    expect(c.evidence.payoff.length).toBeGreaterThan(0)
    expect(r.summary.maxDrought).toBe(2)
    expect(r.summary.intensityTrend).toBe('insufficient')
  })

  it('反例：连续无爽点（PAYOFF_DROUGHT）、首章释放缺铺垫（BROKEN_CYCLE）、无反应/无衔接', () => {
    const chapters = [
      ch(1, '他当众打脸对手，逆袭翻盘，突破成功。'),
      ch(2, '日常赶路，天色渐暗。'),
      ch(3, '继续赶路，住进客栈。'),
      ch(4, '夜里下雨，他睡下。'),
      ch(5, '天亮继续赶路。')
    ]
    const r = analyzePayoffLoops(9, chapters)
    expect(r.cycles.length).toBe(1)
    expect(r.cycles[0].setupChapter).toBeNull()
    expect(r.cycles[0].gaps).toEqual(expect.arrayContaining(['no_setup', 'no_react']))
    expect(r.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['PAYOFF_DROUGHT', 'BROKEN_CYCLE', 'NO_REACT']))
    const drought = r.issues.find((i) => i.code === 'PAYOFF_DROUGHT')!
    expect(drought.chapters).toEqual([2, 3, 4, 5])
    expect(r.summary.maxDrought).toBe(4)
  })

  it('强度回落 → INTENSITY_REGRESSION；强度低于下限 → WEAK_PAYOFF', () => {
    const chapters = [
      ch(1, '受辱后开始布局，隐忍准备。'),
      ch(2, '当众打脸，逆袭翻盘，突破夺冠，众人惊呼，彻底碾压，扬眉吐气。'),
      ch(3, '众人震惊，脸色大变。'),
      ch(4, '新的线索出现。'),
      ch(5, '新的目标出现，他开始准备。'),
      ch(6, '他获得了奖励，算是一次兑现。'),
      ch(7, '众人惊呼，脸色变化。')
    ]
    const r = analyzePayoffLoops(9, chapters)
    expect(r.cycles.length).toBe(2)
    expect(r.cycles[1].intensity).toBeLessThan(r.cycles[0].intensity)
    expect(r.issues.map((i) => i.code)).toContain('INTENSITY_REGRESSION')
    expect(r.summary.intensityTrend).toBe('falling')
    const weak = analyzePayoffLoops(9, [ch(1, '铺垫受辱。'), ch(2, '他获得奖励，逆袭。')], { maxDrought: 3, setupWindow: 4, reactionWindow: 2, minIntensity: 5 })
    expect(weak.issues.map((i) => i.code)).toContain('WEAK_PAYOFF')
  })

  it('getPayoffLoop 读库：按卷序/章序编号并纳入 beat purpose', () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('循环书')").run().lastInsertRowid)
    const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
    const beatId = Number(db.prepare("INSERT INTO beat (volume_id, title, summary, order_index) VALUES (?, '爽点拍', ?, 0)").run(volId, JSON.stringify({ purpose: '爽点', emotionCurve: '低→高' })).lastInsertRowid)
    const cols = "INSERT INTO chapter (novel_id, volume_id, beat_id, title, content, summary, status) VALUES (?, ?, ?, ?, ?, '', 'written')"
    db.prepare(cols).run(novelId, volId, null, '铺垫', '主角受辱，只能隐忍准备。')
    db.prepare(cols).run(novelId, volId, beatId, '释放', '他出手反击。')
    db.prepare(cols).run(novelId, volId, null, '衔接', '新的目标出现。')
    const r = getPayoffLoop(db, novelId)
    expect(r.cycles.length).toBe(1)
    expect(r.cycles[0].payoffChapter).toBe(2)
    expect(r.cycles[0].setupChapter).toBe(1)
    expect(r.chapters.length).toBe(3)
    db.close()
  })
})
