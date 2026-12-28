import { DatabaseSync } from 'node:sqlite'
import type { Router } from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { registerChapterVersionRoutes } from '../server/src/routes/chapters/versions'
import { persistGeneratedChapter } from '../server/src/services/chapterGeneration/persistence'
import { getPublishChapters } from '../server/src/services/publish/publishKit'
import { advanceStageSafely } from '../server/src/services/settle/stage'
import { maybeAutoSettle } from '../server/src/services/settle/settleRunner'

vi.mock('../server/src/services/settle/stage', () => ({ advanceStageSafely: vi.fn() }))
vi.mock('../server/src/services/settle/settleRunner', () => ({ maybeAutoSettle: vi.fn() }))

type Handler = (req: unknown, res: unknown, next: (err: unknown) => never) => void
let db: DatabaseSync
let handler: Handler

beforeEach(() => {
  vi.clearAllMocks()
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  applyMigrations(db)
  db.exec(`
    INSERT INTO novel (id, title, inspiration) VALUES (1, '书', '灵感');
    INSERT INTO chapter (id, novel_id, title, content, word_count, status)
      VALUES (1, 1, '第一章', '现在', 2, 'done');
    INSERT INTO chapter_version (id, chapter_id, content, note) VALUES (1, 1, '旧稿！', '手动快照');
  `)
  registerChapterVersionRoutes({
    get() {},
    patch() {},
    post(path: string, ...handlers: Handler[]) {
      if (path.endsWith('/:versionId/restore')) handler = handlers.at(-1)!
    }
  } as unknown as Router, db)
})

afterEach(() => db.close())

function restore(expectedContent = '现在') {
  const response = {
    statusCode: 200, payload: {} as Record<string, unknown>,
    status(code: number) { this.statusCode = code; return this },
    json(payload: Record<string, unknown>) { this.payload = payload }
  }
  const params = { novelId: '1', chapterId: '1', versionId: '1' }
  handler({ params, body: { expectedContent, operationId: '恢复之前的正文' } }, response, err => { throw err })
  return response
}

function chapter() {
  return db.prepare('SELECT content, word_count, status FROM chapter WHERE id = 1').get()
}

describe('恢复版本同步写作状态', () => {
  it.each(['planned', 'imported', 'failed', 'reviewed', 'done', 'written'])('%s 恢复不同正文后回到已写，可进入发布检查', status => {
    db.prepare('UPDATE chapter SET status = ?').run(status)
    expect(restore().statusCode).toBe(200)
    expect(chapter()).toEqual({ content: '旧稿！', word_count: 2, status: 'written' })
    expect(getPublishChapters(db, 1)).toEqual([{ id: 1, title: '第一章', content: '旧稿！' }])
    expect(advanceStageSafely).toHaveBeenCalledWith(db, 1, 'drafted', { by: 'restore' })
    expect(maybeAutoSettle).toHaveBeenCalledTimes(1)
  })

  it('空白章恢复纯英文，零汉字也属于有正文的已写章节', () => {
    db.exec("UPDATE chapter SET content = '　', status = 'planned'; UPDATE chapter_version SET content = '  YES!  '")
    expect(restore('　').statusCode).toBe(200)
    expect(chapter()).toEqual({ content: '  YES!  ', word_count: 0, status: 'written' })
    expect(getPublishChapters(db, 1)[0].content).toBe('  YES!  ')
    expect(db.prepare('SELECT COUNT(*) AS n FROM chapter_version').get()?.n).toBe(1)
  })

  it('生成途中恢复历史，迟到的生成结果只作候选，不能覆盖正文', () => {
    db.exec("UPDATE chapter SET status = 'generating', generation_token = '模拟生成'")
    expect(restore().statusCode).toBe(200)
    expect(chapter()?.status).toBe('written')
    const late = persistGeneratedChapter(db, {
      id: 1, novelId: 1, previousStatus: 'written', generationToken: '模拟生成', initialContent: '现在'
    }, { content: '迟到的新稿', aborted: false })
    expect(late.persisted).toBe(false)
    expect(db.prepare('SELECT content FROM chapter_version WHERE id = ?').get(late.candidateVersionId!)?.content).toBe('迟到的新稿')
    expect(chapter()).toEqual({ content: '旧稿！', word_count: 2, status: 'written' })
  })

  it.each(['planned', 'generating', 'written', 'reviewed', 'done'])('%s 同文恢复保留状态和阶段', status => {
    db.prepare('UPDATE chapter SET status = ?').run(status)
    db.exec("UPDATE chapter_version SET content = '现在'")
    const before = chapter()
    expect(restore().statusCode).toBe(200)
    expect(chapter()).toEqual(before)
    expect(db.prepare('SELECT note, content FROM chapter_version WHERE id != 1').all())
      .toEqual([{ note: '恢复前快照', content: '现在' }])
    expect(restore().payload).toMatchObject({ replayed: true, content: '现在' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM chapter_version').get()?.n).toBe(2)
    expect(advanceStageSafely).not.toHaveBeenCalled()
    expect(maybeAutoSettle).not.toHaveBeenCalled()
  })

  it('恢复回执写入失败，状态和正文连同恢复前快照一起回滚', () => {
    db.exec(`CREATE TRIGGER reject_restore BEFORE INSERT ON chapter_save_receipt
      WHEN NEW.operation_id='恢复之前的正文' BEGIN SELECT RAISE(ABORT, 'restore failed'); END`)
    const before = chapter()
    expect(() => restore()).toThrow('restore failed')
    expect(chapter()).toEqual(before)
    expect(db.prepare('SELECT COUNT(*) AS n FROM chapter_version').get()?.n).toBe(1)
    expect(advanceStageSafely).not.toHaveBeenCalled()
    expect(maybeAutoSettle).not.toHaveBeenCalled()
  })

  it('空版本和过期恢复不触碰原稿、状态或阶段', () => {
    const before = chapter()
    expect(() => restore('过期')).toThrowError(expect.objectContaining({ code: 'CHAPTER_CONTENT_CONFLICT' }))
    db.exec("UPDATE chapter_version SET content = '　 '")
    expect(restore().statusCode).toBe(400)
    expect(chapter()).toEqual(before)
    expect(advanceStageSafely).not.toHaveBeenCalled()
    expect(maybeAutoSettle).not.toHaveBeenCalled()
  })

  it('重放成功回执不撤销后来完成的审核', () => {
    expect(restore().statusCode).toBe(200)
    db.exec("UPDATE chapter SET status = 'reviewed'")
    expect(restore().payload).toMatchObject({ replayed: true })
    expect(chapter()?.status).toBe('reviewed')
    expect(advanceStageSafely).toHaveBeenCalledTimes(1)
    expect(maybeAutoSettle).toHaveBeenCalledTimes(1)
  })
})
