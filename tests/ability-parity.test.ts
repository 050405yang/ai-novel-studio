// D172：参考能力核验补齐——写前预检/章节状态、新实体提取候选、质量趋势、覆盖账本、润色保真、Finding 扩展字段、篇幅注入
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createSettleRouter } from '../server/src/routes/settle'
import { createReviewRouter } from '../server/src/routes/review'
import { createBookCoreRouter } from '../server/src/routes/bookCore'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { seedDemoNovel } from '../server/src/services/bookCore/demoSeed'
import { computeChapterState, computePrecheck, detectAliasConflicts } from '../server/src/services/settle/prewrite'
import { createSettleRun, processSettleRun, listCandidates } from '../server/src/services/settle/settleRunner'
import { adoptCandidate } from '../server/src/services/settle/settleAdopt'
import { buildQualityTrend } from '../server/src/services/consistency/qualityTrend'
import { runReview, updateFindingDisposition } from '../server/src/services/consistency/reviewFindings'
import { listOverrides } from '../server/src/services/consistency/overrideLedger'
import { checkFidelity } from '../server/src/services/polish/fidelity'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createSettleRouter(db))
  app.use('/api/novels', createReviewRouter(db))
  app.use('/api/novels', createBookCoreRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}`) } finally { server.close() }
}
function seedBook(db: DatabaseSync, content: string): { novelId: number; chapterId: number; volId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('核验书','x')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, '第一章', '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, volId, content).lastInsertRowid)
  return { novelId, chapterId, volId }
}

describe('D172 迁移 v38：覆盖账本 + Finding 扩展列', () => {
  it('override_ledger 表与 review_finding 新列存在且迁移幂等', () => {
    const db = makeDb()
    applyMigrations(db)
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(38)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='override_ledger'").get()).toBeTruthy()
    const cols = (db.prepare('PRAGMA table_info(review_finding)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['source', 'uncertainty', 'suggested_return', 'material_version', 'completeness']) expect(cols).toContain(c)
    db.close()
  })
})

describe('战役八（D177）：迁移 v42 与提示词资产 100% 覆盖', () => {
  it('v42 新表/列存在：alias_candidate / state_delta / story_countdown / memory_entry.layer；task_* 资产 31 条', () => {
    const db = makeDb()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(42)
    for (const t of ['alias_candidate', 'state_delta', 'story_countdown']) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t), t).toBeTruthy()
    }
    const memCols = (db.prepare('PRAGMA table_info(memory_entry)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(memCols).toContain('layer')
    const taskRows = db.prepare("SELECT task_type, template FROM prompt_asset WHERE task_type LIKE 'task_%'").all() as Array<{ task_type: string; template: string }>
    expect(taskRows.length).toBe(31)
    for (const r of taskRows) expect(r.template.length, r.task_type).toBeGreaterThanOrEqual(300)
    db.close()
  })
})

describe('D172 写前预检与章节状态', () => {
  it('预检列出缺细纲/篇幅未配置/契约留白/空角色；阻断项与下一步随事实变化', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '')
    const state = computeChapterState(db, novelId, chapterId)
    expect(state.stage).toBe('drafted')
    const codes = state.precheck.items.map((i) => i.code)
    expect(codes).toContain('OUTLINE_MISSING')
    expect(codes).toContain('LENGTH_UNCONFIGURED')
    expect(codes).toContain('CONTRACT_BLANK')
    expect(codes).toContain('NO_CHARACTERS')
    expect(codes).toContain('EMPTY_CONTENT')
    expect(state.precheck.blockers).toBe(0)
    expect(state.precheck.warnings).toBeGreaterThan(0)
    // drafted + 空正文（自定义状态）→ 下一步仍是审读；已写正文 → 审读
    expect(state.nextAction.key).toBe('review')
    db.close()
  })

  it('占位符、别名歧义、未裁决阻断项分别进入预检；阻断时下一步变为先处置', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '正文[待补]一句。')
    db.prepare("INSERT INTO character (novel_id, name, status, aliases_json, background) VALUES (?, '林默', 'roster', '[\"阿默\"]', '')").run(novelId)
    db.prepare("INSERT INTO character (novel_id, name, status, aliases_json, background) VALUES (?, '陈叔', 'roster', '[\"阿默\"]', '')").run(novelId)
    const conflicts = detectAliasConflicts(db, novelId)
    expect(conflicts.some((c) => c.name === '阿默' && c.targets.length === 2)).toBe(true)
    const items = computePrecheck(db, novelId, chapterId)
    expect(items.map((i) => i.code)).toContain('PLACEHOLDER_CONTENT')
    expect(items.map((i) => i.code)).toContain('ALIAS_CONFLICT')
    // 产生一条未裁决阻断项（strict 审读）
    const r = runReview(db, novelId, { chapterId, strict: true })
    const blocking = r.round.findings.find((f) => f.blocking)
    if (blocking) {
      const st = computeChapterState(db, novelId, chapterId)
      expect(st.precheck.items.some((i) => i.code === 'UNRESOLVED_BLOCKING' && i.level === 'block')).toBe(true)
      expect(st.nextAction.key).toBe('decide-blocking')
    }
    db.close()
  })

  it('演示书预检通过（无阻断/无警告，细纲与篇幅齐全）且 API 200', async () => {
    const db = makeDb()
    const { novelId } = seedDemoNovel(db)
    const row = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id LIMIT 1').get(novelId) as { id: number }
    const state = computeChapterState(db, novelId, row.id)
    expect(state.precheck.blockers).toBe(0)
    expect(state.precheck.warnings).toBe(0)
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/api/novels/${novelId}/chapters/${row.id}/prewrite`)
      expect(res.status).toBe(200)
      const body = await res.json() as { ok: boolean; nextAction: { key: string }; precheck: { items: unknown[] } }
      expect(body.ok).toBe(true)
      expect(body.nextAction.key).toBeTruthy()
      const st = await fetch(`${base}/api/novels/${novelId}/chapters/${row.id}/stage`)
      const stBody = await st.json() as { nextAction?: { key: string }; precheck?: { blockers: number } }
      expect(stBody.nextAction?.key).toBeTruthy()
      expect(stBody.precheck?.blockers).toBe(0)
    })
    db.close()
  })
})

