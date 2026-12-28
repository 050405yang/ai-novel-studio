// 战役十一（D180–181）：章摘要、伏笔、时间线抽取与逐类降级（mock callLlmJson，不真调模型）
import { describe, expect, it, vi, beforeEach } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSettleRouter } from '../server/src/routes/settle'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { extractCandidatesDeterministic } from '../server/src/services/settle/extract'
import {
  createSettleRun, processSettleRun, processSettleRunLlm, listCandidates, getSettleRun
} from '../server/src/services/settle/settleRunner'
import { validateEvidenceQuote } from '../server/src/services/settle/evidence'
import { adoptCandidate } from '../server/src/services/settle/settleAdopt'
import {
  buildSettleContext, extractChapterSummaryWithLlm, parseChapterSummaryCandidates, truncateChapterContent,
  parseForeshadowCandidates, parseTimelineEventCandidates
} from '../server/src/services/settle/extractLlm'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))
import { callLlmJson } from '../server/src/services/jsonSafe'

const CHAPTER_CONTENT = '黄昏时，林默站在铺子门口。那只楠木盒很旧。林默决定明天去城南。老陈对林默说这东西不在明面上。雨夜里，有人敲了敲门。'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

function seedBook(db: DatabaseSync, content: string = CHAPTER_CONTENT): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('测试书','物忆')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, title, summary, goal_json, content, status, stage) VALUES (?, '第一章', '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, content).lastInsertRowid)
  db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '楠木盒', 'item', '旧盒')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '老陈', 'roster', '')").run(novelId)
  return { novelId, chapterId }
}

const LABELS = ['settle-chapter-summary', 'settle-foreshadow', 'settle-timeline-event', 'settle-world-fact', 'settle-character-update', 'settle-character-relation', 'settle-memory-entry']
const KINDS = ['chapter_summary', 'foreshadow', 'timeline_event', 'world_fact', 'character_update', 'character_relation', 'memory_entry']
const TEMPLATE_NAMES = ['章摘要', '伏笔', '时间线事件', '世界事实', '角色更新', '角色关系', '长期记忆']
const ENTITY_RESULTS = [
  [{ kind: 'world_fact', payload: { entryName: '楠木盒', fact: '木盒陈旧' }, evidenceQuote: '那只楠木盒很旧。' }],
  [{ kind: 'character_update', payload: { characterName: '林默', field: 'goal', note: '去城南' }, evidenceQuote: '林默决定明天去城南。' }],
  [{ kind: 'character_relation', payload: { fromName: '老陈', toName: '林默', relation: '告知' }, evidenceQuote: '老陈对林默说这东西不在明面上。' }],
  [{ kind: 'memory_entry', payload: { owner: 'book', kind: 'plot', text: '林默决定次日去城南' }, evidenceQuote: '林默决定明天去城南。' }]
]
const FORESHADOW = {
  kind: 'foreshadow', payload: { content: '旧木盒引人怀疑', hint: '追查木盒来历' }, evidenceQuote: '那只楠木盒很旧。'
}
const TIMELINE = {
  kind: 'timeline_event', payload: { title: '林默守店', content: '林默站在铺子门口', timeRef: '黄昏' }, evidenceQuote: '黄昏时，林默站在铺子门口。'
}

/** 每路都用真实 parser；null 模拟重试耗尽，[] 原样传给运行器。 */
function mockJson(summary: unknown, foreshadow: unknown = [FORESHADOW], timeline: unknown = [TIMELINE], entities: unknown[] = ENTITY_RESULTS): void {
  const responses = new Map(LABELS.map((label, i) => [label, [summary, foreshadow, timeline, ...entities][i]]))
  vi.mocked(callLlmJson).mockImplementation((async (_db: unknown, _task: unknown, _opts: unknown, parse: (o: unknown) => unknown, label: string) => {
    if (!responses.has(label)) throw new Error('未知沉淀标签 ' + label)
    const value = responses.get(label)
    if (value instanceof Error) throw value
    const parsed = parse(value)
    if (parsed === null) throw new Error('LLM JSON 输出解析失败（parse 拒收）')
    return parsed
  }) as never)
}

function capturedPrompt(): string {
  const call = vi.mocked(callLlmJson).mock.calls[0] as unknown as [unknown, unknown, { messages: Array<{ content: string }> }]
  return String(call[2]?.messages?.[0]?.content ?? '')
}

