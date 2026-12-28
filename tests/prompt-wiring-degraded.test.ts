// 战役九（D178）：9 条未接线提示词资产统一降级守卫（LLM 失败 → 确定性结果 + degraded:true、HTTP 200 不 500）
import { describe, expect, it, vi, beforeEach } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createPolishRouter } from '../server/src/routes/polish'
import { createReviewRouter } from '../server/src/routes/review'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { createCampaign4Router } from '../server/src/routes/campaign4'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { isFixWarranted } from '../server/src/services/reviewPolicy'
import { buildReaderFindings, nonReaderFindings } from '../server/src/services/review/readerPerspective'

vi.mock('../server/src/services/jsonSafe', () => ({ callLlmJson: vi.fn() }))
import { callLlmJson } from '../server/src/services/jsonSafe'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}

function seed(db: DatabaseSync): { novelId: number; chapterId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('降级守卫书', '灵感')").run().lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, 0)').run(novelId, '第一卷').lastInsertRowid)
  const texts = ['雨夜里，他推开木门，门外有人。', '他握紧短刀，听见脚步声逼近。', '灯火熄灭，屋里只剩呼吸声。']
  const chapterIds: number[] = []
  for (let i = 0; i < texts.length; i++) {
    const id = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
      .run(novelId, volumeId, `第${i + 1}章`, texts[i]).lastInsertRowid)
    chapterIds.push(id)
  }
  const chapterId = chapterIds[0]
  db.prepare("UPDATE chapter SET summary = ?, goal_json = ? WHERE id = ?").run(
    '【第1章必现】：推开木门', JSON.stringify({ keyEvents: ['推开木门'], mustAvoid: ['手机'] }), chapterId
  )
  return { novelId, chapterId, chapterIds }
}

