// 确定性拆书（craft/deconstruct + craft/text）：场景切分 / 五门骨架 / 台词与文风指纹 / 路由
import { describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { createCraftRouter } from '../server/src/routes/craft'
import { apiErrorMiddleware } from '../server/src/services/apiError'
import {
  extractQuotes, attributeSpeakers, charCount, splitParagraphs, splitSentences, isSeparatorLine,
} from '../server/src/services/craft/text'
import {
  segmentScenes, mapBeats, deconstructText, deconstructNovel, summarizeDeconstruction,
} from '../server/src/services/craft/deconstruct'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

describe('craft/text（中文文本底座）', () => {
  it('charCount 非空白计数 / splitSentences 闭合引号归前句 / splitParagraphs 空行优先 / 分隔符行', () => {
    expect(charCount(' 你好\n世界 ')).toBe(4)
    const sents = splitSentences('\u300c\u4f60\u597d\u3002\u300d\u4ed6\u7b11\u4e86\u3002')
    expect(sents.length).toBe(2)
    expect(sents[0].text).toBe('\u300c\u4f60\u597d\u3002')
    expect(splitParagraphs('\u4e00\u6bb5\n\n\u4e8c\u6bb5').length).toBe(2)
    expect(isSeparatorLine('***')).toBe(true)
    expect(isSeparatorLine('\u6b63\u6587')).toBe(false)
  })

  it('extractQuotes 支持嵌套引号；attributeSpeakers 识别「X说/道」前缀与后置', () => {
    const text = '\u6797\u662d\u8bf4\uff1a\u300c\u4f60\u597d\uff0c\u300c\u5c0f\u5f1f\u300d\u3002\u300d\u6c88\u781a\u7b11\u9053\u3002'
    const qs = extractQuotes(text)
    expect(qs.length).toBe(1)
    expect(qs[0].inner).toContain('\u5c0f\u5f1f')
    const attr = attributeSpeakers(text, qs)
    expect(attr[0].speaker).toBe('\u6797\u662d')

    const post = '\u300c\u8d70\u5427\u3002\u300d\u6797\u662d\u8bf4\u9053\u3002'
    const pq = extractQuotes(post)
    expect(attributeSpeakers(post, pq)[0].speaker).toBe('\u6797\u662d')
  })
})

describe('craft/deconstruct（拆书）', () => {
  it('segmentScenes：分隔符 *** 是硬边界不合并；时间词起句切新场', () => {
    const a = '\u524d\u4e00\u6bb5\u3002'.repeat(3)
    const b = '\u540e\u4e00\u6bb5\u3002'.repeat(3)
    const text = `${a}\n***\n${b}`
    const scenes = segmentScenes(text, { minSceneChars: 9999 })
    expect(scenes.length).toBe(2)
    expect(scenes[0].text).not.toContain('***')
    expect(scenes[1].hard).toBe(true)

    const timed = `${'\u4ed6\u8d70\u8fdb\u623f\u95f4\u3002'.repeat(10)}\n\u7fcc\u65e5\uff0c\u5929\u4eae\u4e86\u3002${'\u4ed6\u8d77\u5e8a\u3002'.repeat(5)}`
    const ts = segmentScenes(timed, { minSceneChars: 10 })
    expect(ts.length).toBe(2)
  })

  it('mapBeats：五门单调不倒序，峰值门在峰场景', () => {
    const tensions = [0.2, 0.3, 0.9, 0.4, 0.5]
    const beats = mapBeats(tensions)
    expect(beats.length).toBe(5)
    for (let i = 1; i < beats.length; i++) expect(beats[i].sceneIndex).toBeGreaterThanOrEqual(beats[i - 1].sceneIndex)
    expect(beats[3].sceneIndex).toBe(2)
    expect(beats[4].sceneIndex).toBe(4)
    expect(beats[0].sceneIndex).toBe(0)
  })

  it('deconstructText：样本太短返回 ok=false；正常文本产出场景/五门/台词/文风', () => {
    const short = deconstructText('\u592a\u77ed\u4e86')
    expect(short.ok).toBe(false)
    expect(short.reason).toContain('200')

    const para = '\u6797\u662d\u8bf4\u9053\uff1a\u300c\u6eda\uff01\u300d\u8840\u6e85\u4e86\u4e00\u5730\u3002\u6c88\u781a\u7ad9\u5728\u4e00\u65c1\u3002'
    const text = Array.from({ length: 30 }, () => para).join('\n\n')
    const d = deconstructText(text)
    expect(d.ok).toBe(true)
    expect(d.scenes.length).toBeGreaterThan(0)
    expect(d.beats.length).toBe(5)
    expect(d.cast.length).toBeGreaterThan(0)
    expect(d.style.sentences).toBeGreaterThan(0)
    expect(d.style.dialogueRatio).toBeGreaterThan(0)
    expect(summarizeDeconstruction(d)).toContain('\u62c6\u4e66\uff1a')
    expect(summarizeDeconstruction(d)).toContain('\u4e94\u95e8\u9aa8\u67b6')
  })

  it('deconstructNovel：整书/指定章；不存在的章返回 ok=false', () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '拆书测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const ins = db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, ?, ?, 'written')")
    const para = '林昭拔出刀，吼道：「滚！」血溅了一地。沈砚站在一旁。'
    ins.run(novelId, volId, '第1章', Array.from({ length: 20 }, () => para).join('\n\n'))
    ins.run(novelId, volId, '第2章', Array.from({ length: 20 }, () => para).join('\n\n'))

    const whole = deconstructNovel(db, novelId)
    expect(whole.ok).toBe(true)
    expect(whole.chapter).toBeNull()
    expect(whole.report).toContain('拆书')

    const one = deconstructNovel(db, novelId, { chapter: 1 })
    expect(one.ok).toBe(true)
    expect(one.chapter).toBe(1)

    const missing = deconstructNovel(db, novelId, { chapter: 99 })
    expect(missing.ok).toBe(false)
    db.close()
  })

  it('HTTP：GET /api/novels/:id/craft/deconstruct 200；404', async () => {
    const db = makeDb()
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '路由拆书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    db.prepare("INSERT INTO chapter (novel_id, volume_id, title, content, status) VALUES (?, ?, '第1章', ?, 'written')").run(
      novelId, volId, Array.from({ length: 20 }, () => '林昭拔出刀，吼道：「滚！」血溅了一地。').join('\n\n')
    )
    const app = express()
    app.use(express.json({ limit: '10mb' }))
    app.use('/api/novels', createCraftRouter(db))
    app.use(apiErrorMiddleware)
    const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)) })
    const { port } = server.address() as { port: number }
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/novels/${novelId}/craft/deconstruct`)
      expect(r.status).toBe(200)
      const b = (await r.json()) as any
      expect(b.ok).toBe(true)
      expect(Array.isArray(b.beats)).toBe(true)
      expect(b.beats.length).toBe(5)
      expect((await fetch(`http://127.0.0.1:${port}/api/novels/99999/craft/deconstruct`)).status).toBe(404)
    } finally {
      server.close()
    }
    db.close()
  })
})
