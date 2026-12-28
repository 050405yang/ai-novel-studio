// 剧情推演（craft/planner：多角色 GOAP + 干涉检测 + 反事实）+ 素材召回可读文本
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createCraftRouter } from '../server/src/routes/craft'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { planFor, applyEffects, satisfies, detectCollisions, simulate, summarizeSimulation } from '../server/src/services/craft/planner'
import { formatLexiconRecall, formatHotspotRecall } from '../server/src/services/story/recall'

describe('craft/planner（GOAP 剧情推演）', () => {
  it('planFor：满足前提→达到目标；无目标/不可达/预算超限如实返回 reason', () => {
    const state = { 钥匙: '桌上', 门: '关' }
    const actions = [
      { id: 'a1', by: '林昭', pre: { 钥匙: '桌上' }, eff: { 钥匙: '林昭', 门: '开' }, label: '开门' },
      { id: 'a2', by: '林昭', pre: { 钥匙: '林昭' }, eff: { 门: '开' }, label: '开门2' },
    ]
    const r = planFor(state, { id: '林昭', goal: { 门: '开' } }, actions)
    expect(r.reason).toBe('ok')
    expect(r.plan.length).toBe(1)
    expect(applyEffects(state, r.plan[0].eff)).toMatchObject({ 门: '开' })
    expect(satisfies({ 门: '开' }, { 门: '开' })).toBe(true)

    expect(planFor(state, { id: '林昭', goal: {} }, actions).reason).toBe('no-goal')
    expect(planFor(state, { id: '林昭', goal: { 天: '亮' } }, actions).reason).toBe('unreachable')
    expect(planFor(state, { id: '林昭', goal: { 步数: { gte: 1000 } } }, [{ id: 'inc', by: '林昭', pre: {}, eff: { 步数: { inc: 1 } } }], { maxExpansions: 20, maxSteps: 40 }).reason).toBe('budget')
  })

  it('detectCollisions：前提破坏 / 目标互斥', () => {
    const plans = [
      { id: 'A', goal: { 门: '开' }, plan: [{ id: 'a1', pre: {}, eff: { 钥匙: 'A' } }] },
      { id: 'B', goal: { 钥匙: 'B' }, plan: [{ id: 'b1', pre: { 钥匙: '桌上' }, eff: { 钥匙: 'B' } }] },
    ]
    const cols = detectCollisions(plans)
    expect(cols.some((c) => c.kind === '前提破坏' && c.attacker === 'A' && c.victim === 'B')).toBe(true)

    const goals = [
      { id: 'A', goal: { x: 'a' }, plan: [{ id: 'a1', pre: {}, eff: {} }] },
      { id: 'B', goal: { x: 'b' }, plan: [{ id: 'b1', pre: {}, eff: {} }] },
    ]
    expect(detectCollisions(goals).some((c) => c.kind === '目标互斥')).toBe(true)
  })

  it('simulate：抢钥匙→B 被打断；反事实改变首步；报告可读', () => {
    const input = {
      world: { 钥匙: '桌上', 门: '关' },
      agents: [
        { id: '林昭', priority: 2, goal: { 门: '开' } },
        { id: '沈砚', priority: 1, goal: { 钥匙: '沈砚' } },
      ],
      actions: [
        { id: 'a1', by: '林昭', pre: { 钥匙: '桌上' }, eff: { 钥匙: '林昭', 门: '开' }, label: '抢钥匙开门' },
        { id: 'b1', by: '沈砚', pre: { 钥匙: '桌上' }, eff: { 钥匙: '沈砚' }, label: '先拿钥匙' },
      ],
      rounds: 4,
      variants: [{ label: '钥匙在沈砚手', set: { 钥匙: '沈砚' } }],
    }
    const sim = simulate(input)
    expect(sim.rounds.length).toBeGreaterThan(0)
    expect(sim.collisions.length).toBeGreaterThan(0)
    expect(sim.rounds[0].acts.find((a) => a.agent === '林昭')?.action).toBe('a1')
    expect(sim.variants[0].diverge.some((d) => d.changed)).toBe(true)
    const text = summarizeSimulation(sim)
    expect(text).toContain('第 1 幕')
    expect(text).toContain('全剧张力均值')
  })

  it('HTTP POST /api/novels/:id/craft/planner/simulate 200；404', async () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '推演书').lastInsertRowid)
    const app = express()
    app.use(express.json({ limit: '10mb' }))
    app.use('/api/novels', createCraftRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/craft/planner/simulate`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          world: { 门: '关' },
          agents: [{ id: '林昭', goal: { 门: '开' } }],
          actions: [{ id: 'a1', by: '林昭', pre: { 门: '关' }, eff: { 门: '开' }, label: '开门' }]
        })
      })
      expect(r.status).toBe(200)
      const b = (await r.json()) as any
      expect(b.ok).toBe(true)
      expect(b.rounds.length).toBeGreaterThan(0)
      expect(b.report).toContain('第 1 幕')
      expect((await fetch(`http://127.0.0.1:${port}/api/novels/99999/craft/planner/simulate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(404)
    } finally {
      server.close()
    }
    db.close()
  })
})

describe('story/recall（素材召回可读文本）', () => {
  it('词料/热点格式化成确定性行文本', () => {
    const lex = formatLexiconRecall([{ kind: 'phrase', text: '煎人寿', tags: ['古风', '仙气'], source: '李贺', note: '神通名' }])
    expect(lex).toBe('1. [phrase] 煎人寿｜标签 古风/仙气｜出处 李贺｜注 神通名')
    const hot = formatHotspotRecall([{ title: '某书登顶', source: '起点·月票榜', date: '2026-12-17', tags: ['都市', '异能'], note: '注' }])
    expect(hot).toContain('1. 某书登顶｜来源 起点·月票榜｜日期 2026-12-17｜标签 都市/异能')
    expect(formatLexiconRecall([])).toBe('')
  })
})