describe('D172 新实体提取候选（新设定/新角色）', () => {
  it('正文明确命名句式产 character_new / world_entry_new 候选，采纳后落库且重复采纳被拒', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '站在门口的姑娘名叫苏晚。老师傅说，宗门有一条禁忌叫做「锁魂灯」，谁碰谁死。')
    const run = createSettleRun(db, novelId, { chapterId }, false)
    processSettleRun(db, run.id)
    const cands = listCandidates(db, novelId, { runId: run.id })
    const charNew = cands.find((c) => c.kind === 'character_new')
    const worldNew = cands.find((c) => c.kind === 'world_entry_new')
    expect(charNew).toBeTruthy()
    expect(String(charNew!.payload.name)).toBe('苏晚')
    expect(worldNew).toBeTruthy()
    expect(String(worldNew!.payload.name)).toBe('锁魂灯')
    const a1 = adoptCandidate(db, novelId, charNew!.id)
    expect(a1.applied.targetType).toBe('character')
    expect((db.prepare("SELECT COUNT(*) AS c FROM character WHERE novel_id = ? AND name = '苏晚'").get(novelId) as { c: number }).c).toBe(1)
    const a2 = adoptCandidate(db, novelId, worldNew!.id)
    expect(a2.applied.targetType).toBe('world_entry')
    const entry = db.prepare("SELECT * FROM world_entry WHERE novel_id = ? AND name = '锁魂灯'").get(novelId) as { description: string }
    expect(entry.description.length).toBeGreaterThan(0)
    expect(() => adoptCandidate(db, novelId, charNew!.id)).toThrow(/已处置/)
    db.close()
  })

  it('已有角色/世界书名称不会被误报为新实体', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '林默说，这条规矩叫做「楠木盒」，谁也不能碰。')
    db.prepare("INSERT INTO character (novel_id, name, status, background) VALUES (?, '林默', 'roster', '')").run(novelId)
    db.prepare("INSERT INTO world_entry (novel_id, name, type, description) VALUES (?, '楠木盒', 'item', '旧盒')").run(novelId)
    const run = createSettleRun(db, novelId, { chapterId }, false)
    processSettleRun(db, run.id)
    const cands = listCandidates(db, novelId, { runId: run.id })
    expect(cands.some((c) => c.kind === 'character_new')).toBe(false)
    expect(cands.some((c) => c.kind === 'world_entry_new')).toBe(false)
    db.close()
  })
})

describe('D172 质量趋势与篇幅注入', () => {
  it('演示书 3 章趋势：字数/达标/卷级汇总/opening 统计', () => {
    const db = makeDb()
    const { novelId } = seedDemoNovel(db)
    const t = buildQualityTrend(db, novelId)
    const written = t.chapters.filter((c) => c.words > 0)
    expect(written.length).toBe(3)
    expect(written.map((c) => c.words)).toEqual([1844, 1830, 1803])
    expect(written.every((c) => c.lengthStatus === 'ok')).toBe(true)
    expect(t.summary.onTargetRate).toBe(100)
    expect(t.summary.avgAiScore).not.toBeNull()
    expect(t.byVolume.length).toBeGreaterThan(0)
    db.close()
  })

  it('写作上下文注入【本章篇幅要求】并在 manifest 出现 length 段', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '正文一句。')
    const ctx = buildChapterWriteContext(db, novelId, chapterId)
    const text = ctx.messages[0].content
    expect(text).toContain('【本章篇幅要求】')
    expect(text).toMatch(/目标 \d+ 汉字（下限 \d+，上限 \d+）/)
    const seg = ctx.segments.find((s) => s.key === 'length')
    expect(seg).toBeTruthy()
    expect(seg!.completeness).toBe('full')
    db.close()
  })
})

