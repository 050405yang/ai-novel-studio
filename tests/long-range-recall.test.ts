// 长篇前文摘要检索（800 章补强）：召回旧章摘要、排除最近 3 章与未来章、接入写前上下文与预算段
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { longRangeRecallForChapter, LONG_RECAP_HEADER } from '../server/src/services/story/longRangeRecall'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function seed(db: DatabaseSync): { novelId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '长篇摘要召回测试书').lastInsertRowid)
  const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, ?, '{}', ?, 'written')")
  const chapterIds: number[] = []
  for (let i = 1; i <= 12; i++) {
    const summary = i === 1
      ? '林昭在旧观星台发现玄霜剑鞘，星纹指向北境关隘。'
      : i >= 10
        ? `最近章节第${i}章：主角在渡口与同伴核对线索。`
        : `第${i}章：主角沿江追查旧案，遇到路过的商队。`
    chapterIds.push(Number(ins.run(novelId, volId, `第${i}章 标题${i}`, summary, `正文${i}`).lastInsertRowid))
  }
  chapterIds.push(Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, ?, ?, '', 'planned')")
    .run(novelId, volId, '第13章 寻鞘', '主角回想玄霜剑鞘的星纹，决定再探旧观星台。', JSON.stringify({ goal: '回忆玄霜剑鞘线索' })).lastInsertRowid))
  return { novelId, chapterIds }
}

describe('story/longRangeRecall（长篇前文摘要检索）', () => {
  it('按相关性召回更早章节摘要；排除最近 3 章；太早的当前章返回空串', () => {
    const db = makeDb()
    const { novelId, chapterIds } = seed(db)
    const current = chapterIds[12]
    const block = longRangeRecallForChapter(db, novelId, current)
    expect(block.startsWith(LONG_RECAP_HEADER)).toBe(true)
    expect(block).toContain('第1章')
    expect(block).toContain('玄霜剑鞘')
    // 最近 3 章（10/11/12）不进召回
    expect(block).not.toContain('最近章节第10章')
    expect(block).not.toContain('最近章节第11章')
    expect(block).not.toContain('最近章节第12章')
    // 第 4 章（只有 3 章之前）不足最近 3 章 + 旧章，返回空串
    expect(longRangeRecallForChapter(db, novelId, chapterIds[3])).toBe('')
    db.close()
  })

  it('摘要更新后缓存失效并反映新内容', () => {
    const db = makeDb()
    const { novelId, chapterIds } = seed(db)
    const current = chapterIds[12]
    expect(longRangeRecallForChapter(db, novelId, current)).toContain('玄霜剑鞘')
    db.prepare('UPDATE chapter SET summary = ? WHERE id = ?').run('林昭在寒潭渡口发现了玄霜剑鞘与半卷残图。', chapterIds[0])
    expect(longRangeRecallForChapter(db, novelId, current)).toContain('半卷残图')
    db.close()
  })

  it('写入写前上下文：默认含【前文摘要检索】；include 不含 long-recap 时不注入', () => {
    const db = makeDb()
    const { novelId, chapterIds } = seed(db)
    const current = chapterIds[12]
    const full = buildChapterWriteContext(db, novelId, current).messages[0].content ?? ''
    expect(full).toContain(LONG_RECAP_HEADER)
    expect(full).toContain('玄霜剑鞘')
    const filtered = buildChapterWriteContext(db, novelId, current, { include: ['contract', 'summary'] }).messages[0].content ?? ''
    expect(filtered).not.toContain(LONG_RECAP_HEADER)
    db.close()
  })
})
