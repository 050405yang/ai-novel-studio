// 战役四（D170）：提示词扩写/资产手动创建 7 页/15 智能体与技能挂载/300 知识卡/题材 profile/七要素/证据化拆书/死文案/导航
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createCampaign4Router } from '../server/src/routes/campaign4'
import { createNovelsRouter } from '../server/src/routes/novels'
import { createPromptsRouter } from '../server/src/routes/prompts'
import { createAssetsRouter } from '../server/src/routes/assets'
import { createGenresRouter } from '../server/src/routes/genres'
import { createResourcesRouter } from '../server/src/routes/resources'
import { createBookCoreRouter } from '../server/src/routes/bookCore'
import { createSettleRouter } from '../server/src/routes/settle'
import { createPolishRouter } from '../server/src/routes/polish'
import { createReviewRouter } from '../server/src/routes/review'
import { createExportRouter } from '../server/src/routes/export'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { getPromptTemplate } from '../server/src/prompts/promptAsset'
import { recallCraftCards } from '../server/src/services/craft/cards'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'
import { runReferenceAnalysis, retryFailedBatches, validateMechanismEvidence, precheckReference } from '../server/src/services/reference/analyze'
import { ROLE_DEFAULT_SKILLS } from '../server/src/skills/router'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}
async function withApi(db: DatabaseSync, fn: (api: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '12mb' }))
  app.use('/api/novels', createNovelsRouter(db))
  app.use('/api/novels', createBookCoreRouter(db))
  app.use('/api/novels', createSettleRouter(db))
  app.use('/api/novels', createPolishRouter(db))
  app.use('/api/novels', createReviewRouter(db))
  app.use('/api/novels', createExportRouter(db))
  app.use('/api/prompts', createPromptsRouter(db))
  app.use('/api/genres', createGenresRouter(db))
  app.use('/api', createCampaign4Router(db))
  app.use('/api', createAssetsRouter(db))
  app.use('/api', createResourcesRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  const api = (path: string, init?: RequestInit): Promise<Response> =>
    fetch(`http://127.0.0.1:${port}/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } })
  try { await fn(api) } finally { server.close() }
}

describe('v37 迁移与提示词扩写', () => {
  it('seed 全部提示词非单薄（≥500 字）、含变量声明；14 系统/12 动作/8 维+全量/7 沉淀/拆书/润色齐全', () => {
    const db = makeDb()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(37)
    const rows = db.prepare("SELECT task_type, template, variables_json, category, enabled FROM prompt_asset WHERE task_type NOT LIKE 'anti_ai_%' AND task_type NOT LIKE 'custom%'").all() as Array<{ task_type: string; template: string; variables_json: string; category: string; enabled: number }>
    expect(rows.length).toBeGreaterThanOrEqual(14 + 12 + 9 + 7 + 1 + 3)
    for (const r of rows) {
      expect(r.template.length, `${r.task_type} 过短`).toBeGreaterThanOrEqual(500)
      expect(r.variables_json.length, `${r.task_type} 缺变量声明`).toBeGreaterThan(2)
      expect(r.enabled).toBe(1)
    }
    const count = (where: string): number => Number((db.prepare(`SELECT COUNT(*) AS c FROM prompt_asset WHERE ${where}`).get() as { c: number }).c)
    expect(count("task_type LIKE 'sys_%'")).toBe(14)
    expect(count("task_type LIKE 'action_%'")).toBe(12)
    expect(count("task_type = 'review_full'")).toBe(1)
    expect(count("task_type LIKE 'review_dim_%'")).toBe(8)
    expect(count("task_type LIKE 'settle_%'")).toBe(7)
    expect(count("task_type = 'analyze_batch'")).toBe(1)
    expect(count("task_type LIKE 'polish_%'")).toBe(3)
    db.close()
  })

  it('提示词工作台 API：分组搜索、编辑留版本、恢复出厂、无 Key 试跑明确报错', async () => {
    const db = makeDb()
    await withApi(db, async (api) => {
      const list = await (await api('/prompts')).json() as { total: number; categories: string[]; prompts: Array<{ id: number; taskType: string; category: string; version: number }> }
      expect(list.total).toBeGreaterThanOrEqual(45)
      expect(list.categories).toContain('system')
      expect(list.categories).toContain('action')
      const target = list.prompts.find((p) => p.taskType === 'action_polish')!
      const edited = await api(`/prompts/${target.id}`, { method: 'PATCH', body: JSON.stringify({ template: `编辑后的动作提示：\${selection} ${'补充要求。'.repeat(80)}` }) })
      expect(edited.status).toBe(200)
      const eBody = await edited.json() as { prompt: { version: number; template: string } }
      expect(eBody.prompt.version).toBeGreaterThan(target.version)
      const versions = await (await api(`/prompts/${target.id}/versions`)).json() as { versions: unknown[] }
      expect(versions.versions.length).toBeGreaterThanOrEqual(1)
      expect(getPromptTemplate(db, 'action_polish', 'x')).toContain('编辑后的动作提示')
      const restore = await api(`/prompts/${target.id}/restore`, { method: 'POST' })
      expect(restore.status).toBe(200)
      expect(getPromptTemplate(db, 'action_polish', 'x')).not.toContain('编辑后的动作提示')
      const trial = await api('/prompts/test', { method: 'POST', body: JSON.stringify({ template: '测试 ${x}', vars: { x: 'a' } }) })
      expect(trial.status).toBe(400)
      const tj = await trial.json() as { code: string; error: string }
      expect(tj.code).toBe('NO_API_KEY')
      expect(tj.error).toContain('API Key')
    })
    db.close()
  })
})

describe('资产手动创建 7 页（为零模型/无 Key 场景打通保存）', () => {
  it('反AI / 基础角色 / 流派 / 知识库 / 推进模式 / 写法引擎 / 世界样本 均可保存并出现在列表', async () => {
    const db = makeDb()
    await withApi(db, async (api) => {
      const created: Record<string, number> = {}
      const anti = await api('/anti-ai/assets', { method: 'POST', body: JSON.stringify({ name: '手动词库', words: ['仿佛', '缓缓'] }) })
      expect(anti.status).toBe(201); created.anti = ((await anti.json()) as { id: number }).id
      const bc = await api('/base-characters', { method: 'POST', body: JSON.stringify({ name: '模板·冷静修复师', profile: { identity: '修复师', personality: '冷静' } }) })
      expect(bc.status).toBe(201); created.bc = ((await bc.json()) as { id: number }).id
      const g = await api('/genres', { method: 'POST', body: JSON.stringify({ name: '手动流派·志怪', novelId: null }) })
      expect(g.status).toBe(201); created.g = ((await g.json()) as { id: number }).id
      const gp = await api(`/genres/${created.g}`, { method: 'PATCH', body: JSON.stringify({ genreType: '志怪', propulsion: ['线索'], payoff: ['反转'], conflict: ['人鬼'], beats: ['开局异象'] }) })
      expect(gp.status).toBe(200)
      const kn = await api('/knowledge', { method: 'POST', body: JSON.stringify({ title: '手动知识条目', content: '这是一条手动录入的知识库条目内容，用于验证保存链路。' }) })
      expect(kn.status).toBe(201); created.kn = ((await kn.json()) as { id: number }).id
      const sm = await api('/story-modes', { method: 'POST', body: JSON.stringify({ name: '手动推进模式', description: '三幕循环', pattern: { steps: ['起', '承', '转'] } }) })
      expect(sm.status).toBe(201); created.sm = ((await sm.json()) as { id: number }).id
      const st = await api('/style-assets', { method: 'POST', body: JSON.stringify({ name: '手动写法', features: [{ category: 'other', name: '短句', description: '多用短句' }] }) })
      expect(st.status).toBe(201); created.st = ((await st.json()) as { id: number }).id
      const w = await api('/world-templates', { method: 'POST', body: JSON.stringify({ name: '手动世界样本', manual: { 规则: '旧物留忆' }, factions: ['陈记'], map: {}, timeline: [] }) })
      expect(w.status).toBe(201); created.w = ((await w.json()) as { id: number }).id

      const bcList = await (await api('/base-characters')).json() as { templates: Array<{ id: number }> }
      expect(bcList.templates.some((x) => x.id === created.bc)).toBe(true)
      const gList = await (await api('/genres?novelId=0')).json() as { genres: Array<{ id: number; name: string }> }
      expect(gList.genres.some((x) => x.name === '手动流派·志怪')).toBe(true)
      const knList = await (await api('/knowledge')).json() as { docs: Array<{ id: number }> }
      expect(knList.docs.some((x) => x.id === created.kn)).toBe(true)
      const smList = await (await api('/story-modes')).json() as { modes: Array<{ id: number }> }
      expect(smList.modes.some((x) => x.id === created.sm)).toBe(true)
      const wList = await (await api('/world-templates')).json() as { templates: Array<{ id: number }> }
      expect(wList.templates.some((x) => x.id === created.w)).toBe(true)
      expect(db.prepare("SELECT id FROM prompt_asset WHERE name = '手动词库'").get()).toBeTruthy()
      expect(db.prepare('SELECT id FROM style_asset WHERE id = ? AND name = ?').get(created.st, '手动写法')).toBeTruthy()
    })
    db.close()
  })
})

describe('智能体 15 个 + 技能挂载；300 知识卡与召回；15 题材 profile', () => {
  it('智能体 ≥12：system_prompt ≥500、body_md ≥300、默认挂载 ≥2 技能且 agent_skill > 0', () => {
    const db = makeDb()
    const agents = db.prepare('SELECT id, name, role, system_prompt, body_md FROM agent WHERE enabled = 1').all() as Array<{ id: number; name: string; role: string; system_prompt: string; body_md: string }>
    expect(agents.length).toBeGreaterThanOrEqual(12)
    for (const a of agents) {
      expect(a.system_prompt.length, `${a.name} prompt`).toBeGreaterThanOrEqual(500)
      expect(a.body_md.length, `${a.name} body`).toBeGreaterThanOrEqual(300)
      expect(a.body_md).toContain('## 核心职责')
      expect((ROLE_DEFAULT_SKILLS[a.role] ?? []).length, `${a.name} 默认技能`).toBeGreaterThanOrEqual(2)
      const mounts = Number((db.prepare('SELECT COUNT(*) AS c FROM agent_skill WHERE agent_id = ?').get(a.id) as { c: number }).c)
      expect(mounts, `${a.name} 挂载`).toBeGreaterThanOrEqual(2)
    }
    expect(Number((db.prepare('SELECT COUNT(*) AS c FROM agent_skill').get() as { c: number }).c)).toBeGreaterThan(0)
    db.close()
  })

  it('知识卡 ≥300（10 类），召回 TopK 3–8 并注入写作上下文与材料包段；题材 profile 15 个含子类参数', () => {
    const db = makeDb()
    expect(Number((db.prepare("SELECT COUNT(*) AS c FROM craft_card WHERE status = 'active'").get() as { c: number }).c)).toBeGreaterThanOrEqual(300)
    const cats = (db.prepare('SELECT COUNT(DISTINCT category) AS c FROM craft_card').get() as { c: number }).c
    expect(Number(cats)).toBeGreaterThanOrEqual(10)
    const recalled = recallCraftCards(db, '战斗场景 描写 写法 冲突 主角', 5)
    expect(recalled.length).toBeGreaterThanOrEqual(3)
    expect(recalled.length).toBeLessThanOrEqual(8)
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('卡书','x')").run().lastInsertRowid)
    db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
    const chapterId = Number(db.prepare("INSERT INTO chapter (novel_id, title, summary, goal_json, content, status) VALUES (?, '战斗场景 描写 写法 冲突', '', '{}', '他握紧刀。', 'written')").run(novelId).lastInsertRowid)
    const ctx = buildChapterWriteContext(db, novelId, chapterId)
    expect(ctx.messages[0].content).toContain('【写作知识卡（按相关性 TopK）】')
    expect(ctx.segments.some((s) => s.key === 'craft_cards' && s.completeness === 'full')).toBe(true)
    const profiles = db.prepare('SELECT * FROM genre_profile').all() as Array<{ genre_key: string; subtypes_json: string; hook_config_json: string; pacing_config_json: string }>
    expect(profiles.length).toBe(15)
    for (const p of profiles) {
      expect(JSON.parse(p.subtypes_json).length).toBeGreaterThanOrEqual(2)
      expect(JSON.parse(p.hook_config_json).types.length).toBeGreaterThan(0)
      expect(JSON.parse(p.pacing_config_json).threadGapMax).toBeGreaterThan(0)
    }
    db.close()
  })
})

describe('灵感池 + 七要素建书', () => {
  it('仅核心创意/主角欲望必填；其余留白合法；建书生成契约六部（暂定/留白）；灵感可存可建书', async () => {
    const db = makeDb()
    await withApi(db, async (api) => {
      const bad = await api('/novels', { method: 'POST', body: JSON.stringify({ sevenElements: { coreIdea: '只看得到旧物记忆的修复师' } }) })
      expect(bad.status).toBe(400)
      const ok = await api('/novels', { method: 'POST', body: JSON.stringify({ title: '七要素测试书', sevenElements: { coreIdea: '旧物记忆修复师', protagonistDesire: '查清父亲死因' } }) })
      expect(ok.status).toBe(201)
      const novelId = ((await ok.json()) as { id: number }).id
      const contracts = await (await api(`/novels/${novelId}/contracts`)).json() as { parts: Array<{ key: string; state: string; body: string }>; readiness: { confirmed: number; tentative: number; blank: number } }
      expect(contracts.parts).toHaveLength(6)
      expect(contracts.parts.find((p) => p.key === 'core_appeal')?.body).toContain('旧物记忆修复师')
      expect(contracts.parts.find((p) => p.key === 'protagonist_principles')?.body).toContain('查清父亲死因')
      expect(contracts.readiness.tentative).toBeGreaterThanOrEqual(2)
      expect(contracts.readiness.blank).toBeGreaterThanOrEqual(1)
      expect(contracts.readiness.confirmed).toBe(0)
      // 灵感池 CRUD + 建书
      const insp = await api('/inspirations', { method: 'POST', body: JSON.stringify({ title: '雨夜守灯人', body: '灯灭则人散', tags: ['悬疑'] }) })
      expect(insp.status).toBe(201)
      const inspId = ((await insp.json()) as { inspiration: { id: number } }).inspiration.id
      const patch = await api(`/inspirations/${inspId}`, { method: 'PATCH', body: JSON.stringify({ status: 'candidate' }) })
      expect(patch.status).toBe(200)
      const novel = await api(`/inspirations/${inspId}/create-novel`, { method: 'POST', body: JSON.stringify({ title: '守灯人', sevenElements: { coreIdea: '守灯人', protagonistDesire: '守住最后一盏灯' } }) })
      expect(novel.status).toBe(201)
      const list = await (await api('/inspirations')).json() as { inspirations: Array<{ id: number; status: string; novelId: number | null }> }
      expect(list.inspirations.find((i) => i.id === inspId)).toMatchObject({ status: 'adopted' })
      const del = await api(`/inspirations/${inspId}`, { method: 'DELETE' })
      expect((await del.json() as { deleted: boolean }).deleted).toBe(true)
    })
    db.close()
  })
})

describe('参考书证据化拆书', () => {
  it('预检分章/字数；默认分析产出 9 字段机制卡 + noCopy + 证据偏移逐字校验通过，覆盖度 100%', async () => {
    const db = makeDb()
    const text = '第一章 旧盒\n黄昏时，林默站在铺子门口，手里攥着一把旧钥匙。盒盖内侧刻着一行小字。\n\n第二章 怀表\n雨夜里，老陈把怀表推过来，表盖内侧有一道新痕。\n\n第三章 库房\n城北库房的灯忽然亮了，有人贴在窗边往下看。'
    const pre = precheckReference('测试参考书.txt', text)
    expect(pre.chapters.length).toBe(3)
    expect(pre.totalChars).toBe(text.length)
    const res = await runReferenceAnalysis(db, { filename: '测试参考书.txt', text, fromChapter: 1, toChapter: 3, batchSize: 2000 })
    expect(res.coverage).toBe(1)
    expect(res.mechanisms.length).toBeGreaterThanOrEqual(1)
    const mechs = db.prepare('SELECT * FROM reference_mechanism WHERE book_id = ?').all(res.bookId) as Array<Record<string, unknown>>
    for (const m of mechs) {
      expect(validateMechanismEvidence(text, String(m.evidence_quote), Number(m.evidence_offset)).ok).toBe(true)
      expect(Number(m.no_copy)).toBe(1)
      for (const k of ['title', 'observation', 'explanation', 'expectation', 'choices_consequences', 'conditions', 'failures', 'questions', 'no_copy']) {
        expect(String(m[k] ?? '').length).toBeGreaterThan(0)
      }
    }
    void getPromptTemplate
    void buildChapterWriteContext
    void createSettleRouter
    db.close()
  })

  it('证据不匹配批失败且不计覆盖；重试失败批后覆盖度恢复；机制卡可存灵感池/知识卡', async () => {
    const db = makeDb()
    const text = '第一章 开头\n他翻开旧账本，发现一页被撕掉了。\n\n第二章 追查\n她沿着石板路走到巷口，看见一盏还没熄的灯。'
    const badAnalyzer = (): { observations: []; hypotheses: []; mechanisms: Array<Record<string, string>> } => ({
      observations: [], hypotheses: [],
      mechanisms: [{
        title: '伪造证据卡', observation: 'x', explanation: 'x', expectation: 'x', choicesConsequences: 'x',
        conditions: 'x', failures: 'x', questions: 'x', noCopy: 'x', evidenceQuote: '这句原文根本不存在'
      }]
    })
    const failed = await runReferenceAnalysis(db, { filename: '坏批.txt', text, batchSize: 10_000 }, { analyzer: badAnalyzer as never })
    expect(failed.coverage).toBe(0)
    expect(failed.batches.every((b) => b.status === 'failed')).toBe(true)
    expect(failed.mechanisms).toHaveLength(0)
    expect((db.prepare('SELECT COUNT(*) AS c FROM reference_mechanism WHERE book_id = ?').get(failed.bookId) as { c: number }).c).toBe(0)
    const retried = await retryFailedBatches(db, failed.bookId, text)
    expect(retried.retried).toBeGreaterThan(0)
    expect(retried.failed).toBe(0)
    expect(retried.coverage).toBe(1)
    const mech = db.prepare('SELECT id FROM reference_mechanism WHERE book_id = ? LIMIT 1').get(failed.bookId) as { id: number }
    await withApi(db, async (api) => {
      const insp = await api(`/reference/mechanisms/${mech.id}/to-inspiration`, { method: 'POST' })
      expect(insp.status).toBe(201)
      const card = await api(`/reference/mechanisms/${mech.id}/to-craft-card`, { method: 'POST' })
      expect(card.status).toBe(201)
      const list = await (await api('/craft-cards?q=拆书')).json() as { cards: Array<{ source: string }> }
      expect(list.cards.length).toBeGreaterThan(0)
    })
    db.close()
  })
})

describe('死文案与信息架构', () => {
  it('前端 tsx 无「敬请期待/TODO/待实现/新建后」死文案；侧栏 5 组导航存在且旧路由保留', () => {
    const root = join(process.cwd(), 'client', 'src')
    const badWords = ['敬请期待', 'TODO', '待实现', '新建后，']
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) { walk(p); continue }
        if (!/\.(tsx|ts)$/.test(name)) continue
        const src = readFileSync(p, 'utf8')
        for (const w of badWords) if (src.includes(w)) hits.push(`${p}: ${w}`)
      }
    }
    walk(root)
    expect(hits).toEqual([])
    const layout = readFileSync(join(root, 'components', 'AppLayout.tsx'), 'utf8')
    for (const g of ['提示词与技能', '智能体', '知识卡与题材', '角色与写法模板', '素材']) expect(layout).toContain(g)
    const app = readFileSync(join(root, 'App.tsx'), 'utf8')
    for (const route of ['/prompt-workbench', '/agents-library', '/genres', '/base-characters', '/hotspots', '/lexicon']) expect(app).toContain(route)
  })
})
