// 战役三（D169）：字数/占位/硬约束、Finding 失效与阻断、改稿提案 diff、反AI 默认注入、评分校准、润色、样本、动作提示
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createReviewRouter } from '../server/src/routes/review'
import { createBookCoreRouter } from '../server/src/routes/bookCore'
import { createExportRouter } from '../server/src/routes/export'
import { createSettleRouter } from '../server/src/routes/settle'
import { createPolishRouter } from '../server/src/routes/polish'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { listConsistencyIssues } from '../server/src/services/consistency/issues'
import { runReview, listReviewRounds, updateFindingDisposition, countUnresolvedBlocking } from '../server/src/services/consistency/reviewFindings'
import { createProposal, getProposalDiff, adoptProposal } from '../server/src/services/consistency/proposals'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'
import { scanNoAi, checkQuality, SHORT_CHAPTER_CHARS } from '../server/src/services/consistency/quality/engine'
import { applyPolishBatch, applyPolishBatches } from '../server/src/services/polish/rules'
import { getPlatformProfile } from '../server/src/data/platformProfiles'
import { savePublishKit } from '../server/src/services/publish/publishKit'
import { addStyleSample, pickStyleSamples, STYLE_SCENE_TYPES, styleSampleBlockForChapter } from '../server/src/services/style/samples'
import { AI_ACTIONS, AI_INSERT_ACTIONS } from '../server/src/prompts/index'
import { getPromptTemplate } from '../server/src/prompts/promptAsset'
import { REVIEW_DIMENSIONS } from '../server/src/prompts/reviewDims'
import { buildSemanticReviewMessages } from '../server/src/services/consistency/reviewSemantic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createReviewRouter(db))
  app.use('/api/novels', createBookCoreRouter(db))
  app.use('/api/novels', createExportRouter(db))
  app.use('/api/novels', createSettleRouter(db))
  app.use('/api/novels', createPolishRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}
function seedBook(db: DatabaseSync, content: string, title = '第一章'): { novelId: number; chapterId: number; volId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('测试书','x')").run().lastInsertRowid)
  db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage) VALUES (?, ?, ?, '', '{}', ?, 'written', 'drafted')"
  ).run(novelId, volId, title, content).lastInsertRowid)
  return { novelId, chapterId, volId }
}
const rep = (s: string, n: number): string => s.repeat(Math.ceil(n / s.length)).slice(0, n)

describe('v36 迁移、seed 顺序与反 AI 独立入库', () => {
  it('v36 review_proposal 表存在；seed 首启反AI/技能挂载/动作/审读/润色提示齐全且幂等', () => {
    const db = makeDb()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(36)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='review_proposal'").get()).toBeTruthy()
    const count = (where: string): number => Number((db.prepare(`SELECT COUNT(*) AS c FROM prompt_asset WHERE ${where}`).get() as { c: number }).c)
    expect(count("task_type = 'anti_ai_lexicon'")).toBe(1)
    expect(count("task_type = 'anti_ai_template'")).toBe(1)
    expect(count("task_type LIKE 'action_%'")).toBe(12)
    expect(count("task_type = 'review_full'")).toBe(1)
    expect(count("task_type LIKE 'review_dim_%'")).toBe(8)
    expect(count("task_type LIKE 'polish_%'")).toBe(3)
    const mounts = Number((db.prepare('SELECT COUNT(*) AS c FROM agent_skill').get() as { c: number }).c)
    expect(mounts).toBeGreaterThan(0)
    seedIfEmpty(db)
    expect(count("task_type LIKE 'action_%'")).toBe(12)
    expect(count("task_type = 'anti_ai_lexicon'")).toBe(1)
    db.close()
  })

  it('反 AI 全局默认注入（无 style_asset 也注入）并命中进主问题清单', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '他仿佛站在门口，缓缓抬头。')
    const ctx = buildChapterWriteContext(db, novelId, chapterId)
    expect(ctx.messages[0].content).toContain('【反 AI 写作规则（默认全局生效）】')
    expect(ctx.messages[0].content).toContain('仿佛')
    const issues = listConsistencyIssues(db, novelId, { chapter: 1 })
    expect(issues.issues.some((i) => i.code === 'ANTI_AI_HIT')).toBe(true)
    db.close()
  })
})

