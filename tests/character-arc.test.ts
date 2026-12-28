// 战役七（D176）：角色分级/弧光阶段 + 关系演变阶段 + 体检缺项
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import {
  createCharacter, patchCharacter, createRelation, patchRelation, listCharacters, listRelations,
  CHARACTER_TIERS, ARC_STAGES
} from '../server/src/services/bookCore/characters'

function makeDb(): { db: DatabaseSync; novelId: number } {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  const novelId = Number(db.prepare("INSERT INTO novel (title) VALUES ('弧光书')").run().lastInsertRowid)
  return { db, novelId }
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use('/api/novels', createConsistencyRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}

describe('角色分级 / 弧光阶段 / 关系演变阶段', () => {
  it('枚举自定：3 档分级、5 个弧光阶段；创建与局部更新保留未改字段，非法值回退旧值', () => {
    expect(CHARACTER_TIERS.length).toBe(3)
    expect(ARC_STAGES.length).toBe(5)
    const { db, novelId } = makeDb()
    const a = createCharacter(db, novelId, { name: '林默', tier: 'main', arcStage: 'start', arcStageNote: '只想守住铺子' })
    expect(a.tier).toBe('main')
    expect(a.arcStage).toBe('start')
    expect(a.arcStageNote).toBe('只想守住铺子')
    const b = patchCharacter(db, novelId, a.id, { arcStage: 'low', arcStageNote: '失去记忆' })
    expect(b.arcStage).toBe('low')
    expect(b.tier).toBe('main')
    const c = patchCharacter(db, novelId, a.id, { tier: 'not-a-tier', arcStage: 'start' })
    expect(c.tier).toBe('main')
    expect(listCharacters(db, novelId)[0].arcStage).toBe('start')
    db.close()
  })

  it('关系阶段七字段：创建与 patch 局部更新；未知关系 404', () => {
    const { db, novelId } = makeDb()
    const a = createCharacter(db, novelId, { name: '林默', tier: 'main', arcStage: 'start' })
    const b = createCharacter(db, novelId, { name: '苏晚', tier: 'core', arcStage: 'changing' })
    const rel = createRelation(db, novelId, {
      fromId: a.id, toId: b.id, relation: '委托人', note: '楠木盒',
      surface: '委托关系', truth: '互相试探', trigger: '铜片', gainLoss: '林默损记忆', afterChange: '信任加深', evidenceLevel: '原文明确', knowledgeState: '双方都知道'
    })
    expect(rel.surface).toBe('委托关系')
    expect(rel.truth).toBe('互相试探')
    expect(rel.knowledgeState).toBe('双方都知道')
    const upd = patchRelation(db, novelId, rel.id, { truth: '并肩合作', evidenceLevel: '间接' })
    expect(upd.truth).toBe('并肩合作')
    expect(upd.surface).toBe('委托关系')
    expect(listRelations(db, novelId).length).toBe(1)
    expect(() => patchRelation(db, novelId, 9999, { truth: 'x' })).toThrow()
    db.close()
  })

  it('路由 GET /character-stages：输出分级/弧光/关系阶段与缺项 issues', async () => {
    const { db, novelId } = makeDb()
    const a = createCharacter(db, novelId, { name: '未分级甲' })
    const b = createCharacter(db, novelId, { name: '主角乙', tier: 'main' })
    createRelation(db, novelId, { fromId: a.id, toId: b.id, relation: '对手', note: '' })
    await withServer(db, async (base) => {
      const res = await fetch(`${base}/${novelId}/character-stages`)
      expect(res.status).toBe(200)
      const body = await res.json() as { characters: Array<{ name: string; tierLabel: string }>; issues: Array<{ code: string }>; labels: { tiers: Record<string, string> } }
      expect(body.characters.length).toBe(2)
      expect(body.characters.find((c) => c.name === '主角乙')?.tierLabel).toBe('主角')
      const codes = body.issues.map((i) => i.code)
      expect(codes).toEqual(expect.arrayContaining(['CHARACTER_TIER_MISSING', 'ARC_STAGE_MISSING', 'RELATION_STAGE_MISSING']))
      expect(body.labels.tiers.main).toBe('主角')
    })
    db.close()
  })
})
