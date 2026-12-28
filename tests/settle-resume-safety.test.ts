// 重放旧版任务退出时的持久化状态，仅使用内存 SQLite 和模拟模型。
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { callLlmJson } from '../server/src/services/jsonSafe'
import {
  createSettleRun, getSettleRun, listCandidates, listSettleRuns, processSettleRun, processSettleRunLlm
} from '../server/src/services/settle/settleRunner'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))

const text = '渡船靠岸，少年藏起铜钱。'
const summary = { kind: 'chapter_summary', op: 'update', payload: { summary: '少年藏钱渡河。' }, evidenceQuote: text, confidence: 0.85 }
const ai = { llm: true, llmKinds: ['chapter_summary'] }
let db: DatabaseSync
let novelId: number
let first: number

function chapter(book = novelId): number {
  return Number(db.prepare(`INSERT INTO chapter (novel_id, title, content, status, stage)
    VALUES (?, '测试单章', ?, 'written', 'drafted')`).run(book, text).lastInsertRowid)
}

beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('甲书', '试验')").run().lastInsertRowid)
  first = chapter()
  vi.mocked(callLlmJson).mockReset().mockResolvedValue([])
})
afterEach(() => db.close())

describe('提取在途可见性和中断恢复', () => {
  it.each(['queued', 'running'])('在途 %s 不会被后面的二十项本地任务挤出列表', status => {
    const run = createSettleRun(db, novelId, { ...ai, chapterId: first }, false)
    db.prepare('UPDATE settle_run SET status = ? WHERE id = ?').run(status, run.id)
    for (let i = 0; i < 20; i++) {
      const local = createSettleRun(db, novelId, { chapterId: chapter() }, false)
      processSettleRun(db, local.id)
      expect(getSettleRun(db, novelId, local.id).status).toBe('done')
    }
    const list = listSettleRuns(db, novelId)
    expect(list.some(item => item.id === run.id && item.status === status)).toBe(true)
  })

  it('同书 AI 在途时拒绝第二项 AI，异书和本地仍独立，完成后可再次提交', async () => {
    const run = createSettleRun(db, novelId, { ...ai, chapterId: first }, false)
    const next = chapter()
    expect(() => createSettleRun(db, novelId, { ...ai, chapterId: next }, false))
      .toThrowError(expect.objectContaining({ status: 409 }))
    const other = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('乙书', '试验')").run().lastInsertRowid)
    const foreign = createSettleRun(db, other, { ...ai, chapterId: chapter(other) }, false)
    expect(listSettleRuns(db, novelId).some(item => item.id === foreign.id)).toBe(false)
    const local = createSettleRun(db, novelId, { chapterId: next }, false)
    processSettleRun(db, local.id)
    await processSettleRunLlm(db, run.id)
    expect(createSettleRun(db, novelId, ai, false).status).toBe('queued')
  })

  it('请求已发出但结果未知时仅本地兜底，继续此前尚未发出的类别', async () => {
    const run = createSettleRun(db, novelId, { llm: true, llmKinds: ['chapter_summary', 'timeline_event'] }, false)
    const current = { chapterId: first, kind: 'chapter_summary' }
    const progress = { ...run.progress, current, finishedKinds: { [first]: [] } }
    db.prepare("UPDATE settle_run SET status = 'queued', progress_json = ? WHERE id = ?").run(JSON.stringify(progress), run.id)
    await processSettleRunLlm(db, run.id)
    const after = getSettleRun(db, novelId, run.id)
    expect(vi.mocked(callLlmJson).mock.calls.map(args => args[4])).toEqual(['settle-timeline-event'])
    expect(after).toMatchObject({ status: 'done', done: 1, progress: {
      degraded: [{ ...current, reason: 'interrupted' }], finishedKinds: { [first]: ['chapter_summary', 'timeline_event'] }
    } })
    const rows = listCandidates(db, novelId, { kind: 'chapter_summary', runId: run.id })
    expect(rows.map(row => row.result.origin)).toEqual(['local'])
  })

  it('候选已落库而进度仍停在调用中，保留既有 AI 结果，不重发也不新增同类本地结果', async () => {
    const run = createSettleRun(db, novelId, ai, false)
    let checkpoint: Record<string, unknown> | undefined
    vi.mocked(callLlmJson).mockImplementationOnce(async () => {
      checkpoint = getSettleRun(db, novelId, run.id).progress
      return [summary]
    })
    await processSettleRunLlm(db, run.id)
    expect(checkpoint?.current).toEqual({ chapterId: first, kind: 'chapter_summary' })
    const result = () => listCandidates(db, novelId, { runId: run.id, kind: 'chapter_summary' })
    const before = result()
    expect(before.map(row => row.result.origin)).toEqual(['ai'])
    // 恢复到旧版在候选 INSERT 和任务进度 UPDATE 之间退出后的状态，保留候选和旧的进度。
    db.prepare("UPDATE settle_run SET status = 'queued', done = 0, progress_json = ? WHERE id = ?")
      .run(JSON.stringify(checkpoint), run.id)
    await processSettleRunLlm(db, run.id)
    expect(callLlmJson).toHaveBeenCalledTimes(1)
    expect(result()).toEqual(before)
    expect(getSettleRun(db, novelId, run.id)).toMatchObject({ status: 'done', done: 1 })
  })

  it.each([false, true])('已记入失败的章节不会因恢复而重复统计，AI 开关 %s', async llm => {
    const second = chapter()
    const run = createSettleRun(db, novelId, llm ? ai : {}, false)
    db.prepare("UPDATE chapter SET content = '' WHERE id = ?").run(first)
    const failed = [{ chapterId: first, reason: '章节无正文' }]
    db.prepare("UPDATE settle_run SET status = 'queued', progress_json = ? WHERE id = ?")
      .run(JSON.stringify({ ...run.progress, failed }), run.id)
    await processSettleRunLlm(db, run.id)
    const after = getSettleRun(db, novelId, run.id)
    expect(after).toMatchObject({ status: 'done', done: 1, total: 2, progress: { failed, completed: [second] } })
    expect(callLlmJson).toHaveBeenCalledTimes(llm ? 1 : 0)
  })

  it('对照组，已标记完成的类别不会重新请求', async () => {
    const run = createSettleRun(db, novelId, { llm: true, llmKinds: ['chapter_summary', 'timeline_event'] }, false)
    const progress = { ...run.progress, finishedKinds: { [first]: ['chapter_summary'] } }
    db.prepare("UPDATE settle_run SET progress_json = ? WHERE id = ?").run(JSON.stringify(progress), run.id)
    await processSettleRunLlm(db, run.id)
    expect(vi.mocked(callLlmJson).mock.calls.map(args => args[4])).toEqual(['settle-timeline-event'])
  })
})
