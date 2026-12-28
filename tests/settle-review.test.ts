// 审阅和撤销只触及内存 SQLite，候选由测试构造，不调模型。
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSettleRun } from '../server/src/services/settle/settleRunner'
import {
  adoptCandidate, batchDecide, previewCandidate, rejectCandidate, undoCandidate
} from '../server/src/services/settle/settleAdopt'
import { storeCandidateInTransaction, transaction } from '../server/src/services/settle/settleGuard'

const text = '渡船靠岸，少年藏起铜钱。'
let db: DatabaseSync
let novelId: number
let chapterId: number

function addCandidate(kind: string, payload: Record<string, unknown>, origin: 'ai' | 'local' = 'local') {
  const run = createSettleRun(db, novelId, { chapterId }, false)
  const candidate = {
    kind, op: kind === 'chapter_summary' ? 'update' : 'add',
    payload, evidenceQuote: text, confidence: 0.9
  }
  transaction(db, () => storeCandidateInTransaction(db, run, chapterId, text, candidate, 0, origin))
  const row = db.prepare('SELECT id FROM settle_candidate WHERE novel_id = ? AND chapter_id = ? AND kind = ? AND evidence_quote = ?')
    .get(novelId, chapterId, kind, text)
  return Number(row?.id)
}

function addSummaryCandidate(summary = '少年藏钱后登上渡船。', origin: 'ai' | 'local' = 'local') {
  return addCandidate('chapter_summary', { summary }, origin)
}

beforeEach(() => {
  db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('审阅测试书', '隔离测试')").run().lastInsertRowid)
  chapterId = Number(db.prepare(`INSERT INTO chapter (novel_id, title, summary, content, status, stage)
    VALUES (?, '渡船', '作者原有摘要', ?, 'written', 'drafted')`).run(novelId, text).lastInsertRowid)
})
afterEach(() => db.close())

