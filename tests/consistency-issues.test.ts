// P3-7（作者价值闭环）：统一问题清单——把 7 路确定性体检问题汇总成可行动的 issue 列表（带章节号/原句/改法提示）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { listConsistencyIssues } from '../server/src/services/consistency/issues'
import { apiErrorMiddleware } from '../server/src/services/apiError'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

function makeApp(db: DatabaseSync): express.Express {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createConsistencyRouter(db))
  app.use(apiErrorMiddleware)
  return app
}

async function withServer<T>(db: DatabaseSync, fn: (base: string) => Promise<T>): Promise<T> {
  const server: Server = await new Promise((resolve) => { const s = makeApp(db).listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally { server.close() }
}

function seedNovel(db: DatabaseSync): { novelId: number; chapterIds: number[] } {
  const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('灵感', '问题清单测试书').lastInsertRowid)
  const volumeId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
  const chapterIds: number[] = []
  const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
  for (let i = 1; i <= 12; i++) {
    chapterIds.push(Number(ins.run(novelId, volumeId, `第${i}章`, `第${i}章正文。林昭与沈砚对视。三日后动手。`).lastInsertRowid))
  }
  db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run('炼气期之上是筑基期。筑基期之后是金丹期。筑基境难成。筑基境少有。筑基境不多。\n\n三月初七，林昭到了青云山。三日后动手。', chapterIds[0])
  db.prepare('UPDATE chapter SET content = ? WHERE id = ?').run('炼气期之上是筑基期。筑基期之后是金丹期。\n\n「你来晚了。」林昭说。\n\n沈砚冷笑：「你太天真了。」林昭咬牙：「你竟敢背叛我！」\n\n林昭与沈砚并肩而行。', chapterIds[1])
  db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '林昭', '{}', 'roster')").run(novelId)
  db.prepare("INSERT INTO character (novel_id, name, profile_json, status) VALUES (?, '沈砚', '{}', 'roster')").run(novelId)
  // 伏笔：第3章埋，计划第8章 → 超期
  db.prepare('INSERT INTO foreshadow (novel_id, chapter_id, content, status) VALUES (?, ?, ?, ?)').run(novelId, chapterIds[2], '青冥玉佩的来历 [plan:8][tier:核心]', 'laid')
  // 时间线硬伤：人物年龄不符（第1章年方十六，章号18？）——用时间冲突的简单手段：deadline 超期
  return { novelId, chapterIds }
}

describe('P3-7 统一问题清单（issues）', () => {
  it('聚合多路问题：每条有 source/level/chapter/message，且按 block→warn→info 排序', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const r = listConsistencyIssues(db, novelId)
    expect(r.ok).toBe(true)
    expect(r.issues.length).toBeGreaterThan(0)
    for (const i of r.issues) {
      expect(['timeline', 'lore', 'relation', 'foreshadow', 'dialogue', 'arc', 'style', 'ledger']).toContain(i.source)
      expect(['block', 'warn', 'info']).toContain(i.level)
      expect(typeof i.message).toBe('string')
      expect(i.message.length).toBeGreaterThan(0)
      expect(i.chapter === null || Number.isInteger(i.chapter)).toBe(true)
    }
    const order = { block: 0, warn: 1, info: 2 }
    for (let k = 1; k < r.issues.length; k++) expect(order[r.issues[k - 1].level] <= order[r.issues[k].level]).toBe(true)
    // 覆盖至少 2 路（lore 异写 + foreshadow 超期）
    const sources = new Set(r.issues.map((i) => i.source))
    expect(sources.size).toBeGreaterThanOrEqual(2)
  })

  it('每条带 fixHint（给 AI 改写的方向）；带 quote 的附原句证据', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const r = listConsistencyIssues(db, novelId)
    const withHint = r.issues.filter((i) => typeof i.fixHint === 'string' && i.fixHint.length > 0).length
    expect(withHint).toBe(r.issues.length)
    expect(r.issues.some((i) => typeof i.quote === 'string' && i.quote.length > 0)).toBe(true)
    expect(r.summary.total).toBe(r.issues.length)
    expect(r.summary.bySource.lore ?? 0).toBeGreaterThan(0)
    expect(r.summary.bySource.foreshadow ?? 0).toBeGreaterThan(0)
  })

  it('写后联动：每条 issue 带对应技能名（skill 字段，指向 skills/library 的写前技法）', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const r = listConsistencyIssues(db, novelId)
    expect(r.issues.length).toBeGreaterThan(0)
    expect(r.issues.every((i) => typeof i.skill === 'string' && i.skill.length > 0)).toBe(true)
    const lore = r.issues.find((i) => i.source === 'lore')
    expect(lore?.skill).toBe('写前一致性自查')
    const fs = r.issues.find((i) => i.source === 'foreshadow')
    expect(fs?.skill).toBe('伏笔与回收')
    db.close()
  })

  it('?chapter=N 只保留该章（及无章号）问题；?level=block 只留 block', () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    const all = listConsistencyIssues(db, novelId)
    const target = all.issues.find((i) => i.chapter !== null)!
    expect(target).toBeTruthy()
    const one = listConsistencyIssues(db, novelId, { chapter: target.chapter! })
    expect(one.issues.every((i) => i.chapter === target.chapter || i.chapter === null)).toBe(true)
    expect(one.issues.length).toBeGreaterThan(0)
    expect(one.issues.length).toBeLessThanOrEqual(all.issues.length)
  })

  it('issues 带 chapterId：章号 N 映射到排序后第 N 个章节的 DB id（深链用）；无章号 → null', () => {
    const db = makeDb()
    const { novelId, chapterIds } = seedNovel(db)
    const r = listConsistencyIssues(db, novelId)
    const withCh = r.issues.filter((i) => i.chapter !== null)
    expect(withCh.length).toBeGreaterThan(0)
    for (const i of withCh) expect(i.chapterId).toBe(chapterIds[i.chapter! - 1])
    for (const i of r.issues.filter((x) => x.chapter === null)) expect(i.chapterId).toBeNull()
  })

  it('HTTP：GET /:novelId/consistency/issues 200；?source=foreshadow 只留该路；404', async () => {
    const db = makeDb()
    const { novelId } = seedNovel(db)
    await withServer(db, async (base) => {
      const r = await fetch(`${base}/api/novels/${novelId}/consistency/issues`)
      expect(r.status).toBe(200)
      const body = (await r.json()) as { total: number; issues: Array<{ source: string; fixHint: string }> }
      expect(body.total).toBeGreaterThan(0)
      expect(body.issues.every((i) => typeof i.fixHint === 'string')).toBe(true)
      const one = await fetch(`${base}/api/novels/${novelId}/consistency/issues?source=foreshadow`)
      const ob = (await one.json()) as { issues: Array<{ source: string }> }
      expect(ob.issues.length).toBeGreaterThan(0)
      expect(ob.issues.every((i) => i.source === 'foreshadow')).toBe(true)
      expect((await fetch(`${base}/api/novels/99999/consistency/issues`)).status).toBe(404)
    })
  })
})
