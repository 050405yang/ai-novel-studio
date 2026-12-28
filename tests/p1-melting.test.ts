// P1 熔炼：会计对账、卷摘要候选、拆书深度、混合检索、影响分析、参考证据化、八维审读模块
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import express from 'express'
import type { Server } from 'node:http'
import { applyMigrations } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { reconcileLedgerVolume } from '../server/src/services/consistency/ledgerReconcile'
import { buildVolumeSummaryCandidate } from '../server/src/services/story/volumeSummary'
import { deconstructText } from '../server/src/services/craft/deconstruct'
import { fuseHybridRanks, HybridRetriever } from '../server/src/services/retrieval'
import { analyzeImpact } from '../server/src/services/story/impactAnalysis'
import { analyzeReferenceText } from '../server/src/services/craft/referenceStudy'
import { REVIEW_MODULES, runReview, reviewModuleSkills } from '../server/src/services/consistency/reviewFindings'
import { buildChapterReviewContext } from '../server/src/services/context/dynamic'
import { createCraftRouter } from '../server/src/routes/craft'
import { createConsistencyRouter } from '../server/src/routes/consistency'

function makeDb(seed = false): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  if (seed) seedIfEmpty(db)
  return db
}

function seedBook(db: DatabaseSync): { novelId: number; volId: number; ids: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', 'P1测试书').lastInsertRowid)
  const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, content, status, word_count) VALUES (?, ?, ?, ?, ?, 'written', ?)")
  const ids: number[] = []
  for (let i = 1; i <= 4; i++) {
    const content = `第${i}章的正文：林昭与苏晚在青石长街核对玄霜剑的线索，远处传来马蹄声。他们决定前往旧观星台。`
    ids.push(Number(ins.run(novelId, volId, `第${i}章`, i === 3 ? '' : `第${i}章摘要：两人追查线索`, content, 100).lastInsertRowid))
  }
  db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '林昭', '{}')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '苏晚', '{}')").run(novelId)
  return { novelId, volId, ids }
}

describe('账本到期与对账', () => {
  it('逾期伏笔到期、近似重复事实 dedupe、已回收缺回收章提示', () => {
    const db = makeDb()
    const { novelId } = seedBook(db)
    db.prepare("INSERT INTO foreshadow (novel_id, content, status) VALUES (?, ?, 'laid')").run(novelId, '[plan:2][tier:核心]玄霜剑鞘上的星纹')
    db.prepare("INSERT INTO foreshadow (novel_id, content, status, payoff_chapter) VALUES (?, ?, 'paid', NULL)").run(novelId, '旧玉佩的来历')
    db.prepare("INSERT INTO fact (novel_id, content, confirmed) VALUES (?, ?, 1)").run(novelId, '林昭是青石长街的少年，持有玄霜剑')
    db.prepare("INSERT INTO fact (novel_id, content, confirmed) VALUES (?, ?, 1)").run(novelId, '林昭是青石长街的少年，持有玄霜剑。')
    db.prepare("INSERT INTO ledger_entry (novel_id, kind, key, value, chapter, status) VALUES (?, 'pledge', '护住苏晚', '欠她一次救命', 3, 'open')").run(novelId)
    const r = reconcileLedgerVolume(db, novelId, { currentChapter: 4 })
    expect(r.ok).toBe(true)
    expect(r.due.some((d) => d.ledger === 'foreshadow' && d.overdueBy > 0)).toBe(true)
    expect(r.due.some((d) => d.ledger === 'pledge')).toBe(true)
    expect(r.reconcile.some((x) => x.action === 'dedupe')).toBe(true)
    expect(r.reconcile.some((x) => x.action === 'fill-payoff')).toBe(true)
    expect(r.report).toContain('账本到期与对账')
    db.close()
  })
})

describe('卷摘要候选 + 拆书深度 + 影响分析 + 参考证据化', () => {
  it('卷摘要候选：汇总章节、标缺摘要、含伏笔与在场角色', () => {
    const db = makeDb()
    const { novelId, volId, ids } = seedBook(db)
    db.prepare("INSERT INTO foreshadow (novel_id, content, status) VALUES (?, '玄霜剑的星纹', 'laid')").run(novelId)
    const r = buildVolumeSummaryCandidate(db, novelId, volId)
    expect(r?.ok).toBe(true)
    expect(r?.chapterRange).toEqual([1, 4])
    expect(r?.candidate.openThreads).toContain('玄霜剑的星纹')
    expect(r?.candidate.characters).toEqual(expect.arrayContaining(['林昭', '苏晚']))
    expect(r?.candidate.notes.some((n) => n.includes('缺摘要'))).toBe(true)
    expect(buildVolumeSummaryCandidate(db, novelId, 99999)).toBeNull()
    void ids
    db.close()
  })

  it('deconstructText：输出人物档案与人物关系（共场/对话轮换）', () => {
    const line = '林昭说：「玄霜剑的剑鞘怎么会在你手里？」苏晚说：「先别问，先离开青石长街。」沈砚说：「你们两个，把剑鞘留下。」'
    const text = `${line}\n${line}\n${line}\n${line}\n${line}\n${line}\n${line}\n${line}`
    const r = deconstructText(text)
    expect(r.ok).toBe(true)
    expect(r.characters?.length).toBeGreaterThan(0)
    expect(r.characters?.some((c) => c.name === '林昭')).toBe(true)
    expect(r.relationships?.length).toBeGreaterThan(0)
    expect(r.relationships?.[0]?.strength).toBeGreaterThan(0)
    expect(r.characters?.[0]?.mentions).toBeGreaterThan(0)
  })

  it('analyzeImpact：命中已写章/事实/伏笔并给 append/correct 提案', () => {
    const db = makeDb()
    const { novelId } = seedBook(db)
    db.prepare("INSERT INTO fact (novel_id, content, confirmed) VALUES (?, '玄霜剑在旧观星台', 1)").run(novelId)
    const r = analyzeImpact(db, novelId, { change: '把玄霜剑改为在旧观星台被盗', keywords: ['玄霜剑', '旧观星台'] })
    expect(r.ok).toBe(true)
    expect(r.requiresRetcon).toBe(true)
    expect(r.chapters.length).toBe(4)
    expect(r.facts.length).toBe(1)
    expect(r.proposals.some((p) => p.kind === 'append-clarification')).toBe(true)
    expect(r.proposals.some((p) => p.kind === 'correct-ledger')).toBe(true)
    db.close()
  })

  it('analyzeReferenceText：按章切分，开篇/章尾证据与张力', () => {
    const text = `第1章 雪夜\n风雪压着青石长街，林昭握着刀说：「谁在那里？」\n黑影没有回答，转身就逃。\n\n第2章 旧台\n月光如水，苏晚推开旧观星台的门。\n「你终于来了。」沈砚低声道。`
    const r = analyzeReferenceText(text)
    expect(r.ok).toBe(true)
    expect(r.chapters.length).toBe(2)
    expect(r.chapters[0].title).toContain('第1章')
    expect(r.evidence.some((e) => e.reason.includes('开篇') && e.quote.includes('风雪'))).toBe(true)
    expect(r.evidence.some((e) => e.reason.includes('章尾'))).toBe(true)
    expect(analyzeReferenceText('').ok).toBe(false)
  })
})