async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createSettleRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}`) } finally { server.close() }
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const VALID_LLM = [{
  kind: 'chapter_summary',
  op: 'update',
  payload: { summary: '林默盯着旧楠木盒，决定明日去城南查证。' },
  evidenceQuote: '林默决定明天去城南。',
  confidence: 0.88
}]

beforeEach(() => {
  vi.mocked(callLlmJson).mockReset()
})

describe('D180 settle_chapter_summary LLM 抽取与运行器', () => {
  it('1. llm 缺省：不调 callLlmJson，候选与确定性结果一致，无 llm 计数/degraded', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const expected = extractCandidatesDeterministic(db, novelId, chapterId)
    const run = createSettleRun(db, novelId, { chapterId }, false)
    expect(run.scope.llm).toBeUndefined()
    await processSettleRunLlm(db, run.id)
    expect(callLlmJson).not.toHaveBeenCalled()
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.degraded).toBeUndefined()
    expect(after.progress.llm).toBeUndefined()
    const cands = listCandidates(db, novelId, { runId: run.id })
    expect(cands.map((c) => `${c.kind}\u001f${c.evidenceQuote}`).sort()).toEqual(expected.map((c) => `${c.kind}\u001f${c.evidenceQuote}`).sort())
    db.close()
  })

  it('2. llm:true 成功：七类模型候选入队、degraded 为空、其他确定性 kind 保留', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    mockJson(VALID_LLM)
    const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    expect(run.scope.llm).toBe(true)
    await processSettleRunLlm(db, run.id)
    expect(callLlmJson).toHaveBeenCalledTimes(KINDS.length)
    expect(vi.mocked(callLlmJson).mock.calls.map((call) => call[4])).toEqual(LABELS)
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.degraded).toEqual([])
    expect(after.progress.llm).toEqual({ used: KINDS.length, degraded: 0 })
    expect(after.progress.completed).toContain(chapterId)
    const cands = listCandidates(db, novelId, { runId: run.id })
    const summaries = cands.filter((c) => c.kind === 'chapter_summary')
    expect(summaries).toHaveLength(1)
    expect(summaries[0].payload.summary).toBe(VALID_LLM[0].payload.summary)
    expect(summaries[0].evidenceQuote).toBe(VALID_LLM[0].evidenceQuote)
    expect(summaries[0].confidence).toBeCloseTo(0.88)
    const kinds = new Set(cands.map((c) => c.kind))
    for (const k of ['world_fact', 'character_update', 'timeline_event', 'foreshadow']) expect(kinds.has(k), k).toBe(true)
    for (const item of [FORESHADOW, TIMELINE, ...ENTITY_RESULTS.flat()]) {
      const rows = cands.filter((c) => c.kind === item.kind)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ ...item, status: 'pending' })
    }
    const detSummary = extractCandidatesDeterministic(db, novelId, chapterId).find((c) => c.kind === 'chapter_summary')!
    expect(summaries[0].payload.summary).not.toBe(detSummary.payload.summary)
    db.close()
  })

  it('3. callLlmJson 抛错：回退确定性摘要、记 degraded、run=done、不 reject', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const timeout = new Error('timeout')
    mockJson(timeout, timeout, timeout, ENTITY_RESULTS.map(() => timeout))
    const det = extractCandidatesDeterministic(db, novelId, chapterId)
    const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    await expect(processSettleRunLlm(db, run.id)).resolves.toBeUndefined()
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.degraded).toEqual(KINDS.map((kind) => ({ chapterId, kind, reason: 'timeout' })))
    expect(after.progress.llm).toEqual({ used: 0, degraded: KINDS.length })
    const cands = listCandidates(db, novelId, { runId: run.id })
    expect(cands.map((c) => `${c.kind}\u001f${c.evidenceQuote}`).sort()).toEqual(det.map((c) => `${c.kind}\u001f${c.evidenceQuote}`).sort())
    db.close()
  })

  it('4. LLM 引文不命中：该条进 invalid → 回退确定性摘要并记 quote_rejected', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    mockJson([{ kind: 'chapter_summary', op: 'update', payload: { summary: '虚构摘要' }, evidenceQuote: '这句话不在正文里出现', confidence: 0.9 }])
    const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    await processSettleRunLlm(db, run.id)
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.degraded).toEqual([{ chapterId, kind: 'chapter_summary', reason: 'quote_rejected' }])
    expect(after.progress.llm).toEqual({ used: KINDS.length - 1, degraded: 1 })
    const invalid = after.progress.invalid as Array<{ chapterId: number; kind: string }>
    expect(invalid.some((x) => x.chapterId === chapterId && x.kind === 'chapter_summary')).toBe(true)
    const cands = listCandidates(db, novelId, { runId: run.id })
    const summaries = cands.filter((c) => c.kind === 'chapter_summary')
    expect(summaries).toHaveLength(1)
    expect(summaries[0].payload.summary).toBe('黄昏时，林默站在铺子门口。那只楠木盒很旧。')
    db.close()
  })

  it('5. 结构非法/kind 不符：全被丢弃 → parse 返回 null → 回退确定性 + degraded', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    mockJson([
      { kind: 'world_fact', payload: { summary: '不是章摘要' }, evidenceQuote: '林默决定明天去城南。', confidence: 0.7 },
      { kind: 'chapter_summary', payload: { summary: '   ' }, evidenceQuote: '林默决定明天去城南。', confidence: 0.7 }
    ])
    const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    await processSettleRunLlm(db, run.id)
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.degraded).toHaveLength(1)
    expect(String((after.progress.degraded as Array<{ reason: string }>)[0].reason)).toMatch(/解析失败|parse/)
    expect(after.progress.degraded).toMatchObject([{ chapterId, kind: 'chapter_summary' }])
    expect(after.progress.llm).toEqual({ used: KINDS.length - 1, degraded: 1 })
    const summaries = listCandidates(db, novelId, { runId: run.id }).filter((c) => c.kind === 'chapter_summary')
    expect(summaries).toHaveLength(1)
    expect(summaries[0].payload.summary).toBe('黄昏时，林默站在铺子门口。那只楠木盒很旧。')
    db.close()
  })

  it('6. 正文截断：20000 字 → prompt 含「（中略）」、不含中段哨兵、总长 ≤14000', async () => {
    const db = makeDb()
    const content = '甲'.repeat(9000) + '乙'.repeat(990) + '哨兵串' + '丙'.repeat(10007)
    expect(content.length).toBe(20000)
    const { novelId, chapterId } = seedBook(db, content)
    mockJson([{ kind: 'chapter_summary', op: 'update', payload: { summary: '长章摘要' }, evidenceQuote: '甲甲甲甲甲甲', confidence: 0.8 }])
    const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    await processSettleRunLlm(db, run.id)
    const prompt = capturedPrompt()
    expect(prompt).toContain('（中略）')
    expect(prompt).not.toContain('哨兵串')
    expect(prompt).not.toContain('乙乙乙乙乙乙')
    expect(prompt).toContain('甲甲甲甲甲甲')
    expect(prompt).toContain('丙丙丙丙丙丙')
    expect(prompt.length).toBeLessThanOrEqual(14000)
    expect(truncateChapterContent('字'.repeat(12000))).toHaveLength(12000)
    const calls = vi.mocked(callLlmJson).mock.calls
    expect(calls.map((call) => call[2].maxTokens)).toEqual([600, 800, 800, 800, 800, 800, 800])
    for (const [, task, opts, , label] of calls.slice(1)) {
      expect(task).toBe('extraction')
      expect(opts.novelId).toBe(novelId)
      expect(opts.messages).toHaveLength(1)
      expect(opts.messages[0].role).toBe('user')
      const rendered = opts.messages[0].content
      for (const part of ['（中略）', '第1章 第一章', '楠木盒', '林默', '老陈', TEMPLATE_NAMES[LABELS.indexOf(String(label))]]) {
        expect(rendered).toContain(part)
      }
      expect(rendered).not.toContain('哨兵串')
    }
    db.close()
  })

  it('7. 续跑与幂等：已 completed 的章不调 LLM；同章再跑摘要候选不重复', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    mockJson(VALID_LLM)
    const first = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    await processSettleRunLlm(db, first.id)
    expect(callLlmJson).toHaveBeenCalledTimes(KINDS.length)

    vi.mocked(callLlmJson).mockClear()
    const resumed = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    db.prepare("UPDATE settle_run SET status = 'queued', progress_json = ? WHERE id = ?").run(
      JSON.stringify({ completed: [chapterId], failed: [], invalid: [], degraded: [], llm: { used: 1, degraded: 0 } }), resumed.id
    )
    await processSettleRunLlm(db, resumed.id)
    expect(callLlmJson).not.toHaveBeenCalled()
    expect(getSettleRun(db, novelId, resumed.id).progress.llm).toEqual({ used: 1, degraded: 0 })

    const second = createSettleRun(db, novelId, { chapterId, llm: true }, false)
    await processSettleRunLlm(db, second.id)
    const after = getSettleRun(db, novelId, second.id)
    expect(Number(after.progress.duplicates ?? 0)).toBeGreaterThan(0)
    expect(after.progress.llm).toEqual({ used: KINDS.length, degraded: 0 })
    expect(listCandidates(db, novelId, { runId: second.id })).toEqual([])
    const summaries = listCandidates(db, novelId, {}).filter((c) => c.kind === 'chapter_summary')
    expect(summaries).toHaveLength(1)
    db.close()
  })

  it('8. 路由级：POST /settle/run 透传 llm:true 与缺省；章节 settle 也接受可选 llm', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    vi.mocked(callLlmJson).mockRejectedValue(new Error('no-model'))
    await withServer(db, async (base) => {
      const r1 = await fetch(`${base}/api/novels/${novelId}/settle/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId, llm: true })
      })
      expect(r1.status).toBe(202)
      const j1 = await r1.json() as { run: { id: number; scope: Record<string, unknown>; progress: Record<string, unknown> } }
      expect(j1.run.scope.llm).toBe(true)
      const r2 = await fetch(`${base}/api/novels/${novelId}/settle/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId })
      })
      expect(r2.status).toBe(202)
      const j2 = await r2.json() as { run: { scope: Record<string, unknown> } }
      expect(j2.run.scope.llm).toBeUndefined()
      const r3 = await fetch(`${base}/api/novels/${novelId}/chapters/${chapterId}/settle`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ llm: true })
      })
      expect(r3.status).toBe(202)
      const j3 = await r3.json() as { run: { id: number; scope: Record<string, unknown> } }
      expect(j3.run.scope.llm).toBe(true)
      const ids = [j1.run.id, j2.run.id, j3.run.id]
      const marks = ids.map(() => '?').join(',')
      for (let i = 0; i < 100; i++) {
        const rows = db.prepare(`SELECT status FROM settle_run WHERE id IN (${marks})`).all(...ids) as Array<{ status: string }>
        if (rows.length === ids.length && rows.every((r) => r.status === 'done')) break
        await wait(20)
      }
      const finalRows = db.prepare(`SELECT status FROM settle_run WHERE id IN (${marks})`).all(...ids) as Array<{ status: string }>
      expect(finalRows.every((r) => r.status === 'done')).toBe(true)
    })
    db.close()
  })

  it('9. 多章批处理：按章按类计数，第二章七路引文全拒收，全部 completed', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const secondId = Number(db.prepare(
      "INSERT INTO chapter (novel_id, title, summary, goal_json, content, status, stage) VALUES (?, '第二章', '', '{}', ?, 'written', 'drafted')"
    ).run(novelId, '第二天，林默去了城南。老陈在茶楼等他。').lastInsertRowid)
    mockJson(VALID_LLM)
    const run = createSettleRun(db, novelId, { llm: true }, false)
    await processSettleRunLlm(db, run.id)
    expect(callLlmJson).toHaveBeenCalledTimes(KINDS.length * 2)
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.completed).toEqual([chapterId, secondId])
    expect(after.progress.llm).toEqual({ used: KINDS.length, degraded: KINDS.length })
    expect(after.progress.degraded).toEqual(KINDS.map((kind) => ({
      chapterId: secondId, kind, reason: 'quote_rejected'
    })))
    const secondSummaries = listCandidates(db, novelId, { chapterId: secondId }).filter((c) => c.kind === 'chapter_summary')
    expect(secondSummaries).toHaveLength(1)
    expect(secondSummaries[0].payload.summary).toBe('第二天，林默去了城南。老陈在茶楼等他。')
    db.close()
  })

  it('10. parse 宽松强转：摘要/引文截断、confidence 夹取与缺省、op 缺省、空/非数组返回 null', () => {
    const long = '要'.repeat(200)
    const quote = '句'.repeat(400)
    const out = parseChapterSummaryCandidates([
      { kind: 'chapter_summary', payload: { summary: `  ${long}  ` }, evidenceQuote: quote, confidence: 5 },
      { kind: 'chapter_summary', op: 'add', payload: { summary: '短摘要' }, evidenceQuote: '林默决定明天去城南。', confidence: -2 },
      { kind: 'chapter_summary', payload: { summary: '缺省置信' }, evidenceQuote: '那只楠木盒很旧。' },
      { kind: 'chapter_summary', payload: { summary: '' }, evidenceQuote: '空摘要' },
      { kind: 'foreshadow', payload: { content: '异类' }, evidenceQuote: '雨夜里，有人敲了敲门。' },
      { kind: 'chapter_summary', payload: { summary: '缺引文' }, evidenceQuote: '   ' }
    ])
    expect(out).not.toBeNull()
    expect(out!.length).toBe(3)
    expect(String(out![0].payload.summary).length).toBe(120)
    expect(out![0].evidenceQuote.length).toBe(300)
    expect(out![0].confidence).toBe(1)
    expect(out![0].op).toBe('update')
    expect(out![1].op).toBe('add')
    expect(out![1].confidence).toBe(0)
    expect(out![2].confidence).toBe(0.5)
    expect(parseChapterSummaryCandidates([])).toBeNull()
    expect(parseChapterSummaryCandidates({ kind: 'chapter_summary' })).toBeNull()
    expect(parseChapterSummaryCandidates([{ kind: 'world_fact', payload: { summary: 'x' }, evidenceQuote: 'y' }])).toBeNull()
  })

  it('11. 模板渲染与名册上下文：含章节标签、正文与名册，名册最多 40 条且 ≤1200 字', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    for (let i = 0; i < 60; i++) {
      db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, ?, 'item', '')").run(novelId, `名册条目${i}`)
    }
    const ctx = buildSettleContext(db, novelId)
    expect(ctx.length).toBeLessThanOrEqual(1200)
    expect(ctx.split('、').length).toBeLessThanOrEqual(40)
    expect(ctx).toContain('楠木盒')
    mockJson(VALID_LLM)
    const out = await extractChapterSummaryWithLlm(db, novelId, chapterId, CHAPTER_CONTENT)
    expect(out.degraded).toBe(false)
    expect(out.candidates).toHaveLength(1)
    const prompt = capturedPrompt()
    expect(prompt).toContain('第1章 第一章')
    expect(prompt).toContain('林默站在铺子门口')
    expect(prompt).toContain('林默')
    expect(prompt).toContain('楠木盒')
    expect(validateEvidenceQuote(CHAPTER_CONTENT, out.candidates[0].evidenceQuote).ok).toBe(true)
    db.close()
  })

  it('12. 兼容：同步 processSettleRun 仍可直接调用且行为不变', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const run = createSettleRun(db, novelId, { chapterId }, false)
    expect(() => processSettleRun(db, run.id)).not.toThrow()
    const after = getSettleRun(db, novelId, run.id)
    expect(after.status).toBe('done')
    expect(after.progress.degraded).toBeUndefined()
    expect(listCandidates(db, novelId, { runId: run.id }).some((c) => c.kind === 'chapter_summary')).toBe(true)
    db.close()
  })
})

describe('D181 伏笔、时间线和摘要独立抽取', () => {
  async function runWith(foreshadow: unknown, timeline: unknown, summary: unknown = VALID_LLM) {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const det = extractCandidatesDeterministic(db, novelId, chapterId)
      mockJson(summary, foreshadow, timeline)
      const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
      await processSettleRunLlm(db, run.id)
      const after = getSettleRun(db, novelId, run.id)
      expect(after.status).toBe('done')
      expect(after.done).toBe(1)
      expect(after.progress.failed).toEqual([])
      const rows = listCandidates(db, novelId, { runId: run.id })
      return { chapterId, det, progress: after.progress, rows }
    } finally {
      db.close()
    }
  }

  it('显式关闭时不调模型，不写 llm、degraded，仍有确定性伏笔', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db)
    const run = createSettleRun(db, novelId, { chapterId, llm: false }, false)
    await processSettleRunLlm(db, run.id)
    expect(callLlmJson).not.toHaveBeenCalled()
    expect(run.scope.llm).toBeUndefined()
    const after = getSettleRun(db, novelId, run.id)
    expect(after.progress.llm).toBeUndefined()
    expect(after.progress.degraded).toBeUndefined()
    expect(listCandidates(db, novelId, { kind: 'foreshadow' })).toHaveLength(1)
    db.close()
  })

  it('模型只提交待裁决候选，手动采纳后字段可回读，hint 不写入伏笔内容', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      mockJson(VALID_LLM)
      const run = createSettleRun(db, novelId, { chapterId, llm: true }, false)
      await processSettleRunLlm(db, run.id)
      expect(db.prepare('SELECT id FROM foreshadow').all()).toEqual([])
      expect(db.prepare('SELECT id FROM timeline_event').all()).toEqual([])
      for (const kind of ['foreshadow', 'timeline_event']) {
        const [item] = listCandidates(db, novelId, { runId: run.id, kind })
        expect(item.status).toBe('pending')
        const { applied } = adoptCandidate(db, novelId, item.id)
        expect(applied.targetType).toBe(kind)
        expect(applied.candidate.status).toBe('adopted')
        expect(() => adoptCandidate(db, novelId, item.id)).toThrow('已处置')
      }
      expect(db.prepare('SELECT content, tier FROM foreshadow').all()).toEqual([{ content: FORESHADOW.payload.content, tier: '支线' }])
      expect(db.prepare('SELECT title, content, time_ref AS timeRef FROM timeline_event').all()).toEqual([TIMELINE.payload])
    } finally {
      db.close()
    }
  })

  it('续跑兼容旧的无 kind 记录，不重算已完成章，新增降级含 kind', async () => {
    const db = makeDb()
    try {
      const { novelId, chapterId } = seedBook(db)
      const secondId = Number(db.prepare(
        "INSERT INTO chapter (novel_id, title, content, status) VALUES (?, '第二章', ?, 'written')"
      ).run(novelId, CHAPTER_CONTENT).lastInsertRowid)
      const run = createSettleRun(db, novelId, { llm: true }, false)
      const legacy = { chapterId, reason: '旧记录' }
      db.prepare("UPDATE settle_run SET status='running', progress_json=?, done=1 WHERE id=?").run(
        JSON.stringify({ completed: [chapterId], degraded: [legacy], llm: { used: 0, degraded: 1 } }), run.id
      )
      mockJson(VALID_LLM, [], new Error('超时'))
      await processSettleRunLlm(db, run.id)
      const after = getSettleRun(db, novelId, run.id)
      expect(callLlmJson).toHaveBeenCalledTimes(KINDS.length)
      expect(after.done).toBe(2)
      expect(after.progress.completed).toEqual([chapterId, secondId])
      expect(after.progress.llm).toEqual({ used: KINDS.length - 1, degraded: 2 })
      expect(after.progress.degraded).toEqual([legacy, { chapterId: secondId, kind: 'timeline_event', reason: '超时' }])
    } finally {
      db.close()
    }
  })

  it('合法空数组不补章末伏笔，不补规则时间线，摘要空仍回退', async () => {
    const { rows, progress, chapterId, det } = await runWith([], [], [])
    for (const kind of ['foreshadow', 'timeline_event']) {
      expect(det.some((c) => c.kind === kind)).toBe(true)
      expect(rows.some((c) => c.kind === kind)).toBe(false)
    }
    expect(rows.find((c) => c.kind === 'chapter_summary')?.payload).toEqual(det.find((c) => c.kind === 'chapter_summary')!.payload)
    expect(progress.llm).toEqual({ used: KINDS.length - 1, degraded: 1 })
    expect(progress.degraded).toEqual([{ chapterId, kind: 'chapter_summary', reason: expect.stringContaining('parse') }])
  })

  it('只有伏笔为空，七路均计为成功，时间线及摘要正常入队', async () => {
    const { rows, progress } = await runWith([], [TIMELINE])
    expect(rows.filter((c) => c.kind === 'foreshadow')).toEqual([])
    expect(rows.find((c) => c.kind === 'timeline_event')).toMatchObject(TIMELINE)
    expect(rows.find((c) => c.kind === 'chapter_summary')).toMatchObject(VALID_LLM[0])
    expect(progress.llm).toEqual({ used: KINDS.length, degraded: 0 })
    expect(progress.degraded).toEqual([])
  })

  it.each([
    { name: '抛错', value: new Error('timeout'), reason: 'timeout' },
    { name: '类型错误', value: [TIMELINE], reason: expect.stringContaining('parse') },
    { name: '引文全不命中', value: [{ ...FORESHADOW, evidenceQuote: '原文没有这句' }], reason: 'quote_rejected' }
  ])('伏笔$name只回退本类，保留另两类模型候选', async ({ value, reason }) => {
    const { rows, det, chapterId, progress } = await runWith(value, [TIMELINE])
    expect(progress.llm).toEqual({ used: KINDS.length - 1, degraded: 1 })
    expect(progress.degraded).toEqual([{ chapterId, kind: 'foreshadow', reason }])
    expect(rows.filter((c) => c.kind === 'foreshadow')).toMatchObject(det.filter((c) => c.kind === 'foreshadow'))
    expect(rows.find((c) => c.kind === 'timeline_event')).toMatchObject(TIMELINE)
    expect(rows.find((c) => c.kind === 'chapter_summary')).toMatchObject(VALID_LLM[0])
  })

  it('时间线引文全错只回退时间线，伏笔部分命中仍保留，不补规则兜底', async () => {
    const bad = '北风卷过石桥。'
    const { rows, det, chapterId, progress } = await runWith(
      [{ ...FORESHADOW, evidenceQuote: bad }, FORESHADOW], [{ ...TIMELINE, evidenceQuote: bad }]
    )
    expect(progress.llm).toEqual({ used: KINDS.length - 1, degraded: 1 })
    expect(progress.degraded).toEqual([{ chapterId, kind: 'timeline_event', reason: 'quote_rejected' }])
    expect(progress.invalid).toMatchObject([{ kind: 'foreshadow' }, { kind: 'timeline_event' }])
    expect(rows.filter((c) => c.kind === 'foreshadow')).toMatchObject([FORESHADOW])
    expect(rows.filter((c) => c.kind === 'timeline_event')).toMatchObject(det.filter((c) => c.kind === 'timeline_event'))
  })

  it('每路五条合法候选只收前三条，顺序及正文偏移正确', async () => {
    const quotes = CHAPTER_CONTENT.match(/[^。]+。/g)!
    expect(quotes).toHaveLength(5)
    const batch = (item: typeof FORESHADOW | typeof TIMELINE) => quotes.map((evidenceQuote) => ({ ...item, evidenceQuote }))
    const { rows, progress } = await runWith(batch(FORESHADOW), batch(TIMELINE))
    expect(progress.llm).toEqual({ used: KINDS.length, degraded: 0 })
    for (const kind of ['foreshadow', 'timeline_event']) {
      const accepted = rows.filter((c) => c.kind === kind)
      expect(accepted.map((c) => c.evidenceQuote)).toEqual(quotes.slice(0, 3))
      expect(accepted.map((c) => c.evidenceOffset)).toEqual(quotes.slice(0, 3).map((q) => CHAPTER_CONTENT.indexOf(q)))
    }
  })

  it('解析按字段裁剪，过滤非法项，区分空数组和全拒收', () => {
    const long = '字'.repeat(400)
    const payload = { content: ' ' + long, hint: long, title: long, timeRef: long }
    for (const [parse, item] of [[parseForeshadowCandidates, FORESHADOW], [parseTimelineEventCandidates, TIMELINE]] as const) {
      expect(parse([])).toEqual([])
      expect(parse(item)).toBeNull()
      expect(parse([null, {}, { ...item, payload: { content: ' ' } }, { ...item, evidenceQuote: ' ' }])).toBeNull()
      const out = parse([
        null, { ...item, payload, evidenceQuote: long, confidence: 2, op: 'update' },
        { ...item, payload: { content: '  标题兜底  ', hint: '  ' }, confidence: -1 },
        { ...item, confidence: NaN }
      ])!
      expect(out.map((c) => c.confidence)).toEqual([1, 0, 0.5])
      expect(out.map((c) => c.op)).toEqual(['update', 'add', 'add'])
      expect(out[0].evidenceQuote).toHaveLength(300)
      expect(out[0].payload.content).toHaveLength(300)
      if (item.kind === 'foreshadow') {
        expect(out[0].payload.hint).toHaveLength(120)
        expect(out[1].payload).toEqual({ content: '标题兜底' })
      } else {
        expect(out[0].payload.title).toHaveLength(24)
        expect(out[0].payload.timeRef).toHaveLength(40)
        expect(out[1].payload).toEqual({ title: '标题兜底', content: '标题兜底', timeRef: '' })
      }
    }
  })
})