async function withApp<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createPolishRouter(db))
  app.use('/api/novels', createReviewRouter(db))
  app.use('/api/novels', createConsistencyRouter(db))
  app.use('/api', createCampaign4Router(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}/api`)
  } finally {
    server.close()
  }
}

async function post(url: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: r.status, json: await r.json() as Record<string, unknown> }
}

beforeEach(() => {
  vi.mocked(callLlmJson).mockReset()
  vi.mocked(callLlmJson).mockRejectedValue(new Error('LLM 不可用'))
})

describe('战役九 T5：9 条提示词接线 LLM 失败降级（degraded:true + 200）', () => {
  it('① polish_expression/rhythm/platform：engine=llm 抛错 → 回退确定性结果 + degraded:true', async () => {
    const db = makeDb(); const { novelId, chapterId } = seed(db)
    await withApp(db, async (base) => {
      const r = await post(`${base}/novels/${novelId}/chapters/${chapterId}/polish/preview`, { batches: ['expression', 'rhythm', 'platform'], engine: 'llm' })
      expect(r.status).toBe(200)
      expect(r.json.engine).toBe('llm')
      expect(r.json.degraded).toBe(true)
      expect(typeof r.json.after).toBe('string')
      const rule = await post(`${base}/novels/${novelId}/chapters/${chapterId}/polish/preview`, { batches: ['expression', 'rhythm', 'platform'] })
      expect(rule.status).toBe(200)
      expect(rule.json.degraded).toBeUndefined()
      expect(r.json.after).toBe(rule.json.after)
    })
    db.close()
  })

  it('② review_fix：revision/preview autoDraft=true 抛错 → 回退确定性 skipped 合同 + degraded:true', async () => {
    const db = makeDb(); const { novelId, chapterId } = seed(db)
    await withApp(db, async (base) => {
      const r = await post(`${base}/novels/${novelId}/chapters/${chapterId}/revision/preview`, { autoDraft: true })
      expect(r.status).toBe(200)
      expect(r.json.degraded).toBe(true)
      expect(Array.isArray(r.json.errors)).toBe(true)
      expect(typeof r.json.after).toBe('string')
    })
    db.close()
  })

  it('③ review_goal_freeze：goal-check useLlm=true 抛错 → 确定性 findings + degraded:true', async () => {
    const db = makeDb(); const { novelId, chapterId } = seed(db)
    await withApp(db, async (base) => {
      const r = await post(`${base}/novels/${novelId}/review/goal-check`, { chapterId, useLlm: true, persist: false })
      expect(r.status).toBe(200)
      expect(r.json.degraded).toBe(true)
      expect(Array.isArray(r.json.findings)).toBe(true)
      const base2 = await post(`${base}/novels/${novelId}/review/goal-check`, { chapterId, persist: false })
      expect(base2.status).toBe(200)
      expect(base2.json.degraded).toBeUndefined()
    })
    db.close()
  })

  it('④ opening_plan：POST llm=true 抛错 → 回退规则规划 + degraded:true；未知模板仍 400', async () => {
    const db = makeDb(); const { novelId } = seed(db)
    await withApp(db, async (base) => {
      const r = await post(`${base}/novels/${novelId}/opening-plan`, { template: 'crisis_cold', llm: true })
      expect(r.status).toBe(200)
      expect(r.json.degraded).toBe(true)
      expect(r.json.planSource).toBe('rule')
      expect(r.json.plan).toBeTruthy()
      const bad = await post(`${base}/novels/${novelId}/opening-plan`, { template: 'no_such_template', llm: true })
      expect(bad.status).toBe(400)
    })
    db.close()
  })

  it('⑤ golden_three_review：?review=1 抛错 → review:null + reviewDegraded:true 且 report.summary 原样', async () => {
    const db = makeDb(); const { novelId } = seed(db)
    await withApp(db, async (base) => {
      const r = await fetch(`${base}/novels/${novelId}/golden-three?review=1`)
      const body = await r.json() as { review: unknown; reviewDegraded: boolean; summary: { pass: boolean; chapterCount: number } }
      expect(r.status).toBe(200)
      expect(body.review).toBeNull()
      expect(body.reviewDegraded).toBe(true)
      expect(typeof body.summary.pass).toBe('boolean')
      expect(body.summary.chapterCount).toBe(3)
    })
    db.close()
  })

  it('⑥ payoff_loop_review：?review=1 抛错 → review:null + reviewDegraded:true', async () => {
    const db = makeDb(); const { novelId } = seed(db)
    await withApp(db, async (base) => {
      const r = await fetch(`${base}/novels/${novelId}/payoff-loop?review=1`)
      const body = await r.json() as { review: unknown; reviewDegraded: boolean; summary: unknown }
      expect(r.status).toBe(200)
      expect(body.review).toBeNull()
      expect(body.reviewDegraded).toBe(true)
      expect(body.summary).toBeTruthy()
    })
    db.close()
  })

  it('⑦ analyze_batch：reference/analyze llm=true 抛错 → 每批回退确定性分析，不 500', async () => {
    const db = makeDb()
    const text = ['第1章 雨夜', '他推开门。门外有人喊他的名字。', '第2章 风起', '他握紧刀，听见脚步声。', '第3章 灯灭', '灯火熄灭，屋里只剩呼吸声。'].join('\n')
    await withApp(db, async (base) => {
      const r = await post(`${base}/reference/analyze`, { filename: '参考书.txt', text, llm: true })
      expect(r.status).toBe(200)
      expect(r.json.ok).toBe(true)
      expect(Number(r.json.coverage)).toBeGreaterThan(0)
      expect(Array.isArray(r.json.batches)).toBe(true)
    })
    db.close()
  })

  it('⑧ review/reader：LLM 抛错 → 200 + degraded:true + 0 finding + 不写库', async () => {
    const db = makeDb(); const { novelId, chapterId } = seed(db)
    await withApp(db, async (base) => {
      const r = await post(`${base}/novels/${novelId}/review/reader`, { chapterId })
      expect(r.status).toBe(200)
      expect(r.json.degraded).toBe(true)
      expect((r.json.findings as unknown[]).length).toBe(0)
      expect(Array.isArray(r.json.consensus)).toBe(true)
      const rows = db.prepare("SELECT COUNT(*) AS c FROM review_finding WHERE module = 'reader'").get() as { c: number }
      expect(rows.c).toBe(0)
      const rounds = db.prepare("SELECT COUNT(*) AS c FROM review_round WHERE novel_id = ?").get(novelId) as { c: number }
      expect(rounds.c).toBe(0)
    })
    db.close()
  })

  it('⑨ 语义审读成功：counts_json 写 layers 且 GET rounds 回读 layers.semantic.scope=semantic_review', async () => {
    const db = makeDb(); const { novelId, chapterId } = seed(db)
    vi.mocked(callLlmJson).mockResolvedValue({
      verdict: 'APPROVE',
      veto: [{ key: 'hard_plot_hole', hit: false }],
      rubricScores: { selling_point: 88, conflict_drive: 82, emotion_ledger: 80, hook_expectation: 85, character_motivation: 84, setting_consistency: 90, style_readability: 86 },
      findings: []
    } as never)
    await withApp(db, async (base) => {
      const r = await post(`${base}/novels/${novelId}/review/semantic`, { chapterId })
      expect(r.status).toBe(200)
      const round = r.json.round as { layers: { heuristic: { scope: string }; gate: { scope: string }; semantic: { scope: string; verdict: string } } }
      expect(round.layers.semantic.scope).toBe('semantic_review')
      expect(round.layers.heuristic.scope).toBe('heuristic_observation')
      expect(round.layers.gate.scope).toBe('deterministic_gate')
      const list = await (await fetch(`${base}/novels/${novelId}/review/rounds?chapterId=${chapterId}`)).json() as { rounds: Array<{ layers?: { semantic: { scope: string } } }> }
      expect(list.rounds[0].layers?.semantic.scope).toBe('semantic_review')
    })
    db.close()
  })

  it('⑩ 读者 findings 不触发自动修：severity 只映射 block/warn/info 且被显式过滤', () => {
    const findings = buildReaderFindings(1, [
      { chapterNo: 1, quote: '门外有人。', why: '读者觉得突然' },
      { chapterNo: 1, quote: '他推开门。', why: '太慢' }
    ])
    expect(findings.every((f) => f.module === 'reader' && f.source === 'reader_perspective')).toBe(true)
    expect(findings.some((f) => f.severity === 'high' as never)).toBe(false)
    expect(isFixWarranted(70, findings.map((f) => ({ severity: f.severity })))).toBe(false)
    expect(isFixWarranted(80, findings.map((f) => ({ severity: f.severity })))).toBe(false)
    expect(nonReaderFindings([...findings, { module: 'plot', source: 'semantic' }])).toEqual([{ module: 'plot', source: 'semantic' }])
  })
})