describe('候选预览、采纳和撤销保护', () => {
  it('用预览版本采纳单项摘要，再撤销到原值', () => {
    const id = addSummaryCandidate()
    const preview = previewCandidate(db, novelId, id)
    expect(preview).toMatchObject({ before: '作者原有摘要', after: '少年藏钱后登上渡船。', operation: 'update' })

    const adopted = adoptCandidate(db, novelId, id, preview.revision)
    expect(adopted.applied.candidate.status).toBe('adopted')
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe('少年藏钱后登上渡船。')

    expect(undoCandidate(db, novelId, id).candidate.status).toBe('pending')
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe('作者原有摘要')
    expect(() => adoptCandidate(db, novelId, id, preview.revision)).toThrow(/预览已过期/)
    const refreshed = previewCandidate(db, novelId, id)
    expect(refreshed.revision).not.toBe(preview.revision)
    expect(adoptCandidate(db, novelId, id, refreshed.revision).ok).toBe(true)
  })

  it('预览后作者修改摘要时拒绝采纳并保留新稿', () => {
    const id = addSummaryCandidate()
    const preview = previewCandidate(db, novelId, id)
    db.prepare('UPDATE chapter SET summary = ? WHERE id = ?').run('作者刚刚改过的摘要', chapterId)

    expect(() => adoptCandidate(db, novelId, id, preview.revision)).toThrow()
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe('作者刚刚改过的摘要')
  })

  it('采纳后作者又改稿时，撤销保护作者的新内容', () => {
    const id = addSummaryCandidate()
    const preview = previewCandidate(db, novelId, id)
    adoptCandidate(db, novelId, id, preview.revision)
    db.prepare('UPDATE chapter SET summary = ? WHERE id = ?').run('采纳之后的作者修改', chapterId)

    expect(previewCandidate(db, novelId, id)).toEqual(preview)
    expect(() => undoCandidate(db, novelId, id)).toThrow()
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe('采纳之后的作者修改')
  })

  it('正文被编辑后，旧候选预览不能再采纳', () => {
    const id = addSummaryCandidate()
    db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run(text + '后来又补了一句。', chapterId)

    expect(() => previewCandidate(db, novelId, id)).toThrow()
    expect(() => adoptCandidate(db, novelId, id)).toThrow()
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe('作者原有摘要')
  })

  it('跨书预览、采纳、拒绝和撤销都不能改变原书状态', () => {
    const other = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('别书', '测试')").run().lastInsertRowid)
    const id = addSummaryCandidate()
    const preview = previewCandidate(db, novelId, id)
    expect(() => previewCandidate(db, other, id)).toThrow(/候选不存在/)
    expect(() => adoptCandidate(db, other, id, preview.revision)).toThrow(/候选不存在/)
    expect(() => rejectCandidate(db, other, id, '不适用')).toThrow(/候选不存在/)
    expect(previewCandidate(db, novelId, id)).toEqual(preview)

    adoptCandidate(db, novelId, id, preview.revision)
    expect(() => undoCandidate(db, other, id)).toThrow(/候选不存在/)
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe(preview.after)
  })

  it('已存在相同摘要时保留原稿，不生成可撤销写入', () => {
    const id = addSummaryCandidate('作者原有摘要')
    const preview = previewCandidate(db, novelId, id)
    expect(preview.operation).toBe('unchanged')
    const result = adoptCandidate(db, novelId, id, preview.revision)
    expect(result.applied.candidate.result.canUndo).toBe(false)
    expect(() => undoCandidate(db, novelId, id)).toThrow()
    expect(db.prepare('SELECT summary, content FROM chapter WHERE id = ?').get(chapterId)).toEqual({
      summary: '作者原有摘要', content: text
    })
  })

  it('批量采纳去重，过期或缺少预览的项目保留待审，其余项目仍可采纳', () => {
    const id = addSummaryCandidate()
    const old = addCandidate('foreshadow', { content: '铜钱的来历尚未揭晓。' })
    const missing = addCandidate('world_entry_new', { name: '铜钱' })
    const preview = previewCandidate(db, novelId, id)
    const result = batchDecide(db, novelId, [old, id, missing, id], 'adopt', '', {
      [id]: preview.revision, [old]: 'expired'
    })
    expect(result).toMatchObject({
      ok: false, adopted: [id], rejected: [],
      failed: [{ id: old, error: expect.stringContaining('预览已过期') }, { id: missing, error: expect.stringContaining('缺少') }]
    })
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe(preview.after)
    expect(previewCandidate(db, novelId, old).operation).toBe('insert')
    expect(previewCandidate(db, novelId, missing).operation).toBe('insert')
    expect(db.prepare('SELECT COUNT(*) AS n FROM foreshadow WHERE novel_id = ?').get(novelId)?.n).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS n FROM world_entry WHERE novel_id = ?').get(novelId)?.n).toBe(0)
  })

  it('拒绝须有理由，之后同一引文不再入队或被旧预览采纳', () => {
    const id = addSummaryCandidate()
    const preview = previewCandidate(db, novelId, id)
    expect(() => rejectCandidate(db, novelId, id, '  ')).toThrow()
    const result = rejectCandidate(db, novelId, id, '  与原稿有出入  ')
    expect(result.candidate).toMatchObject({ status: 'rejected', decisionNote: '与原稿有出入' })
    expect(addSummaryCandidate('再次建议', 'ai')).toBe(id)
    expect(() => adoptCandidate(db, novelId, id, preview.revision)).toThrow()
    expect(db.prepare('SELECT summary FROM chapter WHERE id = ?').get(chapterId)?.summary).toBe('作者原有摘要')
  })

  it('同引文的 AI 建议可替换本地候选，旧窗口确认无效，同类改写不重复入队', () => {
    const local = addSummaryCandidate()
    const preview = previewCandidate(db, novelId, local)
    const ai = addSummaryCandidate('少年悄悄藏钱。', 'ai')
    expect(ai).not.toBe(local)
    expect(() => adoptCandidate(db, novelId, local, preview.revision)).toThrow(/候选不存在/)
    expect(addSummaryCandidate('改写一次。', 'ai')).toBe(ai)
    expect(addSummaryCandidate('本地改写。')).toBe(ai)
    expect(previewCandidate(db, novelId, ai).after).toBe('少年悄悄藏钱。')
    expect(db.prepare('SELECT COUNT(*) AS n FROM settle_candidate WHERE novel_id = ?').get(novelId)?.n).toBe(1)
  })

  it('新增世界书条目被其他事实引用后不得级联删除，先撤销事实后可再撤销条目', () => {
    const entry = addCandidate('world_entry_new', { name: '铜钱', description: '少年藏起的铜钱。' })
    const entryId = adoptCandidate(db, novelId, entry, previewCandidate(db, novelId, entry).revision).applied.targetId
    expect(entryId).toBeGreaterThan(0)
    const fact = addCandidate('world_fact', { entryId, entryName: '铜钱', fact: '少年把铜钱藏了起来。' })
    adoptCandidate(db, novelId, fact, previewCandidate(db, novelId, fact).revision)

    expect(() => undoCandidate(db, novelId, entry)).toThrow(/关联事实/)
    expect(db.prepare('SELECT fact FROM world_fact WHERE entry_id = ?').get(entryId)?.fact).toBe('少年把铜钱藏了起来。')
    expect(db.prepare('SELECT name FROM world_entry WHERE id = ?').get(entryId)?.name).toBe('铜钱')
    undoCandidate(db, novelId, fact)
    undoCandidate(db, novelId, entry)
    expect(db.prepare('SELECT id FROM world_fact WHERE entry_id = ?').get(entryId)).toBeUndefined()
    expect(db.prepare('SELECT id FROM world_entry WHERE id = ?').get(entryId)).toBeUndefined()
  })
})