describe('混合检索融合与降级', () => {
  it('fuseHybridRanks 标 sources 并 RRF 排序', () => {
    const kw = [{ id: 1, title: 'A', content: 'a', score: 2 }, { id: 2, title: 'B', content: 'b', score: 1 }]
    const sem = [{ id: 2, title: 'B', content: 'b', score: 0.9 }, { id: 3, title: 'C', content: 'c', score: 0.8 }]
    const fused = fuseHybridRanks(kw, sem, { limit: 2 })
    expect(fused[0].id).toBe(2)
    expect(fused[0].sources).toEqual(expect.arrayContaining(['keyword', 'semantic']))
    expect(fused.length).toBe(2)
  })

  it('HybridRetriever：有 provider 融合；provider 抛错自动降级关键词并标 degraded', async () => {
    const docs = [
      { id: 1, title: '玄霜剑', content: '林昭在旧观星台找到玄霜剑。' },
      { id: 2, title: '无关', content: '机场与雨夜。' }
    ]
    const ok = new HybridRetriever({ embed: async (texts: string[]) => texts.map((t) => (t.includes('剑') || t.includes('玄霜') ? [1, 0] : [0, 1])) })
    await ok.index(docs)
    const hits = await ok.search('玄霜剑', 2)
    expect(hits.length).toBeGreaterThan(0)
    expect(ok.status().backend).toBe('hybrid')
    const bad = new HybridRetriever({ embed: async () => { throw new Error('down') } })
    await bad.index(docs)
    const fallback = await bad.search('玄霜剑', 2)
    expect(fallback.length).toBeGreaterThan(0)
    expect(bad.status().degraded).toBe(true)
  })
})

describe('八维审读模块接入', () => {
  it('REVIEW_MODULES 8 项；runReview 记录 modules；审读上下文注入对应技能', () => {
    expect(REVIEW_MODULES.length).toBe(8)
    expect(REVIEW_MODULES.map((m) => m.key)).toContain('promise')
    expect(reviewModuleSkills(['promise', 'disclosure'])).toEqual(['信息披露核查', '读者承诺核查'])
    const db = makeDb(true)
    const { novelId, ids } = seedBook(db)
    const r = runReview(db, novelId, { chapterId: ids[0], modules: ['promise', 'style'] })
    expect(r.round.modules).toEqual(['promise', 'style'])
    const ctx = buildChapterReviewContext(db, novelId, ids[0], '正文', { modules: ['promise'] })
    const text = ctx[0].content ?? ''
    expect(text).toContain('读者承诺核查')
    db.close()
  })
})

describe('P1 新路由响应', () => {
  it('ledger/reconcile、craft/volume-summary、impact-analysis、reference-study', async () => {
    const db = makeDb()
    const { novelId, volId } = seedBook(db)
    const app = express()
    app.use(express.json({ limit: '2mb' }))
    app.use('/api/novels', createConsistencyRouter(db))
    app.use('/api/novels', createCraftRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const base = `http://127.0.0.1:${port}/api/novels/${novelId}`
      const rec = await fetch(`${base}/consistency/ledger/reconcile?chapter=4`)
      expect(rec.status).toBe(200)
      expect((await rec.json() as { ok: boolean }).ok).toBe(true)
      const vs = await fetch(`${base}/craft/volume-summary?volumeId=${volId}`)
      expect(vs.status).toBe(200)
      expect((await vs.json() as { volumeTitle: string }).volumeTitle).toContain('第一卷')
      const imp = await fetch(`${base}/craft/impact-analysis`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ change: '玄霜剑在旧观星台被盗', keywords: ['玄霜剑'] })
      })
      expect(imp.status).toBe(200)
      expect((await imp.json() as { chapters: unknown[] }).chapters.length).toBeGreaterThan(0)
      const ref = await fetch(`${base}/craft/reference-study`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '第1章 开篇\n林昭推开门，冷风灌进来。' })
      })
      expect(ref.status).toBe(200)
      expect((await ref.json() as { chapters: unknown[] }).chapters.length).toBe(1)
    } finally {
      server.close()
    }
    db.close()
  })
})
