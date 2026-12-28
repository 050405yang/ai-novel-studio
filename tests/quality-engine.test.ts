// 质检引擎（quality/engine）：AI 味分项评分 + 章节体检 + API/面板数据
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createConsistencyRouter } from '../server/src/routes/consistency'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import { hanCount, scanNoAi, checkQuality, analyzeQuality, summarizeQuality } from '../server/src/services/consistency/quality/engine'
import { analyzeNovelQuality } from '../server/src/services/consistency/novelQuality'

describe('quality/engine（AI 味分项 + 章节体检）', () => {
  it('hanCount 仅汉字；scanNoAi 分项打分：套话/四字/情绪套话/排比命中，干净文本低分', () => {
    expect(hanCount('abc 你好！123')).toBe(2)

    const cliche = '他心中五味杂陈，不由自主地倒吸一口凉气，眼中闪过一丝惊讶，瞳孔骤缩，嘴角勾起一抹冷笑。'
    const bad = scanNoAi(cliche)
    expect(bad.score).toBeGreaterThan(0)
    const keys = bad.dims.filter((d) => d.points > 0).map((d) => d.key)
    expect(keys).toContain('emotionLabel')
    expect(keys).toContain('clicheFourChar')
    expect(['清', '轻', '中', '重']).toContain(bad.level)

    const clean = analyzeQuality('雨下了一夜。\n\n林昭把窗推开一条缝，冷风钻进来。\n\n「走吧。」他说。')
    expect(clean.noai.score).toBeLessThan(bad.score)
    expect(typeof summarizeQuality(clean)).toBe('string')
  })

  it('checkQuality：字数不足/过长、对话不足、长段、长句、重复、章末钩子弱', () => {
    const short = checkQuality('太短了。')
    expect(short.issues.some((i) => i.code === 'chars-low')).toBe(true)
    expect(short.issues.some((i) => i.code === 'hook-weak')).toBe(true)

    const para = '这是很长的一段没有任何对话的叙述用于触发长段长句与重复检测'.repeat(12) + '。'
    const body = Array.from({ length: 120 }, () => para).join('\n')
    const r = checkQuality(body)
    expect(r.issues.some((i) => i.code === 'chars-high')).toBe(true)
    expect(r.issues.some((i) => i.code === 'dialogue-low')).toBe(true)
    expect(r.issues.some((i) => i.code === 'repeat')).toBe(true)
    expect(r.issues.some((i) => i.code === 'para-long')).toBe(true)
    expect(r.issues.some((i) => i.code === 'sentence-long')).toBe(true)

    const goodTail = '林昭推开门。\n\n门外站着一个不该出现的人。\n\n他握紧了刀：「你怎么会在这里？」'
    expect(checkQuality(goodTail).issues.some((i) => i.code === 'hook-weak')).toBe(false)
  })
})

describe('novelQuality + API', () => {
  it('analyzeNovelQuality 按章输出；GET /consistency/quality?chapter=1 200；404', async () => {
    const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
    applyMigrations(db)
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '质检测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    ins.run(novelId, volId, '第1章', '林昭心中五味杂陈，不由自主地后退了一步。\n\n「你是谁？」他低声问。')
    ins.run(novelId, volId, '第2章', '他笑了。')

    const rep = analyzeNovelQuality(db, novelId)
    expect(rep.checkedChapters).toBe(2)
    expect(rep.chapters[0].noai.score).toBeGreaterThan(0)
    expect(rep.report).toContain('AI 味/章节体检')

    const one = analyzeNovelQuality(db, novelId, { chapter: 2 })
    expect(one.chapters.length).toBe(1)

    const app = express()
    app.use(express.json({ limit: '10mb' }))
    app.use('/api/novels', createConsistencyRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/consistency/quality?chapter=1`)
      expect(r.status).toBe(200)
      const b = (await r.json()) as any
      expect(b.ok).toBe(true)
      expect(b.chapters.length).toBe(1)
      expect(Array.isArray(b.chapters[0].noai.dims)).toBe(true)
      expect((await fetch(`http://127.0.0.1:${port}/api/novels/99999/consistency/quality`)).status).toBe(404)
    } finally {
      server.close()
    }
    db.close()
  })
})

describe('战役八（D177）：句式级去 AI 模式（quality/issues 联动）', () => {
  it('scanAiPatterns 按章聚集升级并可落 ANTI_AI_PATTERN finding', async () => {
    const { scanAiPatterns } = await import('../server/src/services/consistency/antiAi')
    const r = scanAiPatterns('这不是风，而是刀。这不是雨，而是箭。这不是夜，而是幕。')
    expect(r.total).toBeGreaterThanOrEqual(3)
    expect(r.escalated).toBe(true)
  })
})
