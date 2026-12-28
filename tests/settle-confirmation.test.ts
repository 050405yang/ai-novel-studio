// 仅内存数据库、回环接口和模拟模型。确认清单与后台任务之间不得扩大正文范围。
import { DatabaseSync } from 'node:sqlite'
import express from 'express'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSettleRouter } from '../server/src/routes/settle'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { callLlmJson } from '../server/src/services/jsonSafe'
import { textHash } from '../server/src/services/settle/settleGuard'
import { createSettleRun, getSettleRun, listSettleRuns, processSettleRunLlm } from '../server/src/services/settle/settleRunner'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))

const text = '灯塔熄灭前，少年收起船票。'
const changed = '另一处编辑后才出现的正文。'
const llmKinds: Array<'chapter_summary'> = ['chapter_summary']
let db: DatabaseSync
let book: number
let first: number

function chapter(content: string): number {
  return Number(db.prepare("INSERT INTO chapter (novel_id,title,content,status,stage) VALUES (?,'码头',?,'written','drafted')")
    .run(book, content).lastInsertRowid)
}

function order(hash?: string) {
  const confirmation = hash ? { sources: { [first]: hash }, llmKinds, requests: 1 } : undefined
  return { chapterIds: [first], llm: true, llmKinds, ...(confirmation && { confirmation }) }
}

beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  applyMigrations(db)
  seedIfEmpty(db)
  book = Number(db.prepare("INSERT INTO novel (title,inspiration) VALUES ('甲书','海港')").run().lastInsertRowid)
  first = chapter(text)
  vi.mocked(callLlmJson).mockReset().mockResolvedValue([])
})
afterEach(() => db.close())

describe('AI 提取范围确认', () => {
  it('读取选章清单后、提交前正文改变，拒绝旧确认，不向模型发送新正文', async () => {
    const app = express()
    app.use(express.json())
    app.use('/books', createSettleRouter(db))
    app.use(apiErrorMiddleware)
    const server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server.once('listening', resolve))
    try {
      const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/books/' + book + '/settle'
      const list = await (await fetch(url + '/chapters')).json() as { chapters: { id: number; sourceHash?: string }[] }
      expect(JSON.stringify(list)).not.toContain(text)
      db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run(changed, first)
      const body = order(list.chapters[0].sourceHash)
      const res = await fetch(url + '/run', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })
      if (res.status === 202) await vi.waitFor(() => expect(listSettleRuns(db, book)[0]?.status).toBe('done'))
      expect.soft(res.status).toBe(409)
      expect.soft(listSettleRuns(db, book)).toHaveLength(0)
      expect.soft(callLlmJson).not.toHaveBeenCalled()
      expect(list.chapters).toMatchObject([{ id: first, sourceHash: textHash(text) }])
    } finally {
      server.close()
    }
  })

  it('新增同书章节不会扩大已选范围，重复调度不重发', async () => {
    const body = order(textHash(text))
    chapter(changed)
    const run = createSettleRun(db, book, body, false)
    expect(run.scope).toEqual({ chapterIds: [first], mode: 'batch', llm: true, llmKinds })
    await Promise.all([processSettleRunLlm(db, run.id), processSettleRunLlm(db, run.id)])
    await processSettleRunLlm(db, run.id)
    expect(callLlmJson).toHaveBeenCalledTimes(1)
    expect(vi.mocked(callLlmJson).mock.calls[0][2].messages[0].content).not.toContain(changed)
    expect(getSettleRun(db, book, run.id)).toMatchObject({ status: 'done', done: 1, total: 1 })
  })

  it('章节、同数量的类别替换、预估次数和隐式全书均不能绕过原确认', () => {
    const body = order(textHash(text))
    const second = chapter(changed)
    for (const input of [
      { ...body, chapterIds: [first, second] },
      { ...body, chapterIds: [second] },
      { ...body, chapterIds: undefined },
      { ...body, llmKinds: ['world_fact'] },
      { ...body, llmKinds: undefined },
      { ...body, confirmation: { ...body.confirmation!, requests: 2 } }
    ]) expect(() => createSettleRun(db, book, input, false)).toThrowError(expect.objectContaining({ status: 409 }))
    expect(listSettleRuns(db, book)).toHaveLength(0)
    expect(callLlmJson).not.toHaveBeenCalled()
  })

  it('收单后另一章变更，重启不重发在途类别、不发送新内容，未开始的原选项仍可继续', async () => {
    const second = chapter(text)
    const kinds: Array<'chapter_summary' | 'timeline_event'> = ['chapter_summary', 'timeline_event']
    const run = createSettleRun(db, book, {
      chapterIds: [first, second], llm: true, llmKinds: kinds,
      confirmation: { sources: { [first]: textHash(text), [second]: textHash(text) }, llmKinds: kinds, requests: 4 }
    }, false)
    const current = { chapterId: first, kind: 'chapter_summary' }
    db.prepare("UPDATE settle_run SET status = 'running', progress_json = ? WHERE id = ?")
      .run(JSON.stringify({ ...run.progress, current, finishedKinds: { [first]: [] } }), run.id)
    db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run(changed, second)
    chapter(changed)
    await processSettleRunLlm(db, run.id)
    expect(vi.mocked(callLlmJson).mock.calls.map(args => args[4])).toEqual(['settle-timeline-event'])
    expect(vi.mocked(callLlmJson).mock.calls[0][2].messages[0].content).not.toContain(changed)
    expect(getSettleRun(db, book, run.id)).toMatchObject({ status: 'done', done: 1, total: 2, progress: {
      completed: [first], failed: [{ chapterId: second }], degraded: [{ ...current, reason: 'interrupted' }]
    } })
  })
})
