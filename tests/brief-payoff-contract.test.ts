// 战役七（D176）：开书 brief（author_locked|ai_suggested）+ 第 3/10/30 章兑现契约
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import {
  BRIEF_FIELDS, getBrief, saveBrief, confirmBriefField, saveFirst30Promises, getFirst30Promises, promiseBlockForChapter
} from '../server/src/services/bookCore/contracts'

function makeDb(): { db: DatabaseSync; novelId: number } {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('承诺书')").run().lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  for (let n = 1; n <= 12; n++) db.prepare("INSERT INTO chapter (novel_id, volume_id, title, status) VALUES (?, ?, ?, 'planned')").run(novelId, volId, `第${n}章`)
  return { db, novelId }
}
function codeOf(fn: () => unknown): string {
  try { fn() } catch (e) { return String((e as { code?: string }).code ?? '') }
  return ''
}

describe('开书 brief 字段状态', () => {
  it('14 个字段缺省 blank；AI 建议标 ai_suggested 且不计已确认；作者保存 author_locked', () => {
    const { db, novelId } = makeDb()
    expect(BRIEF_FIELDS.length).toBe(14)
    const blank = getBrief(db, novelId)
    expect(blank.fields.length).toBe(14)
    expect(blank.readiness.authorLocked).toBe(0)
    expect(blank.readiness.aiSuggested).toBe(0)
    const ai = saveBrief(db, novelId, { source: 'ai', fields: [{ key: 'logline', value: '守灯人用记忆换光' }, { key: 'hook_strategy', value: '每章末留未完成动作' }] })
    expect(ai.fields.find((f) => f.key === 'logline')?.status).toBe('ai_suggested')
    expect(ai.fields.find((f) => f.key === 'logline')?.confirmed).toBe(false)
    expect(ai.readiness.aiSuggested).toBe(2)
    expect(ai.readiness.authorLocked).toBe(0)
    expect(ai.readiness.ready).toBe(false)
    const author = saveBrief(db, novelId, { source: 'author', fields: [{ key: 'core_conflict', value: '守护记忆 vs 收集记忆' }] })
    expect(author.fields.find((f) => f.key === 'core_conflict')?.status).toBe('author_locked')
    expect(author.readiness.authorLocked).toBe(1)
    expect(() => saveBrief(db, novelId, { fields: [{ key: 'unknown_key', value: 'x' }] })).toThrow()
    db.close()
  })

  it('确认：空字段不可确认（BRIEF_FIELD_EMPTY）；ai_suggested 确认后变 author_locked', () => {
    const { db, novelId } = makeDb()
    expect(codeOf(() => confirmBriefField(db, novelId, 'ending_direction'))).toBe('BRIEF_FIELD_EMPTY')
    saveBrief(db, novelId, { source: 'ai', fields: [{ key: 'ending_direction', value: '主角交还所有记忆' }] })
    const after = confirmBriefField(db, novelId, 'ending_direction')
    expect(after.fields.find((f) => f.key === 'ending_direction')?.status).toBe('author_locked')
    expect(after.fields.find((f) => f.key === 'ending_direction')?.confirmed).toBe(true)
    expect(() => confirmBriefField(db, novelId, 'not_a_key')).toThrow()
    db.close()
  })

  it('第3/10/30章兑现契约：里程碑标记、已兑现必须有逐字证据、写前注入本章承诺', () => {
    const { db, novelId } = makeDb()
    expect(codeOf(() => saveFirst30Promises(db, novelId, { promises: [{ chapterNo: 3, content: '揭开灯灭代价', status: 'fulfilled' }] }))).toBe('PROMISE_EVIDENCE_REQUIRED')
    expect(() => saveFirst30Promises(db, novelId, { promises: [{ chapterNo: 31, content: 'x' }] })).toThrow()
    const saved = saveFirst30Promises(db, novelId, { promises: [
      { chapterNo: 3, content: '前三章揭开灯灭代价', status: 'planned' },
      { chapterNo: 10, content: '第一次大兑现', status: 'fulfilled', evidenceQuote: '灯亮了一夜' },
      { chapterNo: 30, content: '幕后收集者现身', status: 'planned' }
    ] })
    expect(saved.promises.length).toBe(3)
    expect(saved.promises.find((p) => p.chapterNo === 3)?.milestone).toBe(3)
    expect(saved.promises.find((p) => p.chapterNo === 10)?.milestone).toBe(10)
    expect(saved.promises.find((p) => p.chapterNo === 30)?.milestone).toBe(30)
    expect(getFirst30Promises(db, novelId).promises[1].evidenceQuote).toBe('灯亮了一夜')
    // chapterId 3 对应第 3 章（前面 seed 按卷序 id 1..12）
    const ch3 = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id LIMIT 1 OFFSET 2').get(novelId) as { id: number }
    const block = promiseBlockForChapter(db, novelId, ch3.id)
    expect(block).toContain('【本章承诺（前30章兑现契约）】')
    expect(block).toContain('前三章揭开灯灭代价')
    expect(block).toContain('【里程碑】')
    expect(block).not.toContain('幕后收集者现身')
    db.close()
  })
})
