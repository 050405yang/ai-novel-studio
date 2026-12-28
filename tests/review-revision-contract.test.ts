// 战役六（D175）：按段修稿合同（段编号/动作/skipped/作者总体指导/保真/70-130%/乐观锁/路由）
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createReviewRouter } from '../server/src/routes/review'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import {
  applyRevisionContract, normalizeRevisionContract, previewRevisionContract, splitDraftUnits
} from '../server/src/services/review/revisionContract'
import { hashContent } from '../server/src/services/review/identity'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}
function seedChapter(db: DatabaseSync, content: string): { novelId: number; chapterId: number } {
  const novelId = Number(db.prepare("INSERT INTO novel (title, inspiration) VALUES ('修稿书','x')").run().lastInsertRowid)
  const volId = Number(db.prepare("INSERT INTO volume (novel_id, title, order_index) VALUES (?, '第一卷', 0)").run(novelId).lastInsertRowid)
  const chapterId = Number(db.prepare(
    "INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status, stage, word_count) VALUES (?, ?, '第一章', '', '{}', ?, 'written', 'drafted', 0)"
  ).run(novelId, volId, content).lastInsertRowid)
  db.prepare("INSERT INTO character (novel_id, name) VALUES (?, '林默')").run(novelId)
  return { novelId, chapterId }
}
async function withServer(db: DatabaseSync, fn: (base: string) => Promise<void>): Promise<void> {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  app.use('/api/novels', createReviewRouter(db))
  app.use(apiErrorMiddleware)
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
  const { port } = server.address() as { port: number }
  try { await fn(`http://127.0.0.1:${port}/api/novels`) } finally { server.close() }
}

