// 与选章列表使用同一套全书序号。仅使用内存 SQLite 和模拟模型。
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { callLlmJson } from '../server/src/services/jsonSafe'
import { createSettleRun, getSettleRun, processSettleRunLlm } from '../server/src/services/settle/settleRunner'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))

let db: DatabaseSync
let novelId: number

function addChapter(title: string, content: string, book = novelId): number {
  return Number(db.prepare(`INSERT INTO chapter (novel_id, title, content, status, stage)
    VALUES (?, ?, ?, 'written', 'drafted')`).run(book, title, content).lastInsertRowid)
}

beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('范围测试书', '隔离测试')").run().lastInsertRowid)
  vi.mocked(callLlmJson).mockReset().mockResolvedValue([])
})
afterEach(() => db.close())

describe('章节范围和模型请求数', () => {
  it('章节范围按全书序号选择，空白章节仍占序号', () => {
    addChapter('第一章', '第一章正文。')
    addChapter('第二章空白', '   ')
    const third = addChapter('第三章', '第三章正文。')
    addChapter('第四章', '第四章正文。')

    const run = createSettleRun(db, novelId, { fromChapter: 3, toChapter: 3 }, false)

    expect(run.scope.chapterIds).toEqual([third])
    expect(run.total).toBe(1)
  })

  it('仅给出起点时，取该章到末章之间的有正文各章', () => {
    addChapter('第一章空白', '')
    addChapter('第二章', '渡船靠岸。')
    const third = addChapter('第三章', '少年收好铜钱。')
    addChapter('第四章空白', '  ')
    const fifth = addChapter('第五章', '船头传来笑声。')

    expect(createSettleRun(db, novelId, { fromChapter: 3 }, false).scope.chapterIds).toEqual([third, fifth])
  })

  it('仅给出终点时，空白章不能使后文被提前纳入', () => {
    const first = addChapter('第一章', '渡船靠岸。')
    addChapter('第二章空白', '\n\t')
    addChapter('第三章', '少年收好铜钱。')

    expect(createSettleRun(db, novelId, { toChapter: 2 }, false).scope.chapterIds).toEqual([first])
  })

  it('只选空白章时拒绝建任务，不能改为处理后面的正文', () => {
    const blank = addChapter('第一章空白', '　\n')
    addChapter('第二章', '渡船靠岸。')
    expect(() => createSettleRun(db, novelId, { chapterIds: [blank] }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { fromChapter: 1, toChapter: 1, llm: true }, false)).toThrow()
    expect(db.prepare('SELECT count(*) AS n FROM settle_run').get()?.n).toBe(0)
    expect(callLlmJson).not.toHaveBeenCalled()
  })

  it('指定章节去重并恢复书序，列表含跨书章节或空章时整次拒绝', () => {
    const otherBook = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('另一本书', '测试')").run().lastInsertRowid)
    const first = addChapter('第一章', '渡船靠岸。')
    const other = addChapter('别书', '别书正文。', otherBook)
    const blank = addChapter('第二章空白', '')
    const third = addChapter('第三章', '少年收好铜钱。')
    for (const invalid of [other, blank]) {
      expect(() => createSettleRun(db, novelId, { chapterIds: [first, invalid] }, false)).toThrow()
    }
    expect(db.prepare('SELECT count(*) AS n FROM settle_run').get()?.n).toBe(0)
    const run = createSettleRun(db, novelId, { chapterIds: [third, first, third] }, false)
    expect(run.scope.chapterIds).toEqual([first, third])
    expect(run.total).toBe(2)
  })

  it('同一类别只请求一次，首章成功、次章失败时各自计数并保留首章结果', async () => {
    const first = addChapter('第一章', '渡船靠岸，少年收好铜钱。')
    addChapter('第二章', '不在所选范围。')
    const third = addChapter('第三章', '江面上响起喊声。')
    vi.mocked(callLlmJson).mockResolvedValueOnce([{
      kind: 'chapter_summary', op: 'update', payload: { summary: '船至岸边，少年收钱。' },
      evidenceQuote: '渡船靠岸，少年收好铜钱。', confidence: 0.9
    }]).mockRejectedValueOnce(new Error('模拟模型失败'))
    const run = createSettleRun(db, novelId, {
      chapterIds: [third, first, first], llm: true, llmKinds: ['chapter_summary', 'chapter_summary']
    }, false)
    await processSettleRunLlm(db, run.id)

    expect(vi.mocked(callLlmJson).mock.calls.map(call => call[4])).toEqual(['settle-chapter-summary', 'settle-chapter-summary'])
    expect(getSettleRun(db, novelId, run.id)).toMatchObject({
      status: 'done', total: 2, done: 2,
      progress: { completed: [first, third], llm: { used: 1, degraded: 1 } }
    })
    const summaries = db.prepare(`SELECT chapter_id, status, json_extract(result_json, '$.origin') AS origin
      FROM settle_candidate WHERE run_id = ? AND kind = 'chapter_summary' ORDER BY chapter_id`).all(run.id)
    expect(summaries).toEqual([
      { chapter_id: first, status: 'pending', origin: 'ai' },
      { chapter_id: third, status: 'pending', origin: 'local' }
    ])
  })

  it('只请求所选章节和类别，任务进度与总章数一致', async () => {
    const first = addChapter('第一章', '林默推开茶馆的门。')
    addChapter('第二章空白', '')
    const third = addChapter('第三章', '雨停以后，林默回到渡口。')
    const run = createSettleRun(db, novelId, {
      fromChapter: 1, toChapter: 3, llm: true, llmKinds: ['chapter_summary']
    }, false)

    await processSettleRunLlm(db, run.id)

    expect(vi.mocked(callLlmJson)).toHaveBeenCalledTimes(2)
    expect(getSettleRun(db, novelId, run.id)).toMatchObject({
      status: 'done', total: 2, done: 2,
      progress: { completed: [first, third], llm: { used: 0, degraded: 2 } }
    })
  })

  it('排斥互斥或无效的章节范围选择', () => {
    const id = addChapter('第一章', '有正文。')
    expect(() => createSettleRun(db, novelId, { chapterId: id, fromChapter: 1 }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { fromChapter: 2, toChapter: 1 }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { fromChapter: 100 }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { chapterIds: [id], chapterId: id }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { chapterIds: [], llm: true }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { llm: false, llmKinds: ['chapter_summary'] }, false)).toThrow()
    expect(() => createSettleRun(db, novelId, { llm: true, llmKinds: ['unknown'] }, false)).toThrow()
    expect(db.prepare('SELECT count(*) AS n FROM settle_run').get()?.n).toBe(0)
  })
})
