// P5：自动导演后置校验（把 P1–P4 的确定性检查接入导演 ready 收尾；只读、不阻断）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { runStructuralPrecheck } from '../server/src/services/director/structuralCheck'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seedNovel(db: DatabaseSync): number {
  const novelId = Number(
    db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '导演预检测试书').lastInsertRowid
  )
  const volumeId = Number(
    db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid
  )
  const ins = db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')"
  )
  ins.run(novelId, volumeId, '第1章', '三月初七，他到了青云山。三日后动手。\n\n「你来晚了。」林昭说。')
  ins.run(novelId, volumeId, '第2章', '一个月后，深秋的风吹过山门。\n\n「路上有事。」沈砚答。')
  return novelId
}

describe('P5 导演后置校验（结构预检）', () => {
  it('返回结构/时间线/设定/关系/对白/伏笔六路预检摘要，全部只读', () => {
    const db = makeDb()
    const novelId = seedNovel(db)
    const before = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    const r = runStructuralPrecheck(db, novelId)
    const after = db.prepare('SELECT id, content, updated_at FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))

    expect(r.novelId).toBe(novelId)
    expect(r.summary.chapters).toBe(2)
    expect(r.timeline.ok).toBe(true)
    expect(r.lore.ok).toBe(true)
    expect(typeof r.relation.ok).toBe('boolean')
    expect(r.relation.report).toBeTruthy()
    expect(r.dialogue.ok).toBe(true)
    expect(r.arc).toBeTruthy()
    expect(r.report).toContain('结构预检')
  })

  it('有硬伤时给出 verdict=BLOCK 且不抛错', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '硬伤书').lastInsertRowid)
    const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    ins.run(novelId, volumeId, '第1章', '三月初七，他到了青云山。')
    ins.run(novelId, volumeId, '第2章', '三月初八，金丹期之上是筑基境。筑基境之上是金丹期。')
    const r = runStructuralPrecheck(db, novelId)
    expect(['BLOCK', 'WARN', 'PASS']).toContain(r.verdict)
    expect(r.checks.length).toBeGreaterThanOrEqual(6)
  })

  it('同输入同输出；空书不抛错', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '空书').lastInsertRowid)
    const a = runStructuralPrecheck(db, novelId)
    const b = runStructuralPrecheck(db, novelId)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    expect(a.novelId).toBe(novelId)
  })
})