describe('按段修稿合同', () => {
  it('段落编号按空行确定性切分，保留原文索引', () => {
    const units = splitDraftUnits('第一段。\n\n第二段。\n\n第三段。')
    expect(units.map((u) => [u.index, u.text])).toEqual([[1, '第一段。'], [2, '第二段。'], [3, '第三段。']])
    expect(units[1].start).toBe(6)
    expect(units[1].end).toBe(10)
  })

  it('校验：作者总体指导不可 skipped；skipped 必须带理由或证据；动作/目标非法被拒', () => {
    const a = normalizeRevisionContract({ authorGuidance: { text: '冲突提前', skipped: true }, instructions: [] })
    expect(a.shapeErrors.some((e) => e.code === 'AUTHOR_GUIDANCE_SKIPPED')).toBe(true)
    const b = normalizeRevisionContract({
      authorGuidance: '冲突提前',
      instructions: [{ target: 1, action: 'replace', text: '新段', skipped: true }]
    })
    expect(b.shapeErrors.some((e) => e.code === 'SKIP_REASON_REQUIRED')).toBe(true)
    const c = normalizeRevisionContract({
      authorGuidance: '冲突提前',
      instructions: [
        { target: 1, action: 'replace', text: '新段', skipped: true, reason: '与第2段重复' },
        { target: 2, action: 'insert_after', text: '补一句', skipped: true, evidence: '第2段原文' }
      ]
    })
    expect(c.shapeErrors).toEqual([])
    const d = normalizeRevisionContract({
      authorGuidance: '冲突提前',
      instructions: [{ target: 1, action: 'bogus', text: 'x' }, { target: '[0]', action: 'replace', text: 'x' }]
    })
    expect(d.shapeErrors.map((e) => e.code)).toEqual(expect.arrayContaining(['INVALID_ACTION', 'INVALID_TARGET']))
    const e = normalizeRevisionContract({
      authorGuidance: '冲突提前',
      instructions: [{ target: 1, kind: 'author_guidance', action: 'replace', text: 'x', skipped: true, reason: '不想改' }]
    })
    expect(e.shapeErrors.some((x) => x.code === 'AUTHOR_GUIDANCE_SKIPPED')).toBe(true)
  })

  it('预览：只改指定段，未指定段逐字保留；skipped 段保留原文并记录理由', () => {
    const content = '林默推开门，雨声灌进来。\n\n门外站着一个人，手里拿着3枚铜钱。\n\n他没有说话，只是把信递了过来。'
    const p = previewRevisionContract(content, {
      authorGuidance: '把开篇冲突提前',
      instructions: [
        { target: '[1]', action: 'replace', text: '林默一把推开门，雨声灌了进来。', linked: ['ch-1-abc'], reason: '开篇动作更直接' },
        { target: 3, action: 'replace', text: '不应改这段', skipped: true, reason: '暂缓，等作者确认' }
      ]
    })
    expect(p.ok).toBe(true)
    expect(p.changed).toBe(true)
    expect(p.after).toBe('林默一把推开门，雨声灌了进来。\n\n门外站着一个人，手里拿着3枚铜钱。\n\n他没有说话，只是把信递了过来。')
    expect(p.after).toContain('门外站着一个人，手里拿着3枚铜钱。')
    expect(p.skipped).toEqual([{ target: 3, reason: '暂缓，等作者确认' }])
    expect(p.fidelity.ok).toBe(true)
    expect(p.length.inRange).toBe(true)
    expect(p.applied).toEqual([{ target: 1, action: 'replace', text: '林默一把推开门，雨声灌了进来。' }])
  })

  it('insert_after / delete：未指定段保持，删除段消失，插入段紧跟在目标段后', () => {
    const nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
    const content = nums.map((n) => `第${n}段内容。`).join('\n\n')
    const p = previewRevisionContract(content, {
      authorGuidance: '删掉冗余段并补一笔',
      instructions: [
        { target: 2, action: 'delete', reason: '重复解释' },
        { target: 4, action: 'insert_after', text: '他忽然停住脚步。', reason: '补动作' }
      ]
    })
    expect(p.ok).toBe(true)
    expect(p.after).not.toContain('第二段内容。')
    expect(p.after).toContain('第四段内容。\n\n他忽然停住脚步。\n\n第五段内容。')
    expect(p.after).toContain('第一段内容。')
    expect(p.after).toContain('第十段内容。')
  })

  it('长度越界（<70% 或 >130%）阻断并给 length_out_of_range；确认后可放行', () => {
    const db = makeDb()
    const content = '林默推开门，雨声灌进来。\n\n门外站着一个人，手里拿着3枚铜钱。'
    const { novelId, chapterId } = seedChapter(db, content)
    const contract = { authorGuidance: '压缩', instructions: [{ target: 1, action: 'replace', text: '林默。' }] }
    const p = previewRevisionContract(content, contract)
    expect(p.ok).toBe(false)
    expect(p.errors.some((e) => e.code === 'length_out_of_range')).toBe(true)
    expect(() => applyRevisionContract(db, novelId, chapterId, { contract })).toThrow(/长度比/)
    try {
      applyRevisionContract(db, novelId, chapterId, { contract })
    } catch (e) {
      expect((e as { code?: string }).code).toBe('REVISION_CONTRACT_INVALID')
    }
    const applied = applyRevisionContract(db, novelId, chapterId, { contract, confirmLength: true })
    expect(applied.ok).toBe(true)
    expect(applied.changed).toBe(true)
    db.close()
  })

  it('保真：专名/引号内容/数字被改 → fidelity_lost 阻断', () => {
    const content = '林默拿着3枚铜钱，说：“这钱不对。”\n\n第二段保持不变。'
    const p = previewRevisionContract(content, {
      authorGuidance: '改写第一段',
      instructions: [{ target: 1, action: 'replace', text: '他拿着五枚铜钱，说：“这钱没问题。”' }]
    }, [{ name: '林默' }])
    expect(p.ok).toBe(false)
    expect(p.errors.some((e) => e.code === 'fidelity_lost')).toBe(true)
    expect(p.fidelity.missingNames).toContain('林默')
    expect(p.fidelity.changedNumbers.length).toBeGreaterThan(0)
    expect(p.fidelity.missingQuotes.length).toBeGreaterThan(0)
  })

  it('应用：乐观锁冲突 409；成功只改指定段、生成版本、写回正文与字数', () => {
    const db = makeDb()
    const content = '林默推开门，雨声灌进来。\n\n门外站着一个人，手里拿着3枚铜钱。'
    const { novelId, chapterId } = seedChapter(db, content)
    const contract = { authorGuidance: '动作提前', instructions: [{ target: 1, action: 'replace', text: '林默一把推开门，雨声灌了进来。', reason: '开篇更利落' }] }
    try {
      applyRevisionContract(db, novelId, chapterId, { contract, expectedContentHash: 'wrong-hash' })
    } catch (e) {
      expect((e as { status?: number }).status).toBe(409)
      expect((e as { code?: string }).code).toBe('CHAPTER_CONTENT_CONFLICT')
    }
    const r = applyRevisionContract(db, novelId, chapterId, { contract, expectedContentHash: hashContent(content) })
    expect(r.ok).toBe(true)
    expect(r.changed).toBe(true)
    expect(r.versionId).toBeGreaterThan(0)
    expect(r.content).toBe('林默一把推开门，雨声灌了进来。\n\n门外站着一个人，手里拿着3枚铜钱。')
    const row = db.prepare('SELECT content, word_count FROM chapter WHERE id = ?').get(chapterId) as { content: string; word_count: number }
    expect(row.content).toBe(r.content)
    expect(row.word_count).toBe(r.wordCount)
    const ver = db.prepare('SELECT COUNT(*) AS c FROM chapter_version WHERE chapter_id = ?').get(chapterId) as { c: number }
    expect(ver.c).toBeGreaterThanOrEqual(1)
    db.close()
  })

  it('路由：preview 200；apply 冲突 409 带 code；合同非法 400 带 details', async () => {
    const db = makeDb()
    const content = '林默推开门，雨声灌进来。\n\n门外站着一个人，手里拿着3枚铜钱。'
    const { novelId, chapterId } = seedChapter(db, content)
    await withServer(db, async (base) => {
      const preview = await fetch(`${base}/${novelId}/chapters/${chapterId}/revision/preview`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract: { authorGuidance: '动作提前', instructions: [{ target: 1, action: 'replace', text: '林默一把推开门，雨声灌了进来。' }] } })
      })
      expect(preview.status).toBe(200)
      const pb = await preview.json() as { ok: boolean; contentHash: string; units: unknown[]; diff: { lines: unknown[] } }
      expect(pb.ok).toBe(true)
      expect(pb.contentHash).toBe(hashContent(content))
      expect(pb.units.length).toBe(2)
      expect(pb.diff.lines.length).toBeGreaterThan(0)
      const conflict = await fetch(`${base}/${novelId}/chapters/${chapterId}/revision/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract: { authorGuidance: 'x', instructions: [{ target: 1, action: 'replace', text: '林默一把推开门，雨声灌了进来。' }] }, expectedContentHash: 'bad' })
      })
      expect(conflict.status).toBe(409)
      expect((await conflict.json() as { code: string }).code).toBe('CHAPTER_CONTENT_CONFLICT')
      const invalid = await fetch(`${base}/${novelId}/chapters/${chapterId}/revision/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract: { authorGuidance: 'x', instructions: [{ target: 1, action: 'replace', text: 'x', skipped: true }] } })
      })
      expect(invalid.status).toBe(400)
      const ib = await invalid.json() as { code: string; details: Array<{ code: string }> }
      expect(ib.code).toBe('REVISION_CONTRACT_INVALID')
      expect(ib.details.some((e) => e.code === 'SKIP_REASON_REQUIRED')).toBe(true)
      const ok = await fetch(`${base}/${novelId}/chapters/${chapterId}/revision/apply`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contract: { authorGuidance: '动作提前', instructions: [{ target: 1, action: 'replace', text: '林默一把推开门，雨声灌了进来。' }] }, expectedContentHash: pb.contentHash })
      })
      expect(ok.status).toBe(200)
      const ob = await ok.json() as { ok: boolean; changed: boolean; content: string }
      expect(ob.ok).toBe(true)
      expect(ob.changed).toBe(true)
      expect(ob.content).toContain('门外站着一个人，手里拿着3枚铜钱。')
    })
    db.close()
  })
})
