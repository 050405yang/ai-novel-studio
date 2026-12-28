// 信息可见性知识层（story/knowledge）+ 多角色视角包（story/simulation）+ 写前注入
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createKnowledgeRouter } from '../server/src/routes/knowledge'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import {
  normalizeVisibilityRules, deriveKnowledge, auditKnowledge, buildKnowledgePack, scanKnowledgeText,
} from '../server/src/services/story/knowledge'
import { normalizeEventDrafts, validateEventLinks, auditEventLinks, syncEventLinks } from '../server/src/services/story/events'
import { buildPerspectivePack, buildSceneSimulation } from '../server/src/services/story/simulation'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

const LEDGER_RAW = {
  groups: { 执法堂: ['林昭', '苏晚'] },
  rules: [
    { info: '圣女是魔教卧底', scope: '少数', audience: { kind: 'list', value: ['苏晚'] }, since: 5 },
    { info: '城主已死', scope: '公开' },
    { info: '秘境入口在断桥下', scope: '圈内', audience: { kind: 'group', value: '执法堂' } },
    { info: '最终反派是师父', scope: '绝密', audience: { kind: 'list', value: ['林昭'] } },
  ],
}

describe('story/knowledge（信息可见性分层）', () => {
  it('normalizeVisibilityRules：坏行进 problems（档位未知/受众不匹配/重复/since>=until）', () => {
    const ok = normalizeVisibilityRules(LEDGER_RAW)
    expect(ok.problems).toEqual([])
    expect(ok.rules.length).toBe(4)

    const bad = normalizeVisibilityRules({
      rules: [
        { info: 'A', scope: '乱写' },
        { info: 'B', scope: '少数', audience: { kind: 'group', value: '组' } },
        { info: 'C', scope: '圈内', audience: { kind: 'group', value: '不存在' } },
        { info: 'D', scope: '公开' },
        { info: 'D', scope: '公开' },
        { info: 'E', scope: '少数', audience: { kind: 'list', value: ['甲'] }, since: 9, until: 5 },
      ],
    })
    const codes = bad.problems.map((p) => p.code)
    expect(codes).toContain('SCOPE_UNKNOWN')
    expect(codes).toContain('AUDIENCE_MISMATCH')
    expect(codes).toContain('GROUP_UNKNOWN')
    expect(codes).toContain('INFO_DUPLICATED')
    expect(codes).toContain('GATE_ORDER')
  })

  it('deriveKnowledge：时间门/受众/公开档不产生行；揭底前知道→conflict', () => {
    const ledger = normalizeVisibilityRules(LEDGER_RAW)
    const cast = ['林昭', '沈砚', '苏晚']
    const d = deriveKnowledge(ledger, { cast, chapter: 4, cognition: [{ subject: '林昭', info: '圣女是魔教卧底', verb: 'knows', chapter: 3 }] })
    // 公开档不产生行
    expect(d.rows.some((r) => r.info === '城主已死')).toBe(false)
    const row = (name: string, info: string): any => d.rows.find((r) => r.character === name && r.info === info)
    expect(row('林昭', '圣女是魔教卧底').state).toBe('conflict')
    expect(row('林昭', '圣女是魔教卧底').reason).toBe('gate')
    expect(row('苏晚', '圣女是魔教卧底').verdict).toBe('forbidden') // 第 4 章 since=5 未到
    expect(row('林昭', '秘境入口在断桥下').verdict).toBe('allowed')
    expect(row('沈砚', '秘境入口在断桥下').verdict).toBe('forbidden')
    expect(row('林昭', '最终反派是师父').state).toBe('may-know')
    expect(d.conflicts.length).toBe(1)
    expect(d.conflicts[0].code).toBe('KNOW_BEFORE_GATE')
  })

  it('buildKnowledgePack：不得知道 + 知道 + 纪律句；scanKnowledgeText：正文命中附 mustNotKnow', () => {
    const ledger = normalizeVisibilityRules(LEDGER_RAW)
    const cast = ['林昭', '沈砚', '苏晚']
    const cognition = [{ subject: '苏晚', info: '圣女是魔教卧底', verb: 'knows', chapter: 6 }]
    const pack = buildKnowledgePack(ledger, { cast, chapter: 6, cognition })
    expect(pack.text).toContain('林昭 不得知道')
    expect(pack.text).toContain('苏晚 知道')
    expect(pack.text).toContain('信息边界纪律')
    expect(pack.restricted).toBe(3)

    const scan = scanKnowledgeText(ledger, { text: '他说：圣女是魔教卧底。', chapter: 4, cast, cognition })
    expect(scan.ok).toBe(false)
    expect(scan.hits.some((h) => h.term === '圣女是魔教卧底')).toBe(true)
    expect(scan.hits[0].mustNotKnow.length).toBeGreaterThan(0)
  })

  it('auditKnowledge：提前知道 warn；无认知行/无事实→ORPHAN_RULE；via 自指与来源缺失', () => {
    const ledger = normalizeVisibilityRules(LEDGER_RAW)
    const cast = ['林昭', '沈砚', '苏晚']
    const audit = auditKnowledge(ledger, {
      cast, chapter: 6, facts: [],
      cognition: [
        { subject: '林昭', info: '圣女是魔教卧底', verb: 'knows', chapter: 3 },
        { subject: '沈砚', info: '最终反派是师父', verb: 'knows', chapter: 2, via: '林昭' },
      ],
    })
    const codes = audit.issues.map((i) => i.code)
    expect(codes).toContain('ORPHAN_RULE')
    expect(codes).toContain('VIA_SOURCE_UNKNOWN')
    expect(audit.ok).toBe(false)
  })
})

