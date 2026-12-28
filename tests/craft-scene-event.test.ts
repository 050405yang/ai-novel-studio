// P6：场景推演 + 事件规划（确定性、只读、零模型）——按 02 计划 P6「场景事件推演」补上。
// 场景推演：把章节正文按「时间/地点转场 + 段落」切成场景 beat，诊断缺冲突/无转折/过长过短/无人名；
// 事件规划：把 timeline_event + 时间线承诺（deadline）汇成事件链，诊断缺时间/缺章/空窗，给出「下章可处理」建议。
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { simulateScenes } from '../server/src/services/craft/sceneSim'
import { planEvents } from '../server/src/services/craft/eventPlan'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seed(db: DatabaseSync): { novelId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '场景推演测试书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const chapterIds: number[] = []
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  chapterIds.push(Number(ins.run(novelId, volumeId, '第1章', [
    '清晨，林昭背着包袱走进青云山门。守门弟子拦住他：「来者何人？」林昭抱拳：「林昭，求见掌门。」',
    '守门弟子冷笑：「你算什么东西，也配见掌门？」林昭咬牙：「我带了东西来。」',
    '三日后，林昭在青云峰顶见到掌门。掌门问：「你当真要入我门下？」林昭点头。'
  ].join('\n\n')).lastInsertRowid))
  chapterIds.push(Number(ins.run(novelId, volumeId, '第2章', [
    '当夜，青云峰上风很大。林昭站在崖边，望着山下的灯火，久久不语。',
    '翌日，林昭随掌门下山。掌门说：「你去青云镇采购些东西。」',
    '午后，林昭到了青云镇。街市上人来人往，他忽然发现有人跟着自己。'
  ].join('\n\n')).lastInsertRowid))
  db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '林昭', '{}', 'roster')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '掌门', '{}', 'roster')").run(novelId)
  db.prepare("INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, ?, '入青云山', '林昭入青云山求见掌门', '第1章清晨')").run(novelId, chapterIds[0])
  db.prepare("INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, ?, '采购', '林昭被派下山采购', '')").run(novelId, chapterIds[1])
  return { novelId, chapterIds }
}

describe('P6 场景推演 simulateScenes（确定性 · 只读 · 零模型）', () => {
  it('按章节切场：能区分时间转场（三日后 / 当夜 / 翌日 / 午后）并给出场景 beat 字段', () => {
    const db = makeDb()
    const { novelId } = seed(db)
    const r = simulateScenes(db, novelId)
    expect(r.ok).toBe(true)
    expect(r.scenes.length).toBeGreaterThanOrEqual(4)
    for (const s of r.scenes) {
      expect(typeof s.chapter).toBe('number')
      expect(typeof s.index).toBe('number')
      expect(typeof s.wordCount).toBe('number')
      expect(Array.isArray(s.cast)).toBe(true)
      expect(s.startOffset).toBeGreaterThanOrEqual(0)
      expect(s.endOffset).toBeGreaterThan(s.startOffset)
      expect(typeof s.text).toBe('string')
      expect(s.text.length).toBeGreaterThan(0)
    }
    // 能识别转场时间提示
    expect(r.scenes.some((s) => s.timeHint && /三日后/.test(s.timeHint))).toBe(true)
    // 能识别场景中的人物（林昭 至少出现在若干场；掌门 出现）
    expect(r.scenes.some((s) => s.cast.includes('林昭'))).toBe(true)
    expect(r.scenes.some((s) => s.cast.includes('掌门'))).toBe(true)
  })

  it('场景诊断：有冲突/转折信号 vs 无冲突的静场景（例：第2章第1场只有风/崖/灯火 → 无冲突提示）', () => {
    const db = makeDb()
    const { novelId } = seed(db)
    const r = simulateScenes(db, novelId)
    // 第2章第1场「当夜…崖边…不语」无对话无冲突 → 应有 NO_CONFLICT 类提示
    const quiet = r.scenes.find((s) => s.chapter === 2 && /崖边/.test(s.text))!
    expect(quiet).toBeTruthy()
    expect(quiet.hasConflict).toBe(false)
    expect(quiet.hasDialogue).toBe(false)
    expect(r.problems.some((p) => p.code === 'SCENE_NO_CONFLICT' && p.chapter === 2)).toBe(true)
    // 「冷笑」「咬牙」是冲突信号
    const s1 = r.scenes.find((s) => /冷笑/.test(s.text))!
    expect(s1.hasConflict).toBe(true)
  })

  it('CRLF 换行的章节：startOffset/endOffset 切回原文与 scene.text 一致（不因 \\r 错位）', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', 'CRLF书').lastInsertRowid)
    const vol = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const content = '清晨，林昭走进山门。\r\n\r\n三日后，他到了峰顶。\r\n\r\n当夜，风很大。'
    db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', ?, 'written')").run(novelId, vol, content)
    const r = simulateScenes(db, novelId)
    expect(r.scenes.length).toBe(3)
    for (const s of r.scenes) {
      expect(content.slice(s.startOffset, s.endOffset).trim()).toBe(s.text)
    }
  })

  it('限 chapter 过滤 + 报告文本；可用 options.cast 覆盖人物表', () => {
    const db = makeDb()
    const { novelId } = seed(db)
    const one = simulateScenes(db, novelId, { chapter: 1 })
    expect(one.scenes.every((s) => s.chapter === 1)).toBe(true)
    expect(one.report).toContain('场景')
    const custom = simulateScenes(db, novelId, { cast: ['林昭'] })
    expect(custom.scenes.some((s) => s.cast.includes('掌门'))).toBe(false)
  })

  it('空书 / 不存在的章节：scenes 为空但不报错；空书事件规划 events 空', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '空书').lastInsertRowid)
    const r = simulateScenes(db, novelId)
    expect(r.ok).toBe(true)
    expect(r.scenes.length).toBe(0)
    expect(typeof r.report).toBe('string')
    const none = simulateScenes(db, novelId, { chapter: 99 })
    expect(none.scenes.length).toBe(0)
    const e = planEvents(db, novelId)
    expect(e.ok).toBe(true)
    expect(e.events.length).toBe(0)
    expect(e.problems.length).toBe(0)
  })
})

