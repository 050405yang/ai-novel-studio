import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { generateChapter } from '../server/src/services/chapterGeneration/orchestrator'
import { ChapterSaveConflict } from '../server/src/services/chapterSave'
import { callLlm } from '../server/src/services/llm/caller'
import { ConfigError } from '../server/src/services/llm/errors'

vi.mock('../server/src/services/llm/caller', () => ({ callLlm: vi.fn() }))

describe('正文生成缺少配置时不抢占章节', () => {
  let db: DatabaseSync
  beforeEach(() => {
    db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
    applyMigrations(db)
    seedIfEmpty(db)
    db.exec(`
      INSERT INTO novel(id,title,inspiration) VALUES(1,'测试书','灵感');
      INSERT INTO chapter(id,novel_id,title,status,content,updated_at,generation_token)
        VALUES(1,1,'第一章','written','作者原稿','2001-01-01 00:00:00','previous');
    `)
  })
  afterEach(() => {
    db.close()
    vi.clearAllMocks()
  })

  it.each(['未保存 API Key', '缺少正文生成路由'])('%s 时不重写时间、生成标识或原稿', async (scenario) => {
    if (scenario === '缺少正文生成路由') db.exec("DELETE FROM model_route WHERE task_type = 'prose'")
    const query = db.prepare('SELECT * FROM chapter WHERE id=1')
    const before = query.get()
    const changes = db.prepare('SELECT total_changes() AS n')
    const count = changes.get()
    await expect(generateChapter(db, 1, 1)).rejects.toThrow(ConfigError)
    expect(query.get()).toEqual(before)
    expect(changes.get()).toEqual(count)
    expect(callLlm).not.toHaveBeenCalled()
  })

  it('先识别错误章节、重试期间人工修改和已有生成任务，不用配置错误掩盖冲突', async () => {
    await expect(generateChapter(db, 2, 1)).rejects.toThrow('chapter not found')
    await expect(generateChapter(db, 1, 1, { expectedContent: '旧稿' })).rejects.toThrow(ChapterSaveConflict)
    db.exec("UPDATE chapter SET status='generating',generation_token='new' WHERE id=1")
    await expect(generateChapter(db, 1, 1)).rejects.toThrow('章节正在生成')
    await expect(generateChapter(db, 1, 1, { expectedContent: '作者原稿' })).rejects.toThrow(ChapterSaveConflict)
    expect(db.prepare('SELECT status,generation_token FROM chapter WHERE id=1').get())
      .toMatchObject({ status: 'generating', generation_token: 'new' })
    expect(callLlm).not.toHaveBeenCalled()
  })
})