describe('D172 覆盖账本与 Finding 扩展字段', () => {
  it('作者保留自动入账（基准值/覆盖值/来源级别/理由），列表可查；确定性 Finding 带来源与建议返回', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '林默缓缓走来，空气仿佛凝固了。')
    const r = runReview(db, novelId, { chapterId })
    expect(r.round.findings.length).toBeGreaterThan(0)
    const f = r.round.findings[0]
    expect(f.source).toBe('deterministic')
    expect(f.suggestedReturn.length).toBeGreaterThan(0)
    expect(f.materialVersion.length).toBeGreaterThan(0)
    updateFindingDisposition(db, novelId, f.id, { disposition: 'retained', reason: '作者想保留这个说法' })
    const ledger = listOverrides(db, novelId)
    expect(ledger.rows.length).toBe(1)
    expect(ledger.rows[0].field).toContain(f.code)
    expect(ledger.rows[0].baseValue).toBe(f.message)
    expect(ledger.rows[0].overrideValue).toBe('作者想保留这个说法')
    expect(ledger.rows[0].sourceLevel).toBe('author')
    // 重复保留同一 finding 幂等更新不重复插入
    updateFindingDisposition(db, novelId, f.id, { disposition: 'retained', reason: '再保留一次' })
    expect(listOverrides(db, novelId).rows.length).toBe(1)
    expect(listOverrides(db, novelId).rows[0].overrideValue).toBe('再保留一次')
    db.close()
  })
})

describe('D172 润色保真核对', () => {
  it('专名/引号/数字丢失或变化被检出；保留则通过', () => {
    const names = [{ name: '林默', aliases: ['阿默'] }, { name: '锁魂灯' }]
    const before = '林默看着「锁魂灯」说：“3天后再来。”'
    expect(checkFidelity(before, before, names).ok).toBe(true)
    const lostName = checkFidelity(before, before.replace('林默', '他'), names)
    expect(lostName.ok).toBe(false)
    expect(lostName.missingNames).toContain('林默')
    const changedQuote = checkFidelity(before, before.replace('锁魂灯', '锁魂'), names)
    expect(changedQuote.ok).toBe(false)
    expect(changedQuote.missingQuotes).toContain('锁魂灯')
    const changedDigit = checkFidelity(before, before.replace('3天', '5天'), names)
    expect(changedDigit.ok).toBe(false)
    expect(changedDigit.changedNumbers.length).toBeGreaterThan(0)
  })
})

describe('D176 战役七：爆款能力迁移 v41 与提示词资产', () => {
  it('迁移 v41：新表 first30_promise 与新列存在；提示词资产 53 条且 3 条新资产 ≥500 字', () => {
    const db = makeDb()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(41)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='first30_promise'").get()).toBeTruthy()
    const novelCols = (db.prepare('PRAGMA table_info(novel)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['opening_plan_json', 'tension_policy_json', 'brief_json']) expect(novelCols).toContain(c)
    const charCols = (db.prepare('PRAGMA table_info(character)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['tier', 'arc_stage', 'arc_stage_note']) expect(charCols).toContain(c)
    const relCols = (db.prepare('PRAGMA table_info(character_relation)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['surface', 'truth', 'trigger', 'gain_loss', 'after_change', 'evidence_level', 'knowledge_state']) expect(relCols).toContain(c)
    const fsCols = (db.prepare('PRAGMA table_info(foreshadow)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['code', 'planted_chapter', 'plan_chapter', 'resolved_chapter', 'f01_state', 'tier']) expect(fsCols).toContain(c)
    const rows = db.prepare("SELECT task_type, template FROM prompt_asset WHERE task_type NOT LIKE 'anti_ai_%' AND task_type NOT LIKE 'custom%'").all() as Array<{ task_type: string; template: string }>
    // 战役八（D177）：硬编码调用点任务提示词资产化 +31（task_*），53→84；战役九（D178）：新增 reader_perspective，84→85（只增不删）
    expect(rows.length).toBe(85)
    for (const key of ['opening_plan', 'golden_three_review', 'payoff_loop_review']) {
      const row = rows.find((r) => r.task_type === key)
      expect(row, key).toBeTruthy()
      expect(row!.template.length).toBeGreaterThanOrEqual(500)
    }
    db.close()
  })
})
