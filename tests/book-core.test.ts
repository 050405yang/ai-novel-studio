// 战役一（D167）：书核与设计面（v34 迁移幂等、旧数据升级、契约/世界书/角色关系/卷纲细纲/篇幅/完本/演示书）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, getSchemaVersion, SCHEMA_VERSION } from '../server/src/db/migrate'
import { seedIfEmpty } from '../server/src/db/seed'
import { createBookCoreRouter } from '../server/src/routes/bookCore'
import { createWorldsRouter } from '../server/src/routes/worlds'
import { parseLengthPolicy } from '../server/src/services/bookCore/contracts'
import { migrateLegacyBookCore } from '../server/src/services/bookCore/legacyMigrate'
import { seedDemoNovel } from '../server/src/services/bookCore/demoSeed'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  seedIfEmpty(db)
  return db
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createBookCoreRouter(db))
  app.use('/api/novels', createWorldsRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}`) } finally { server.close() }
}
const post = (url: string, body: unknown, method = 'POST') =>
  fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const han = (s: string): number => (s.match(/[\u4e00-\u9fff]/g) ?? []).length

describe('v34 迁移与旧数据升级', () => {
  it('迁移幂等且新表/新列存在', () => {
    const db = makeDb()
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(34)
    applyMigrations(db)
    applyMigrations(db)
    expect(getSchemaVersion(db)).toBe(SCHEMA_VERSION)
    for (const t of ['contract_part', 'world_entry', 'world_fact', 'character_relation', 'volume_plan', 'chapter_outline']) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t)).toBeTruthy()
    }
    const cols = (db.prepare('PRAGMA table_info(character)').all() as Array<{ name: string }>).map((c) => c.name)
    for (const c of ['aliases_json', 'role_type', 'appearance', 'personality', 'goal', 'weakness', 'background', 'arc_json', 'voice', 'first_chapter', 'importance', 'tags_json']) {
      expect(cols).toContain(c)
    }
    const chCols = (db.prepare('PRAGMA table_info(chapter)').all() as Array<{ name: string }>).map((c) => c.name)
    expect(chCols).toContain('stage')
    expect(chCols).toContain('stage_history_json')
    db.close()
  })

  it('旧 framing/world/character/volume JSON 升级到新表且幂等', () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration, framing_json) VALUES ('旧书','x',?)").run(
      JSON.stringify({ genre: '悬疑', sellingPoint: '旧卖点', coreSetting: '旧设定', mainline: '旧主线', first30: '旧前30', readerFeeling: '旧感受' })
    ).lastInsertRowid)
    db.prepare("INSERT INTO world (novel_id, manual_json, factions_json, map_json) VALUES (?, ?, ?, ?)").run(
      novelId, JSON.stringify({ 旧规则: '规则内容' }), JSON.stringify([{ name: '旧势力', desc: '势力描述' }]), JSON.stringify({ 旧地点: '地点描述' })
    )
    db.prepare("INSERT INTO character (novel_id, name, profile_json) VALUES (?, '林默', ?)").run(
      novelId, JSON.stringify({ 主角: '修复师', 性格: '冷静', 目标: '查案', 弱点: '失眠', 能力: '物忆' })
    )
    const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, strategy_json) VALUES (?, '第一卷', ?)").run(novelId, JSON.stringify({ theme: '入局', coreConflict: '冲突' })).lastInsertRowid)
    migrateLegacyBookCore(db)
    migrateLegacyBookCore(db)
    const parts = db.prepare('SELECT key, body, state FROM contract_part WHERE novel_id = ?').all(novelId) as Array<{ key: string; body: string; state: string }>
    expect(parts.length).toBeGreaterThanOrEqual(3)
    expect(parts.some((p) => p.body.includes('旧卖点'))).toBe(true)
    expect(parts.every((p) => p.state === 'tentative')).toBe(true)
    const entries = db.prepare('SELECT name, type FROM world_entry WHERE novel_id = ?').all(novelId) as Array<{ name: string; type: string }>
    expect(entries.some((e) => e.name === '旧规则' && e.type === 'setting')).toBe(true)
    expect(entries.some((e) => e.name === '旧势力' && e.type === 'faction')).toBe(true)
    expect(entries.some((e) => e.name === '旧地点' && e.type === 'location')).toBe(true)
    const ch = db.prepare("SELECT role_type, personality, goal, weakness, background FROM character WHERE novel_id = ?").get(novelId) as Record<string, string>
    expect(ch.role_type).toBe('修复师')
    expect(ch.personality).toBe('冷静')
    expect(ch.background).toContain('物忆')
    expect(db.prepare('SELECT sections_json FROM volume_plan WHERE volume_id = ?').get(volId)).toBeTruthy()
    db.close()
  })
})

describe('lengthPolicy 解析', () => {
  it('默认 2000/1800/3200；书级覆写；契约子节解析；非法值回退并给 warning', () => {
    expect(parseLengthPolicy('{}')).toMatchObject({ target: 2000, min: 1800, max: 3200, source: 'default', warnings: [] })
    expect(parseLengthPolicy({ target: 2500, min: 2000, max: 4000 })).toMatchObject({ target: 2500, min: 2000, max: 4000, source: 'novel' })
    const fromContract = parseLengthPolicy({}, '正文\n\n### 章节篇幅\n目标 2200 字，下限 1900 字，上限 3500 字。')
    expect(fromContract).toMatchObject({ target: 2200, min: 1900, max: 3500, source: 'contract' })
    const bad = parseLengthPolicy({ target: -5, min: 3000, max: 'x' })
    expect(bad.target).toBe(2000)
    expect(bad.max).toBe(3200)
    expect(bad.warnings.length).toBeGreaterThan(0)
    expect(bad.min).toBeLessThanOrEqual(bad.target)
  })
})

describe('书核 API 往返', () => {
  it('契约 CRUD/留白 + 世界书条目/事实 + 角色扩展列与关系 + 卷纲/细纲 + 篇幅 + 完本/取消', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES (?, ?)").run('测试书', 'x').lastInsertRowid)
    db.prepare('INSERT INTO world (novel_id) VALUES (?)').run(novelId)
    const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
    const chapterId = Number(db.prepare("INSERT INTO chapter (novel_id, volume_id, title, status) VALUES (?, ?, '第1章', 'planned')").run(novelId, volId).lastInsertRowid)
    await withServer(db, async (base) => {
      const c0 = await (await fetch(`${base}/api/novels/${novelId}/contracts`)).json() as { parts: Array<{ key: string; state: string }>; readiness: { blank: number } }
      expect(c0.parts).toHaveLength(6)
      expect(c0.readiness.blank).toBe(6)
      const put = await post(`${base}/api/novels/${novelId}/contracts/core_appeal`, { body: '核心卖点', state: 'confirmed' }, 'PUT')
      expect(put.status).toBe(200)
      const putBlank = await post(`${base}/api/novels/${novelId}/contracts/taboos`, { body: '', state: 'blank' }, 'PUT')
      expect(((await putBlank.json()) as { part: { state: string } }).part.state).toBe('blank')

      const e1 = await post(`${base}/api/novels/${novelId}/worldbook/entries`, { name: '物忆', type: 'rule', aliases: ['器物记忆'], description: '读取旧物记忆' })
      expect(e1.status).toBe(201)
      const entry = ((await e1.json()) as { entry: { id: number; aliases: string[] } }).entry
      expect(entry.aliases).toEqual(['器物记忆'])
      const fact = await post(`${base}/api/novels/${novelId}/worldbook/facts`, { entryId: entry.id, chapterId, fact: '铜片刻丙辰', evidenceQuote: '丙辰' })
      expect(fact.status).toBe(201)
      const facts = await (await fetch(`${base}/api/novels/${novelId}/worldbook/facts?entryId=${entry.id}`)).json() as { facts: unknown[] }
      expect(facts.facts).toHaveLength(1)
      expect((await fetch(`${base}/api/novels/${novelId}/worldbook/entries/${entry.id}`, { method: 'DELETE' })).status).toBe(409)

      const ca = await post(`${base}/api/novels/${novelId}/characters`, { name: '林默', roleType: '主角', personality: '冷静', goal: '查案', weakness: '失眠', background: '修复师', voice: '简短', aliases: ['小林'], tags: ['主角'], status: 'roster' })
      expect(ca.status).toBe(201)
      const cb = await post(`${base}/api/novels/${novelId}/characters`, { name: '老陈', roleType: '配角', status: 'roster' })
      const cid = ((await ca.json()) as { id: number }).id
      const cid2 = ((await cb.json()) as { id: number }).id
      const patched = await post(`${base}/api/novels/${novelId}/characters/${cid}`, { appearance: '清瘦', arc: [{ chapter: 1, note: '入局' }] }, 'PATCH')
      expect(((await patched.json()) as { character: { appearance: string } }).character.appearance).toBe('清瘦')
      const rel = await post(`${base}/api/novels/${novelId}/character-relations`, { fromId: cid, toId: cid2, relation: '亦师亦友', note: '陈叔', sinceChapter: 1 })
      expect(rel.status).toBe(201)
      const relList = await (await fetch(`${base}/api/novels/${novelId}/character-relations`)).json() as { relations: Array<{ fromName: string; toName: string }> }
      expect(relList.relations[0]).toMatchObject({ fromName: '林默', toName: '老陈' })

      const vp = await post(`${base}/api/novels/${novelId}/volumes/${volId}/plan`, { sections: { narrativeStructure: '入局', payoff: '兑现' }, timeline: [{ chapter: 1, event: '委托' }], state: 'confirmed' }, 'PUT')
      expect(((await vp.json()) as { plan: { sections: Record<string, string>; version: number } }).plan.sections.narrativeStructure).toBe('入局')
      const ol = await post(`${base}/api/novels/${novelId}/chapters/${chapterId}/outline`, { locator: { chapterFunction: '入局' }, units: [{ goal: '接单', action: '触碰盒盖' }], state: 'confirmed' }, 'PUT')
      expect(((await ol.json()) as { outline: { units: Array<{ goal: string }> } }).outline.units[0].goal).toBe('接单')

      const lpBad = await post(`${base}/api/novels/${novelId}/length-policy`, { target: 1000, min: 1200 }, 'PUT')
      expect(lpBad.status).toBe(400)
      const lpOk = await post(`${base}/api/novels/${novelId}/length-policy`, { target: 2200, min: 1900, max: 3500 }, 'PUT')
      expect(((await lpOk.json()) as { policy: { target: number } }).policy.target).toBe(2200)

      const done = await post(`${base}/api/novels/${novelId}/complete`, {})
      expect(((await done.json()) as { done: boolean; status: string })).toMatchObject({ done: true, status: 'done' })
      const un = await post(`${base}/api/novels/${novelId}/uncomplete`, {})
      expect(((await un.json()) as { done: boolean; status: string })).toMatchObject({ done: false, status: 'draft' })
    })
    db.close()
  })
})

describe('演示书 seed 断言', () => {
  it('6 部契约有值、≥5 世界书条目、≥5 完整角色、3 章每章 ≥1800 汉字、伏笔不重复', () => {
    const db = makeDb()
    const { novelId } = seedDemoNovel(db)
    const parts = db.prepare('SELECT key, body FROM contract_part WHERE novel_id = ?').all(novelId) as Array<{ key: string; body: string }>
    expect(parts).toHaveLength(6)
    expect(parts.every((p) => p.body.trim().length > 20)).toBe(true)
    const entries = db.prepare('SELECT COUNT(*) AS c FROM world_entry WHERE novel_id = ?').get(novelId) as { c: number }
    expect(entries.c).toBeGreaterThanOrEqual(5)
    const chars = db.prepare('SELECT * FROM character WHERE novel_id = ?').all(novelId) as Array<Record<string, unknown>>
    expect(chars.length).toBeGreaterThanOrEqual(5)
    for (const c of chars) {
      expect(String(c.role_type ?? '')).not.toBe('')
      expect(String(c.personality ?? '')).not.toBe('')
      expect(String(c.goal ?? '')).not.toBe('')
      expect(String(c.background ?? '')).not.toBe('')
    }
    const chapters = db.prepare('SELECT title, content FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ title: string; content: string }>
    expect(chapters).toHaveLength(3)
    for (const ch of chapters) expect(han(ch.content)).toBeGreaterThanOrEqual(1800)
    const fs = db.prepare('SELECT content FROM foreshadow WHERE novel_id = ?').all(novelId) as Array<{ content: string }>
    expect(new Set(fs.map((f) => f.content)).size).toBe(fs.length)
    const plans = db.prepare('SELECT COUNT(*) AS c FROM volume_plan WHERE volume_id IN (SELECT id FROM volume WHERE novel_id = ?)').get(novelId) as { c: number }
    expect(plans.c).toBe(1)
    const outlines = db.prepare('SELECT COUNT(*) AS c FROM chapter_outline WHERE chapter_id IN (SELECT id FROM chapter WHERE novel_id = ?)').get(novelId) as { c: number }
    expect(outlines.c).toBe(3)
    expect(db.prepare('SELECT COUNT(*) AS c FROM character_relation WHERE novel_id = ?').get(novelId)).toMatchObject({ c: 5 })
    db.close()
  })
})
