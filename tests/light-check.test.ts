// 战役八（D177）：写后轻检（物品/位置/世界规则/状态冲突，只警告不阻断）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { runLightCheck, runLightCheckSafely } from '../server/src/services/consistency/lightCheck'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
function setup(db: DatabaseSync, content: string): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('轻检书')").run().lastInsertRowid)
  const chapterId = Number(db.prepare('INSERT INTO chapter (novel_id, title, content) VALUES (?, ?, ?)').run(novelId, '第一章', content).lastInsertRowid)
  db.prepare("INSERT INTO character (novel_id, name, status, first_chapter) VALUES (?, '林默', 'alive', 1)").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, first_chapter) VALUES (?, '老周', 'dead', 1)").run(novelId)
  db.prepare("INSERT INTO ledger_entry (novel_id, kind, subject, key, value, chapter) VALUES (?, 'state', '林默', 'state:林默', ?, 1)").run(novelId, JSON.stringify({ location: '青云宗', inventory: ['青铜灯'] }))
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description, first_chapter) VALUES (?, '青云宗', '地点', '山门', 1)").run(novelId)
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description, first_chapter) VALUES (?, '黑水城', '地点', '边城', 1)").run(novelId)
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description, first_chapter) VALUES (?, '御剑规则', '规则', '禁止御剑飞行', 1)").run(novelId)
  return { novelId, chapterId }
}

describe('写后轻检 lightCheck', () => {
  it('合规正文：无告警，ok=true', () => {
    const db = makeDb()
    const { novelId, chapterId } = setup(db, '林默在青云宗里拿出青铜灯，灯火稳稳亮着。')
    const r = runLightCheck(db, novelId, chapterId)
    expect(r.ok).toBe(true)
    expect(r.issues).toEqual([])
    db.close()
  })
  it('四类告警：物品未持有 / 位置冲突 / 世界规则命中 / 已死亡角色出现；全部 warning 且不抛错', () => {
    const db = makeDb()
    const { novelId, chapterId } = setup(db, '林默在青云宗拿出玉佩。林默在黑水城回头。他御剑飞行越过山门。老周站在门口看着他。')
    const r = runLightCheck(db, novelId, chapterId)
    expect(r.ok).toBe(true)
    const codes = r.issues.map((i) => i.code)
    expect(codes).toContain('ITEM_NOT_HELD')
    expect(codes).toContain('LOCATION_CONFLICT')
    expect(codes).toContain('WORLD_RULE_HIT')
    expect(codes).toContain('STATE_CONFLICT')
    for (const i of r.issues) { expect(i.severity).toBe('warning'); expect(i.evidence.length).toBeGreaterThan(0) }
    db.close()
  })
  it('空正文无告警；保存后钩子 runLightCheckSafely 对不存在章节吞错不抛', () => {
    const db = makeDb()
    const { novelId, chapterId } = setup(db, '')
    expect(runLightCheck(db, novelId, chapterId).count).toBe(0)
    expect(() => runLightCheckSafely(db, novelId, 999999)).not.toThrow()
    db.close()
  })
})