describe('确定性检查并入主审读', () => {
  it('字数：默认下限告警、范围内不报、超上限提示、按书覆写生效', () => {
    const db = makeDb()
    const short = seedBook(db, rep('他走进门。', 15))
    const low = listConsistencyIssues(db, short.novelId, { chapter: 1 })
    const lenLow = low.issues.find((i) => i.code === 'LENGTH_LOW')
    expect(lenLow).toBeTruthy()
    expect(lenLow?.level).toBe('block')
    expect(lenLow?.message).toMatch(/^本章 \d+ 字，低于下限 1800（目标 2000）$/)
    db.prepare('UPDATE novel SET length_policy_json = ? WHERE id = ?').run(JSON.stringify({ target: 40, min: 20, max: 60 }), short.novelId)
    // 覆写后 32 汉字在 20–60 范围内
    db.prepare('UPDATE chapter SET content = ?, status = ?, updated_at = datetime(\'now\', \'+1 second\') WHERE id = ?').run(rep('他走进门。', 40), 'written', short.chapterId)
    const ok = listConsistencyIssues(db, short.novelId, { chapter: 1 })
    expect(ok.issues.some((i) => i.code === 'LENGTH_LOW' || i.code === 'LENGTH_HIGH')).toBe(false)
    // 再改为 64 汉字 > 上限 60 → LENGTH_HIGH
    db.prepare('UPDATE chapter SET content = ?, updated_at = datetime(\'now\', \'+3 second\') WHERE id = ?').run(rep('他走进门。', 80), short.chapterId)
    db.prepare('UPDATE chapter SET word_count = 100, updated_at = datetime(\'now\', \'+2 seconds\') WHERE id = ?').run(short.chapterId)
    const high = listConsistencyIssues(db, short.novelId, { chapter: 1 })
    const lenHigh = high.issues.find((i) => i.code === 'LENGTH_HIGH')
    expect(lenHigh?.level).toBe('warn')
    expect(lenHigh?.message).toMatch(/高于上限 60（目标 40）/)
    db.close()
  })

  it('占位符/文字硬伤/硬约束三分类（appear/forbid/semantic）全部进清单', () => {
    const db = makeDb()
    const { novelId } = seedBook(db, '他说,好。[待补] 他拿出玉佩，却把手机放在桌上。')
    db.prepare('UPDATE novel SET constraints_json = ?, length_policy_json = ? WHERE id = ?').run(
      JSON.stringify([
        { id: 'c1', text: '必须出现玉佩', level: 'must', enabled: true, createdAt: '', keyword: '玉佩', mode: 'appear' },
        { id: 'c2', text: '禁止手机', level: 'must', enabled: true, createdAt: '', keyword: '手机', mode: 'forbid' },
        { id: 'c3', text: '主角不可轻信他人', level: 'must', enabled: true, createdAt: '', mode: 'semantic' }
      ]),
      JSON.stringify({ target: 50, min: 20, max: 100 }), novelId
    )
    const issues = listConsistencyIssues(db, novelId, { chapter: 1 }).issues
    expect(issues.some((i) => i.code === 'PLACEHOLDER_LEFT')).toBe(true)
    expect(issues.some((i) => i.code.startsWith('WOUND_'))).toBe(true)
    expect(issues.some((i) => i.code === 'CONSTRAINT_FORBID')).toBe(true)
    expect(issues.some((i) => i.code === 'CONSTRAINT_SEMANTIC')).toBe(true)
    // appear 约束未出现 → 复用另一本
    const b2 = seedBook(db, '他走进门。')
    db.prepare('UPDATE novel SET constraints_json = ?, length_policy_json = ? WHERE id = ?').run(
      JSON.stringify([{ id: 'c4', text: '必须出现玉佩', level: 'must', enabled: true, createdAt: '', keyword: '玉佩', mode: 'appear' }]),
      JSON.stringify({ target: 20, min: 10, max: 100 }), b2.novelId
    )
    expect(listConsistencyIssues(db, b2.novelId, { chapter: 1 }).issues.some((i) => i.code === 'CONSTRAINT_APPEAR')).toBe(true)
    db.close()
  })

  it('短章评分校准：≤300 字不得给「轻/清」，字数不足必报 P1', () => {
    expect(SHORT_CHAPTER_CHARS).toBe(300)
    const noai = scanNoAi('他走进门，坐下。')
    expect(['轻', '清']).not.toContain(noai.level)
    expect(noai.level).toBe('中')
    expect(noai.calibration?.shortChapter).toBe(true)
    const q = checkQuality('他走进门，坐下。')
    expect(q.issues.some((i) => i.level === 'P1' && i.code === 'chars-low')).toBe(true)
    {
      const db = makeDb()
      const { novelId, chapterId } = seedBook(db, rep('雨落下来。', 2400))
      const long = scanNoAi(rep('雨落下来。', 2400))
      expect(long.calibration?.shortChapter).toBe(false)
      expect(listConsistencyIssues(db, novelId, { chapter: 1 }).issues.some((i) => i.code === 'LENGTH_LOW')).toBe(false)
      void chapterId
      db.close()
    }
  })
})

