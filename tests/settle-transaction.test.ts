// 只对内存数据库注入故障，验证进度、候选和作者原稿的提交边界。
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { callLlmJson } from '../server/src/services/jsonSafe'
import { createSettleRun, getSettleRun, listCandidates, processSettleRunLlm, resumeSettleRuns } from '../server/src/services/settle/settleRunner'
import { adoptCandidate, previewCandidate, undoCandidate } from '../server/src/services/settle/settleAdopt'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))

let db: DatabaseSync
let novelId: number
let chapterId: number
const content = '清晨，少年在渡口收好铜钱。'
const kind = 'chapter_summary'
const summary = '少年在岸边藏钱。'

beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true })
  applyMigrations(db)
  seedIfEmpty(db)
  novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('事务测试', '隔离测试')").run().lastInsertRowid)
  chapterId = Number(db.prepare(`INSERT INTO chapter (novel_id, title, content, summary, status, stage)
    VALUES (?, '渡口', ?, '作者原有摘要', 'written', 'drafted')`).run(novelId, content).lastInsertRowid)
  vi.mocked(callLlmJson).mockReset().mockResolvedValue([{
    kind, op: 'update', payload: { summary }, evidenceQuote: content, confidence: 0.9
  }])
})
afterEach(() => {
  vi.useRealTimers()
  db.close()
})

function startAi() {
  return createSettleRun(db, novelId, { chapterId, llm: true, llmKinds: [kind] }, false)
}

describe('提取和审阅的事务回滚', () => {
  it('本地步骤进度落库失败时，本步候选、计数和完成标记全部回滚', async () => {
    const run = startAi()
    db.exec(`CREATE TEMP TRIGGER fail_local BEFORE UPDATE OF progress_json ON settle_run
      WHEN json_array_length(NEW.progress_json, '$.localCompleted') > 0
        AND json_array_length(NEW.progress_json, '$.failed') = 0
      BEGIN SELECT RAISE(ABORT, '模拟本地进度保存失败'); END`)
    await processSettleRunLlm(db, run.id)
    const after = getSettleRun(db, novelId, run.id)
    expect(callLlmJson).not.toHaveBeenCalled()
    expect(listCandidates(db, novelId, { runId: run.id })).toHaveLength(0)
    expect(after.progress).toMatchObject({
      failed: [{ chapterId, reason: '模拟本地进度保存失败' }], completed: [], localCompleted: [], created: 0, duplicates: 0
    })
  })

  it('AI 进度保存失败，保留已提交的本地候选，不虚报成功和完成类别', async () => {
    const run = startAi()
    db.exec(`CREATE TEMP TRIGGER fail_ai BEFORE UPDATE OF progress_json ON settle_run
      WHEN json_extract(NEW.progress_json, '$.llm.used') = 1
        AND json_array_length(NEW.progress_json, '$.failed') = 0
      BEGIN SELECT RAISE(ABORT, '模拟模型进度保存失败'); END`)
    await processSettleRunLlm(db, run.id)
    const after = getSettleRun(db, novelId, run.id)
    const saved = listCandidates(db, novelId, { runId: run.id })
    expect(callLlmJson).toHaveBeenCalledTimes(1)
    expect(saved.length).toBeGreaterThan(0)
    expect(saved.some(c => c.kind === kind)).toBe(false)
    expect.soft(after.progress).toMatchObject({
      failed: [{ chapterId, reason: '模拟模型进度保存失败' }], completed: [], localCompleted: [chapterId],
      created: saved.length, llm: { used: 0, degraded: 0 }
    })
    expect((after.progress.finishedKinds as Record<number, string[]>)[chapterId] ?? []).toEqual([])
  })

  it.each([false, true])('进度写入突然中断，重启后不重复计数或重发模型请求，AI 开关 %s', async llm => {
    const run = llm ? startAi() : createSettleRun(db, novelId, { chapterId }, false)
    // 模拟已无法写入进度或失败状态，强制保留旧检查点。AI 只在请求已经发出后中断。
    db.exec(`CREATE TEMP TRIGGER stop_progress BEFORE UPDATE OF progress_json ON settle_run
      WHEN ${llm ? "json_extract(OLD.progress_json, '$.current.kind') IS NOT NULL" : '1'}
      BEGIN SELECT RAISE(ABORT, '模拟进度写入中断'); END`)
    await expect(processSettleRunLlm(db, run.id)).rejects.toThrow('模拟进度写入中断')
    const checkpoint = getSettleRun(db, novelId, run.id)
    expect(checkpoint.status).toBe('running')
    if (llm) expect(checkpoint.progress.current).toEqual({ chapterId, kind })
    db.exec('DROP TRIGGER stop_progress')
    vi.useFakeTimers()
    expect(resumeSettleRuns(db)).toBe(1)
    await vi.runAllTimersAsync()
    const saved = listCandidates(db, novelId, { runId: run.id })
    expect(saved.length).toBeGreaterThan(0)
    expect(callLlmJson).toHaveBeenCalledTimes(llm ? 1 : 0)
    const after = getSettleRun(db, novelId, run.id)
    expect(after).toMatchObject({
      status: 'done', done: 1, progress: { created: saved.length, duplicates: 0, failed: [], completed: [chapterId] }
    })
    if (llm) expect(after.progress.degraded).toEqual([{ chapterId, kind, reason: 'interrupted' }])
    expect(resumeSettleRuns(db)).toBe(0)
  })

  it('SQLite 已自动回滚时，保留原始写入错误和完整原稿', async () => {
    const run = startAi()
    await processSettleRunLlm(db, run.id)
    const pending = listCandidates(db, novelId, { runId: run.id, kind })[0]
    const preview = previewCandidate(db, novelId, pending.id)
    db.exec(`CREATE TEMP TRIGGER rollback_review BEFORE UPDATE OF status ON settle_candidate
      BEGIN SELECT RAISE(ROLLBACK, '模拟数据库自动回滚'); END`)
    expect.soft(() => adoptCandidate(db, novelId, pending.id, preview.revision)).toThrow('模拟数据库自动回滚')
    expect(db.prepare('SELECT content, summary FROM chapter WHERE id = ?').get(chapterId))
      .toEqual({ content, summary: '作者原有摘要' })
    expect(listCandidates(db, novelId, { runId: run.id, kind })).toEqual([pending])
  })

  it('采纳或撤销的候选状态保存失败时，保留此前已提交的摘要及审阅状态', async () => {
    const run = startAi()
    await processSettleRunLlm(db, run.id)
    const candidate = () => listCandidates(db, novelId, { runId: run.id, kind })[0]
    const chapter = () => db.prepare('SELECT content, summary FROM chapter WHERE id = ?').get(chapterId)
    const pending = candidate()
    const preview = previewCandidate(db, novelId, pending.id)
    const trigger = `CREATE TEMP TRIGGER fail_review BEFORE UPDATE OF status ON settle_candidate
      BEGIN SELECT RAISE(ABORT, '模拟候选状态保存失败'); END`
    db.exec(trigger)
    expect(() => adoptCandidate(db, novelId, pending.id, preview.revision)).toThrow('模拟候选状态保存失败')
    expect(candidate()).toEqual(pending)
    expect(chapter()).toEqual({ content, summary: '作者原有摘要' })
    db.exec('DROP TRIGGER fail_review')
    adoptCandidate(db, novelId, pending.id, preview.revision)
    const adopted = candidate()
    db.exec(trigger)
    expect(() => undoCandidate(db, novelId, pending.id)).toThrow('模拟候选状态保存失败')
    expect(candidate()).toEqual(adopted)
    expect(chapter()).toEqual({ content, summary })
  })
})