describe('story/events + simulation（多角色视角包）', () => {
  it('events：归一化去重 id；validateEventLinks / auditEventLinks / syncEventLinks', () => {
    const evs = normalizeEventDrafts([
      { id: 'e1', title: '入山', characters: ['c1'], prerequisites: ['e2'] },
      { title: '无名', characters: ['c9'], prerequisites: ['zzz'] },
      { id: 'e1', title: '重复' },
    ])
    expect(evs.map((e) => e.id)).toEqual(['e1', 'event-0002', 'e1-2'])
    const v = validateEventLinks(evs, ['c1'])
    const vcodes = v.problems.map((p) => p.code)
    expect(vcodes).toContain('CHARACTER_UNKNOWN')
    expect(vcodes).toContain('EVENT_LINK_UNKNOWN')

    const ev2 = [{ id: 'a', prerequisites: ['b'], consequences: [] }, { id: 'b', prerequisites: [], consequences: [] }]
    expect(auditEventLinks(ev2).ok).toBe(false)
    const synced = syncEventLinks(ev2, 'a')
    expect(synced.fixes.length).toBe(1)
    expect(auditEventLinks(synced.events).ok).toBe(true)
  })

  it('simulation：逐角色视角包（不知道显式隔离），无目标/无知识标注→warnings', () => {
    const p = buildPerspectivePack({
      character: { id: 'c1', name: '林昭', goals: ['查清真相'], experiences: ['入山'] },
      events: [{ id: 'e1', title: '入山', characters: ['c1'] }],
      knowledge: { knows: ['自家身世'], unknown: ['最终反派是师父'] }
    })
    expect(p.relatedEvents.length).toBe(1)
    expect(p.knows).toEqual(['自家身世'])
    expect(p.unknown).toEqual(['最终反派是师父'])
    expect(p.directive).toContain('林昭')

    const sim = buildSceneSimulation({ characters: [{ id: 'c1', name: '林昭' }], goal: '试探' })
    expect(sim.cast.length).toBe(1)
    expect(sim.warnings.length).toBeGreaterThan(0)
  })
})

describe('knowledge 路由 + 写前注入', () => {
  it('POST rules/cognition 校验 → GET knowledge；非法规则 400；写前上下文出现【信息边界】', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '知识层测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const chId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, '第1章', '摘要', '{}', ?, 'written')").run(novelId, volId, '林昭与沈砚在雨夜对峙。').lastInsertRowid)
    db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '林昭', '{\"identity\":\"弟子\",\"goal\":\"查真相\"}')").run(novelId)
    db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '沈砚', '{\"identity\":\"师兄\"}')").run(novelId)

    const app = express()
    app.use(express.json({ limit: '10mb' }))
    app.use('/api/novels', createKnowledgeRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    const base = `http://127.0.0.1:${port}`
    try {
      const save = await fetch(`${base}/api/novels/${novelId}/knowledge/rules`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(LEDGER_RAW)
      })
      expect(save.status).toBe(200)

      const cog = await fetch(`${base}/api/novels/${novelId}/knowledge/cognition`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ items: [{ subject: '苏晚', info: '圣女是魔教卧底', verb: 'knows', chapter: 1 }] })
      })
      expect(cog.status).toBe(201)

      const rep = await fetch(`${base}/api/novels/${novelId}/knowledge`)
      expect(rep.status).toBe(200)
      const body = (await rep.json()) as any
      expect(body.ok).toBe(true)
      expect(body.rules.length).toBe(4)
      expect(body.pack.text).toContain('不得知道')

      const bad = await fetch(`${base}/api/novels/${novelId}/knowledge/rules`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rules: [{ info: 'X', scope: '乱写' }] })
      })
      expect(bad.status).toBe(400)

      const sim = await fetch(`${base}/api/novels/${novelId}/story/simulation`)
      expect(sim.status).toBe(200)
      const simBody = (await sim.json()) as any
      expect(simBody.ok).toBe(true)
      expect(simBody.cast.length).toBe(2)

      // 写前上下文注入【信息边界】（有受限规则 + 在场角色）
      const ctx = buildChapterWriteContext(db, novelId, chId)
      const text = ctx.messages[0].content ?? ''
      // 第1章角色在场由正文提及判定：林昭/沈砚 都在正文里
      expect(text).toContain('【信息边界（章节写作必须遵守）】')
      expect(text).toContain('林昭 不得知道')
    } finally {
      server.close()
    }
    db.close()
  })
})