describe('Finding 扩展与处置闭环', () => {
  it('strict blocking 拦截完本/导出并提示沉淀；处置后放行；正文变化标记 stale；decisionNote 别名', async () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '他说,好。')
    await withServer(db, async (base) => {
      const run = await fetch(`${base}/${novelId}/review/run`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId, strict: true })
      })
      const r = await run.json() as { round: { findings: Array<{ id: number; blocking: boolean; code: string; decisionNote: string }> } }
      const blocking = r.round.findings.filter((f) => f.blocking)
      expect(blocking.length).toBeGreaterThan(0)
      expect(blocking[0].code === 'LENGTH_LOW' || blocking[0].code === 'chars-low').toBe(true)
      const comp = await fetch(`${base}/${novelId}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      expect(comp.status).toBe(409)
      expect(((await comp.json()) as { code: string }).code).toBe('REVIEW_BLOCKING_PENDING')
      const exp = await fetch(`${base}/${novelId}/export?format=txt`)
      expect(exp.status).toBe(409)
      const settle = await fetch(`${base}/${novelId}/settle/run`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chapterId }) })
      expect(settle.status).toBe(202)
      expect(((await settle.json()) as { warnings?: string[] }).warnings?.length).toBeGreaterThan(0)
      for (const f of blocking) {
        const patch = await fetch(`${base}/${novelId}/review/findings/${f.id}`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ disposition: 'fixed', decisionNote: '已改' })
        })
        expect(patch.status).toBe(200)
        const pj = await patch.json() as { finding: { decisionNote: string; reason: string } }
        expect(pj.finding.decisionNote).toBe('已改')
        expect(pj.finding.reason).toBe('已改')
      }
      expect(countUnresolvedBlocking(db, novelId, chapterId).count).toBe(0)
      const ok = await fetch(`${base}/${novelId}/complete`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      expect(ok.status).toBe(200)
      // 正文变化 → 旧 Finding stale
      db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run('他说，好。', chapterId)
      const rounds = listReviewRounds(db, novelId, { chapterId, limit: 1 })
      expect(rounds.rounds[0].stale).toBe(true)
      expect(rounds.rounds[0].findings.some((f) => f.stale === true)).toBe(true)
      expect(rounds.rounds[0].roundLimit).toBe(3)
      expect(typeof rounds.rounds[0].roundCount).toBe('number')
    })
    void updateFindingDisposition
    db.close()
  })

  it('改稿提案：Finding 生成确定性替换 → 预览 diff → 采纳写正文/建版本/标已改；重复采纳拒绝', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '他说,好。窗外[待补]下起雨。')
    const r = runReview(db, novelId, { chapterId, strict: false })
    const half = r.round.findings.find((f) => f.code === 'WOUND_HALFWIDTH')
    const ph = r.round.findings.find((f) => f.code === 'PLACEHOLDER_LEFT')
    expect(half && ph).toBeTruthy()
    const p1 = createProposal(db, novelId, { chapterId, findingId: half!.id })
    expect(p1.beforeText).toContain('他说,好。')
    expect(p1.afterText).toBe(p1.beforeText.replace(',', '，'))
    const diff = getProposalDiff(db, novelId, p1.id)
    expect(diff.diff.added).toBeGreaterThan(0)
    const adopted = adoptProposal(db, novelId, p1.id)
    expect(adopted.content).not.toContain('他说,好。')
    expect(adopted.content).toContain('他说，好。')
    expect(adopted.versionId).toBeGreaterThan(0)
    expect(() => adoptProposal(db, novelId, p1.id)).toThrow(/已处置/)
    const f = db.prepare('SELECT disposition FROM review_finding WHERE id = ?').get(half!.id) as { disposition: string }
    expect(f.disposition).toBe('fixed')
    const p2 = createProposal(db, novelId, { chapterId, findingId: ph!.id, quote: '[待补]' })
    expect(p2.afterText).not.toContain('[待补]')
    db.close()
  })
})

describe('润色三批 / 风格样本 / 12 动作 / 8 维提示', () => {
  it('确定性润色：表达清理/节奏重塑/平台格式；API 预览+应用写版本与阶段', async () => {
    const raw = '  值得注意的是，他缓缓抬头,嘴角勾起。他说"好!"  他说"好!"\n\n\n\n他仿佛在思考...   '
    const all = applyPolishBatches(raw, ['expression', 'rhythm', 'platform'])
    expect(all.text).not.toContain('值得注意的是')
    expect(all.text).not.toContain('缓缓')
    expect(all.text).not.toContain('"')
    expect(all.text).not.toContain('...')
    expect(all.changes.length).toBeGreaterThan(0)
    expect(applyPolishBatch('他笑了！！！', 'rhythm').text).toBe('他笑了！')
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, raw)
    await withServer(db, async (base) => {
      const preview = await fetch(`${base}/${novelId}/chapters/${chapterId}/polish/preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batches: ['expression', 'rhythm', 'platform'] })
      })
      expect(preview.status).toBe(200)
      const pv = await preview.json() as { after: string; diff: { lines: unknown[] }; changed: boolean }
      expect(pv.changed).toBe(true)
      expect(pv.diff.lines.length).toBeGreaterThan(0)
      const apply = await fetch(`${base}/${novelId}/chapters/${chapterId}/polish/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batches: ['expression', 'rhythm', 'platform'], expectedContent: raw })
      })
      expect(apply.status).toBe(200)
      const aj = await apply.json() as { changed: boolean; content: string; versionId: number }
      expect(aj.changed).toBe(true)
      expect(aj.versionId).toBeGreaterThan(0)
      const ch = db.prepare('SELECT content, stage FROM chapter WHERE id = ?').get(chapterId) as { content: string; stage: string }
      expect(ch.content).toBe(aj.content)
      expect(ch.stage).toBe('polished')
      const again = await fetch(`${base}/${novelId}/chapters/${chapterId}/polish/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batches: ['expression', 'rhythm', 'platform'], expectedContent: aj.content })
      })
      expect(((await again.json()) as { changed: boolean }).changed).toBe(false)
    })
    db.close()
  })

  it('风格样本 7 场景 → 抽样 3–5 条注入上下文与材料包段', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '他冲进雨夜。', '战斗 · 雨夜突围')
    expect(STYLE_SCENE_TYPES.length).toBe(7)
    for (const s of STYLE_SCENE_TYPES) {
      addStyleSample(db, novelId, { sceneType: s.key, text: `样本-${s.label}：他握紧刀，呼吸压低。`, score: s.key === 'battle' ? 90 : 50 })
    }
    const picked = pickStyleSamples(db, novelId, 'battle', 4)
    expect(picked.length).toBeGreaterThanOrEqual(3)
    expect(picked.length).toBeLessThanOrEqual(5)
    expect(picked[0].sceneType).toBe('battle')
    const block = styleSampleBlockForChapter(db, novelId, chapterId)
    expect(block).toContain('【风格样本（7 场景抽样，仅作语感参考）】')
    const ctx = buildChapterWriteContext(db, novelId, chapterId)
    expect(ctx.messages[0].content).toContain('【风格样本（7 场景抽样，仅作语感参考）】')
    expect(ctx.segments.some((s) => s.key === 'style_samples' && s.completeness === 'full')).toBe(true)
    db.close()
  })

  it('12 个选区动作外置 prompt_asset 可编辑；8 维审读提示可单维构建', () => {
    const db = makeDb()
    const keys = [...Object.keys(AI_ACTIONS), ...Object.keys(AI_INSERT_ACTIONS)]
    expect(keys.length).toBe(12)
    for (const k of keys) {
      const row = db.prepare('SELECT template FROM prompt_asset WHERE task_type = ?').get(`action_${k}`) as { template: string } | undefined
      expect(row?.template.length ?? 0).toBeGreaterThan(10)
    }
    db.prepare("UPDATE prompt_asset SET template = '自定义动作提示：${selection}' WHERE task_type = 'action_polish'").run()
    expect(getPromptTemplate(db, 'action_polish', 'fallback')).toBe('自定义动作提示：${selection}')
    expect(REVIEW_DIMENSIONS.length).toBe(8)
    const { novelId, chapterId } = seedBook(db, '他推门走进来。')
    const msgs = buildSemanticReviewMessages(db, novelId, chapterId, ['style_anti_ai'])
    expect(msgs.single).toBe(true)
    expect(msgs.messages[0].content).toContain('文风与去 AI 味')
    expect(msgs.messages[0].content).toContain('只审读一个维度')
    const full = buildSemanticReviewMessages(db, novelId, chapterId)
    expect(full.single).toBe(false)
    expect(full.messages[0].content).toContain('一次全量审读')
    db.close()
  })

  it('平台格式批按发布资料中选定平台的 profile 规则执行（引号/省略号/emoji/禁用字符），响应带平台信息', () => {
    const raw = '  "好"...😀★  \n\n\n\n他推开门。'
    const generic = applyPolishBatch(raw, 'platform')
    expect(generic.text).toContain('“好”……')
    expect(generic.text).toContain('😀')
    const fanqie = getPlatformProfile('fanqie')
    const profiled = applyPolishBatch(raw, 'platform', fanqie)
    expect(profiled.text).not.toContain('😀')
    expect(profiled.text).not.toContain('★')
    expect(profiled.text).toContain('“好”……')
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, raw)
    savePublishKit(db, novelId, { platform: 'fanqie' })
    return withServer(db, async (base) => {
      const res = await fetch(`${base}/${novelId}/chapters/${chapterId}/polish/preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ batches: ['platform'] })
      })
      expect(res.status).toBe(200)
      const j = await res.json() as { after: string; platform?: { key: string; name: string; ruleNotice: string }; changes: Array<{ batch: string; rule: string }> }
      expect(j.platform?.key).toBe('fanqie')
      expect(j.platform?.name).toBe('番茄小说')
      expect(j.platform?.ruleNotice).toContain('参考规则')
      expect(j.after).not.toContain('😀')
      expect(j.after).not.toContain('★')
      expect(j.changes.some((c) => c.batch === 'platform' && c.rule.includes('emoji'))).toBe(true)
    }).finally(() => db.close())
  })

  // 战役六（D175）：审读提示带结论口径；种子含 review_fix / review_goal_freeze；v40 迁移已应用
  it('语义审读输出口径（verdict/veto/rubricScores）进入提示；review_fix/review_goal_freeze 种子就位', () => {
    const db = makeDb()
    const { novelId, chapterId } = seedBook(db, '他推开门。门外有人。')
    const msgs = buildSemanticReviewMessages(db, novelId, chapterId)
    expect(msgs.messages[0].content).toContain('"verdict"')
    expect(msgs.messages[0].content).toContain('"veto"')
    expect(msgs.messages[0].content).toContain('"rubricScores"')
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(40)
    const count = (tt: string): number => Number((db.prepare('SELECT COUNT(*) AS c FROM prompt_asset WHERE task_type = ?').get(tt) as { c: number }).c)
    expect(count('review_fix')).toBe(1)
    expect(count('review_goal_freeze')).toBe(1)
    const fix = db.prepare("SELECT template FROM prompt_asset WHERE task_type = 'review_fix'").get() as { template: string }
    expect(fix.template).toContain('authorGuidance')
    expect(fix.template).toContain('skipped')
    db.close()
  })
})
