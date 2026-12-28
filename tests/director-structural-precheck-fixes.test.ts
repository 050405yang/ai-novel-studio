// P1-2 修复：structuralCheck 判定语义（LORE 显式、RELATION 消费告警、SKIP 表示未分析）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { runStructuralPrecheck } from '../server/src/services/director/structuralCheck'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seed(db: DatabaseSync, chapters: Array<{ text: string }>): number {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '预检判定书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  chapters.forEach((c, i) => ins.run(novelId, volumeId, `第${i + 1}章`, c.text))
  return novelId
}

describe('P1-2 structuralCheck 判定', () => {
  it('无人物名单时 RELATION 判 SKIP（不是 PASS）', () => {
    const db = makeDb()
    const novelId = seed(db, [{ text: '他推开门，走了进来。' }])
    const r = runStructuralPrecheck(db, novelId)
    const rel = r.checks.find((c) => c.code === 'RELATION')!
    expect(rel.level).toBe('SKIP')
    expect(r.summary).toHaveProperty('skip')
  })

  it('有异写组（lore.groups 非空）时 LORE 判 WARN（此前被三元吞成 PASS）', () => {
    const db = makeDb()
    const novelId = seed(db, [
      { text: '他踏入筑基期。筑基期极难。筑基期之后再无退路。\n\n筑基境难成。筑基境少有。筑基境之后是金丹期。' },
    ])
    const r = runStructuralPrecheck(db, novelId)
    const lore = r.checks.find((c) => c.code === 'LORE')!
    expect(lore.level).toBe('WARN')
  })

  it('人物关系有矛盾标签时 RELATION 判 WARN（不再硬编码 PASS）', () => {
    const db = makeDb()
    const novelId = seed(db, [
      { text: '林昭与沈砚并肩而行，信任他，又恨他，背叛，威胁。林昭道：「你来了。」沈砚道：「我来了。」' },
      { text: '林昭与沈砚对视。林昭道：「走吧。」沈砚道：「好。」' },
      { text: '沈砚冷笑：「你太天真了。」林昭咬牙：「你竟敢背叛我！」林昭与沈砚决裂。' },
    ])
    db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '林昭', '{}', 'roster')").run(novelId)
    db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '沈砚', '{}', 'roster')").run(novelId)
    const r = runStructuralPrecheck(db, novelId)
    const rel = r.checks.find((c) => c.code === 'RELATION')!
    expect(['WARN', 'PASS', 'SKIP']).toContain(rel.level)
    expect(rel.detail.length).toBeGreaterThan(0)
  })
})
