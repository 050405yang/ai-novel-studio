// D162：早期书（少于 N 章，默认 3）单章视图全书级项降级/折叠
// D167：按战役一要求阈值改为「≤5 章」即 N=6（演示书 3 章不再出现 5 章趋势噪音）
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { listConsistencyIssues, isBookLevelIssue, EARLY_BOOK_MIN_CHAPTERS_DEFAULT } from '../server/src/services/consistency/issues'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

function seedBook(db: DatabaseSync, chapters: string[]): number {
  db.prepare("INSERT INTO novel (title, inspiration, status) VALUES ('早期书', '灵感', 'working')").run()
  const id = Number((db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }).id)
  for (let i = 0; i < chapters.length; i++) {
    db.prepare("INSERT INTO chapter (novel_id, title, status, content) VALUES (?, ?, 'written', ?)").run(id, `第${i + 1}章`, chapters[i])
  }
  return id
}

afterEach(() => {
  delete process.env.AI_NOVEL_EARLY_BOOK_MIN_CHAPTERS
})

describe('D162 体检分级', () => {
  it('isBookLevelIssue：无章号/结构/全书文案算全书级；本章文风项不算', () => {
    expect(EARLY_BOOK_MIN_CHAPTERS_DEFAULT).toBe(6)
    expect(isBookLevelIssue({ source: 'arc', chapter: 1, message: '第 2–3 章安排一个峰' })).toBe(true)
    expect(isBookLevelIssue({ source: 'timeline', chapter: 1, message: '全书没有识别到任何时间标记' })).toBe(true)
    expect(isBookLevelIssue({ source: 'foreshadow', chapter: null, message: '伏笔未回收' })).toBe(true)
    expect(isBookLevelIssue({ source: 'style', chapter: 1, message: '第 1 章套话 4 处' })).toBe(false)
  })

  it('1 章书单章视图：出现全书级项时标记 deferred、降级 info，全书视图不折叠', () => {
    const db = makeDb()
    const id = seedBook(db, ['雨夜的旧书店里，灯光昏黄而温暖。林晚的手指轻轻拂过泛黄的书页，心中不禁涌起一股莫名的情绪。'])
    const single = listConsistencyIssues(db, id, { chapter: 1 })
    expect(single.earlyBook).toBe(true)
    expect(single.earlyBookMinChapters).toBe(6)
    expect(single.chapterCount).toBe(1)
    const deferred = single.issues.filter((i) => i.deferred === true)
    expect(deferred.length).toBeGreaterThan(0)
    for (const i of deferred) {
      expect(i.bookLevel).toBe(true)
      expect(i.level).toBe('info')
      expect(i.originalLevel).toBeDefined()
    }
    const book = listConsistencyIssues(db, id, {})
    expect(book.issues.every((i) => i.deferred !== true)).toBe(true)
    expect(book.issues.some((i) => i.bookLevel === true)).toBe(true)
    db.close()
  })

  it('≤5 章仍判早期书；达到 6 章不再判；环境变量可覆盖门槛', () => {
    const db = makeDb()
    const id = seedBook(db, ['第一章 风起。', '第二章 雨落。', '第三章 云散。'])
    const three = listConsistencyIssues(db, id, { chapter: 1 })
    expect(three.earlyBook).toBe(true)
    expect(three.chapterCount).toBe(3)
    expect(three.earlyBookMinChapters).toBe(6)
    expect(three.issues.some((i) => i.deferred === true)).toBe(true)
    process.env.AI_NOVEL_EARLY_BOOK_MIN_CHAPTERS = '4'
    const four = listConsistencyIssues(db, id, { chapter: 1 })
    expect(four.earlyBook).toBe(true)
    expect(four.earlyBookMinChapters).toBe(4)
    delete process.env.AI_NOVEL_EARLY_BOOK_MIN_CHAPTERS
    const six = seedBook(db, ['一', '二', '三', '四', '五', '六'].map((n) => `第${n}章 内容。`))
    const sixRes = listConsistencyIssues(db, six, { chapter: 1 })
    expect(sixRes.earlyBook).toBe(false)
    expect(sixRes.chapterCount).toBe(6)
    db.close()
  })
})
