// 战役八（D177）：状态投影 as-of（6 类实体 / 截至本章 / 未来不可见 / 伏笔回收校验）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { asOfChapter, projectionPromptBlock } from '../server/src/services/story/stateProjection'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
function seed(db: DatabaseSync): { novelId: number; ch: number[] } {
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('状态投影测试书')").run().lastInsertRowid)
  const ch = [1, 2, 3].map((n) => Number(db.prepare('INSERT INTO chapter (novel_id, title, content) VALUES (?, ?, ?)').run(novelId, `第${n}章`, `正文${n}`).lastInsertRowid))
  db.prepare("INSERT INTO character (novel_id, name, first_chapter, tier, arc_stage) VALUES (?, '林默', 1, 'main', '入局')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, first_chapter) VALUES (?, '苏晚', 3)").run(novelId)
  db.prepare("INSERT INTO ledger_entry (novel_id, kind, subject, key, value, chapter) VALUES (?, 'state', '林默', 'state:林默', ?, 2)").run(novelId, JSON.stringify({ location: '青云宗', inventory: ['青铜灯'] }))
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description, first_chapter) VALUES (?, '御剑规则', '规则', '禁止御剑飞行', 1)").run(novelId)
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description, first_chapter) VALUES (?, '黑水城', '地点', '边城', 1)").run(novelId)
  const c1 = (db.prepare("SELECT id FROM character WHERE novel_id = ? AND name = '林默'").get(novelId) as { id: number }).id
  db.prepare("INSERT INTO character_relation (novel_id, from_id, to_id, relation, note, since_chapter) VALUES (?, ?, ?, '师徒', '传授', 2)").run(novelId, c1, c1)
  db.prepare("INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, ?, '入宗', '林默入青云宗', '清晨')").run(novelId, ch[0])
  db.prepare("INSERT INTO timeline_event (novel_id, chapter_id, title, content, time_ref) VALUES (?, ?, '未来事件', '不应出现在第二章', '深夜')").run(novelId, ch[2])
  db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, planted_chapter, resolved_chapter, code) VALUES (?, ?, '旧钥匙', 1, 2, 'F-01')").run(novelId, ch[0])
  db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, planted_chapter, code) VALUES (?, ?, '未来伏笔', 3, 'F-02')").run(novelId, ch[2])
  db.prepare("INSERT INTO foreshadow (novel_id, chapter_id, content, planted_chapter, resolved_chapter, code) VALUES (?, ?, '非法回收', 2, 1, 'F-03')").run(novelId, ch[1])
  db.prepare("INSERT INTO story_countdown (novel_id, name, total_units, elapsed_units, start_chapter, due_chapter) VALUES (?, '大比倒计时', 5, 1, 1, 5)").run(novelId)
  db.prepare("INSERT INTO state_delta (novel_id, chapter_id, payload_json, evidence_quote) VALUES (?, ?, ?, '他握紧青铜灯')").run(novelId, ch[1], JSON.stringify({ delta: { characters: [{ name: '林默', location: '黑水城', mentalState: '警觉' }] } }))
  return { novelId, ch }
}

describe('状态投影 as-of', () => {
  it('截至第2章：只含<=2章实体，未来角色/伏笔/时间线不出现；6 类齐全且含证据与来源章', () => {
    const db = makeDb(); const { novelId, ch } = seed(db)
    const p = asOfChapter(db, novelId, ch[1])
    expect(p.chapterNo).toBe(2)
    expect(p.byKind.character_state.map((e) => e.name)).toContain('林默')
    expect(p.byKind.character_state.map((e) => e.name)).not.toContain('苏晚')
    const lin = p.byKind.character_state.find((e) => e.name === '林默')!
    expect(lin.fields.location).toBe('黑水城') // state_delta 后写覆盖
    expect(p.byKind.world_rule.some((e) => e.name === '御剑规则')).toBe(true)
    expect(p.byKind.relationship.length).toBe(1)
    expect(p.byKind.timeline.map((e) => e.name)).toEqual(['入宗'])
    expect(p.byKind.foreshadowing.map((e) => e.name)).toEqual(['F-01', 'F-03'])
    expect(p.byKind.foreshadowing[0].status).toBe('closed')
    const cd = p.byKind.countdown_clock[0]
    expect(cd.fields.remaining).toBe(3) // 5 - 1 - (2-1)
    expect(p.unknown).toEqual([])
    for (const e of p.entities) expect(e.evidence.length).toBeGreaterThan(0)
    expect(projectionPromptBlock(db, novelId, ch[1])).toContain('状态投影')
    db.close()
  })
  it('截至第3章：非法回收（回收早于埋设）被标记 invalid 并进入 warnings；投影缺数据返回 unknown 不抛错', () => {
    const db = makeDb(); const { novelId, ch } = seed(db)
    const p = asOfChapter(db, novelId, ch[2])
    const bad = p.byKind.foreshadowing.find((e) => e.name === 'F-03')!
    expect(bad.fields.valid).toBe(false)
    expect(bad.warnings).toContain('RESOLVED_BEFORE_PLANTED')
    expect(p.warnings.some((w) => w.includes('早于埋设'))).toBe(true)
    const emptyNovel = Number(db.prepare("INSERT INTO novel (title) VALUES ('空书')").run().lastInsertRowid)
    const emptyCh = Number(db.prepare("INSERT INTO chapter (novel_id, title, content) VALUES (?, '一', '')").run(emptyNovel).lastInsertRowid)
    const e = asOfChapter(db, emptyNovel, emptyCh)
    expect(e.entities.length).toBe(0)
    expect(e.unknown).toContain('foreshadowing')
    db.close()
  })
  it('路由 GET /state-projection：200 带计数；不存在的章 404；?promptBlock=1 返回注入块', async () => {
    const db = makeDb(); const { novelId, ch } = seed(db)
    const app = express(); app.use(express.json()); app.use('/api/novels', createConsistencyRouter(db)); app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/state-projection?chapterId=${ch[1]}&promptBlock=1`)
      expect(r.status).toBe(200)
      const j = await r.json() as { chapterNo: number; counts: Record<string, number>; promptBlock: string }
      expect(j.chapterNo).toBe(2)
      expect(j.counts.character_state).toBeGreaterThanOrEqual(1)
      expect(j.promptBlock).toContain('【状态投影')
      const r404 = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/state-projection?chapterId=999999`)
      expect(r404.status).toBe(404)
    } finally { server.close(); db.close() }
  })
})