describe('P6 事件规划 planEvents（确定性 · 只读 · 零模型）', () => {
  it('汇总 timeline_event + 时间线承诺为事件链，带章节/时间/来源', () => {
    const db = makeDb()
    const { novelId } = seed(db)
    const r = planEvents(db, novelId)
    expect(r.ok).toBe(true)
    expect(r.events.length).toBeGreaterThanOrEqual(2)
    const ev = r.events.find((e) => /入青云山/.test(e.text))
    expect(ev).toBeTruthy()
    expect(ev!.chapter).toBe(1)
    expect(ev!.timeRef).toBe('第1章清晨')
    expect(ev!.kind).toBe('timeline')
    expect(r.report).toContain('事件')
  })

  it('诊断缺时间 / 缺章 / 事件空窗，并给出「下章可处理」建议', () => {
    const db = makeDb()
    const { novelId } = seed(db)
    // 加一条没有 time_ref 且 chapter_id 空的事件；再加一条承诺型截止
    db.prepare("INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, NULL, '无章事件', '这件事没写清时间', '')").run(novelId)
    db.prepare("UPDATE chapter SET content = content || ? WHERE novel_id = ? AND id = (SELECT MIN(id) FROM chapter WHERE novel_id = ?)").run('\n\n三日内他必须交出东西。', novelId, novelId)
    const r = planEvents(db, novelId)
    expect(r.problems.some((p) => p.code === 'EVENT_MISSING_TIME')).toBe(true)
    expect(r.problems.some((p) => p.code === 'EVENT_MISSING_CHAPTER')).toBe(true)
    expect(Array.isArray(r.suggestions)).toBe(true)
    expect(r.suggestions.some((s) => /可处理承诺/.test(s))).toBe(true)
    expect(r.report.length).toBeGreaterThan(0)
  })

  it('时间线承诺逾期（missed）→ 事件链出现 pledge 事件 + PLEDGE_OVERDUE 警告 + 建议', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '逾期承诺书').lastInsertRowid)
    const vol = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    ins.run(novelId, vol, '第1章', '三日内，他必须交出东西。')
    ins.run(novelId, vol, '第2章', '十天后，他还在山里。')
    const r = planEvents(db, novelId)
    expect(r.events.some((e) => e.kind === 'pledge')).toBe(true)
    expect(r.problems.some((p) => p.code === 'PLEDGE_OVERDUE')).toBe(true)
    expect(r.suggestions.some((s) => /承诺/.test(s))).toBe(true)
  })
})
