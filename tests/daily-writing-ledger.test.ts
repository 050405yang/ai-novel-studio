import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, getSchemaVersion, SCHEMA_VERSION } from '../server/src/db/migrate'
import { commitChapterSave } from '../server/src/services/chapterSave'
import { getDailyGoal, setDailyGoal, writeWithDailyGrowth } from '../server/src/services/dailyWriting'
import { countCJKChars } from '../server/src/services/shared/text'

let db: DatabaseSync
beforeEach(() => {
  db = new DatabaseSync(':memory:', { timeout: 5000, enableForeignKeyConstraints: true })
  // 先只执行真实的 v1–42 迁移，再移除跳过新版本所用的临时标记。
  db.exec('CREATE TABLE _migrations (version INTEGER PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)')
  for (let v = 43; v <= SCHEMA_VERSION; v++) db.prepare('INSERT INTO _migrations(version) VALUES (?)').run(v)
  applyMigrations(db)
  db.exec(`DELETE FROM _migrations WHERE version > 42;
    INSERT INTO novel(id,title,inspiration) VALUES (1,'合成','测试');
    INSERT INTO chapter(id,novel_id,title,content,word_count,human_words,status)
      VALUES (1,1,'旧章','江南夜雨',4,9,'written'),(2,1,'导入','旧稿',2,0,'imported');
    INSERT INTO chapter_save_receipt(chapter_id,operation_id,request_hash) VALUES(1,'v42','existing')`)
  expect(getSchemaVersion(db)).toBe(42)
  applyMigrations(db)
})
afterEach(() => db.close())

function save(id: number, operationId: string, from: string, to: string, human: number) {
  const input = { expectedContent: from, operationId }
  const count = countCJKChars(to)
  return commitChapterSave(db, 1, id, input, { ...input, to, human }, () => {
    writeWithDailyGrowth(db, 1, id, countCJKChars(from), count, human, () => {
      db.prepare('UPDATE chapter SET content=?, word_count=?, human_words=human_words+? WHERE id=?')
        .run(to, count, human, id)
    })
  })
}

describe('A3 独立记账与升级，不加载页面或 HTTP 路由', () => {
  it('v42 升级可重复，旧书默认关，正文、旧累计、操作回执原样保留', () => {
    applyMigrations(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(43)
    expect(db.prepare('SELECT content, word_count, human_words FROM chapter WHERE id=1').get())
      .toEqual({ content: '江南夜雨', word_count: 4, human_words: 9 })
    expect(db.prepare('SELECT request_hash FROM chapter_save_receipt WHERE operation_id = ?').get('v42'))
      .toEqual({ request_hash: 'existing' })
    expect(getDailyGoal(db, 1)).toMatchObject({ target: null, todayWords: 0, streak: 0 })
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('等长改稿、删后补回、导入原文、还原及重试都不多计', () => {
    setDailyGoal(db, 1, 3)
    save(1, 'a', '江南夜雨', '江南春雨', 1)
    save(1, 'b', '江南春雨', '江', 0)
    save(1, 'c', '江', '江北晚风', 3)
    save(2, 'd', '旧稿', '旧文', 1)
    expect(getDailyGoal(db, 1).todayWords).toBe(0)
    save(1, 'e', '江北晚风', '江北晚风轻轻', 2)
    expect(save(1, 'e', '江北晚风', '江北晚风轻轻', 2).replayed).toBe(true)
    db.exec(`UPDATE chapter SET content='春风又绿江南岸', word_count=7, human_words=50 WHERE id=1;
      UPDATE chapter SET content='春风', word_count=2, human_words=2 WHERE id=1`)
    save(1, 'f', '春风', '春风又绿江南岸', 5)
    expect(getDailyGoal(db, 1)).toMatchObject({ todayWords: 2, streak: 0 })
    save(2, 'g', '旧文', '旧文新', 1)
    expect(getDailyGoal(db, 1)).toMatchObject({ todayWords: 3, streak: 1 })
  })

  it('关着时不留记录，删除书时清理每日数字及分章峰值', () => {
    save(1, 'off', '江南夜雨', '江南夜雨来', 1)
    expect(db.prepare('SELECT * FROM writing_chapter_peak').all()).toEqual([])
    setDailyGoal(db, 1, 2)
    save(1, 'on', '江南夜雨来', '江南夜雨来得快', 2)
    for (const table of ['writing_goal', 'writing_day', 'writing_chapter_peak']) {
      expect(db.prepare('SELECT * FROM ' + table).all()).toHaveLength(1)
    }
    db.exec('DELETE FROM novel WHERE id=1')
    for (const table of ['writing_goal', 'writing_day', 'writing_chapter_peak']) {
      expect(db.prepare('SELECT * FROM ' + table).all()).toEqual([])
    }
  })
})
