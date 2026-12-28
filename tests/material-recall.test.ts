// 素材召回：词料库/热点库 → 写前上下文【素材参考】段（只注入命中本章任务单的条目）
import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { applyMigrations } from '../server/src/db/migrate'
import { importHotspots, importLexicon } from '../server/src/services/story/materialsStore'
import {
  MATERIALS_BLOCK_HEADER,
  buildMaterialsBlock,
  materialsBlockForChapter,
  recallHotspotsForText,
  recallLexiconForText
} from '../server/src/services/story/materialRecall'
import { buildChapterWriteContext } from '../server/src/services/context/dynamic'

function makeDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, timeout: 5000 })
  applyMigrations(db)
  return db
}

const lexRows = [
  { id: 'l1', text: '剑光如雪', kind: 'phrase', tags: ['剑光', '雪'], note: '比喻', source: '' },
  { id: 'l2', text: '山雨欲来', kind: 'phrase', tags: ['雨'], note: '', source: '' },
  { id: 'l3', text: '冷嘲热讽', kind: 'word', tags: ['对话', '讽刺'], note: '', source: '' }
]
const hotRows = [
  { id: 'h1', title: '县城文学又火了', source: '百度热搜', date: '2026-12-20', category: 'meme', url: '', tags: ['县城', '文学'], note: '' },
  { id: 'h2', title: '仙侠回暖', source: '起点', date: '2026-12-01', category: 'title', url: '', tags: ['仙侠'], note: '' }
]

describe('素材召回（纯函数）', () => {
  it('词料：原文命中权重 2 > 标签命中权重 1；无命中不返回', () => {
    const hits = recallLexiconForText(lexRows, '他谈到剑光这招，又想起山雨欲来')
    expect(hits.map((h) => h.item.id)).toEqual(['l2', 'l1'])
    expect(hits[0].score).toBe(2) // 原文命中
    expect(hits[0].hits).toEqual(['山雨欲来'])
    // l1 标签「剑光」命中（词条原文「剑光如雪」未原样出现）
    expect(hits[1].score).toBe(1)
    expect(hits[1].hits).toEqual(['剑光'])
    expect(recallLexiconForText(lexRows, '完全无关的任务单')).toEqual([])
  })

  it('词料：单字标签不参与命中；limit 生效；同分按 id 稳定排序', () => {
    // 标签只有单字「雨」→ 不命中；「山雨欲来」原文不在文本里
    expect(recallLexiconForText(lexRows, '下雨了')).toEqual([])
    const many = Array.from({ length: 10 }, (_, i) => ({
      id: `m${i}`, text: `条目${i}`, kind: 'word', tags: ['江湖'], note: '', source: ''
    }))
    const got = recallLexiconForText(many, '江湖恩怨', 3)
    expect(got).toHaveLength(3)
    expect(got.map((h) => h.item.id)).toEqual(['m0', 'm1', 'm2'])
    expect(got[0].score).toBe(1)
  })

  it('热点：标签命中 / 标题整句命中；同分按 id 稳定排序', () => {
    const hits = recallHotspotsForText(hotRows, '这一章写仙侠江湖，也写县城青年')
    expect(hits.map((h) => h.item.id)).toEqual(['h1', 'h2'])
    expect(hits[0].score).toBe(1)
    // 标题整句出现 → 权重 2，排最前
    const exact = recallHotspotsForText(hotRows, '《仙侠回暖》刷屏了，仙侠又热')
    expect(exact[0].item.id).toBe('h2')
    expect(exact[0].score).toBe(3) // 标题整句 2 + 标签 1
    expect(exact[0].hits).toEqual(['仙侠回暖', '仙侠'])
    expect(recallHotspotsForText(hotRows, '毫无关系')).toEqual([])
  })

  it('buildMaterialsBlock：无命中返回空串；命中才出现对应小节', () => {
    expect(buildMaterialsBlock(lexRows, hotRows, '没命中的文本')).toBe('')
    const onlyHot = buildMaterialsBlock(lexRows, hotRows, '仙侠')
    expect(onlyHot).toContain('热点（可择一化用，不必照搬）：')
    expect(onlyHot).not.toContain('词料（可借用措辞，不必照抄）：')
    expect(onlyHot).toContain('1. 仙侠回暖｜来源 起点｜日期 2026-12-01｜标签 仙侠')
    const both = buildMaterialsBlock(lexRows, hotRows, '仙侠江湖里的山雨欲来')
    expect(both).toContain('词料（可借用措辞，不必照抄）：')
    expect(both).toContain('1. [phrase] 山雨欲来｜标签 雨')
    expect(both).toContain('热点（可择一化用，不必照搬）：')
    // 确定性：同输入同输出
    expect(buildMaterialsBlock(lexRows, hotRows, '仙侠江湖里的山雨欲来')).toBe(both)
  })
})

describe('素材召回接入写前上下文', () => {
  it('materialsBlockForChapter：本章任务单命中素材才返回块；别的书/不存在的章返回空串', () => {
    const db = makeDb()
    importLexicon(db, lexRows)
    importHotspots(db, hotRows)
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '素材召回测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const hitCh = Number(
      db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, ?, ?, ?, 'written')")
        .run(novelId, volId, '第1章 山雨欲来', '仙侠江湖开端', '{}', '').lastInsertRowid
    )
    const missCh = Number(
      db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, ?, ?, ?, 'written')")
        .run(novelId, volId, '第2章 平常一日', '无事发生', '{}', '').lastInsertRowid
    )
    const block = materialsBlockForChapter(db, novelId, hitCh)
    expect(block.startsWith(MATERIALS_BLOCK_HEADER)).toBe(true)
    expect(block).toContain('山雨欲来')
    expect(block).toContain('仙侠回暖')
    expect(materialsBlockForChapter(db, novelId, missCh)).toBe('')
    expect(materialsBlockForChapter(db, 99999, hitCh)).toBe('')
  })

  it('buildChapterWriteContext：默认注入【素材参考】；include 不含 materials 时不注入', () => {
    const db = makeDb()
    importLexicon(db, lexRows)
    importHotspots(db, hotRows)
    const novelId = Number(db.prepare('INSERT INTO novel (inspiration, title) VALUES (?, ?)').run('x', '素材召回上下文测试书').lastInsertRowid)
    const volId = Number(db.prepare('INSERT INTO volume (novel_id, title, order_index) VALUES (?, ?, ?)').run(novelId, '第一卷', 0).lastInsertRowid)
    const chId = Number(
      db.prepare("INSERT INTO chapter (novel_id, volume_id, title, summary, goal_json, content, status) VALUES (?, ?, ?, ?, ?, ?, 'written')")
        .run(novelId, volId, '第1章 仙侠归来', '山雨欲来的江湖', '{}', '').lastInsertRowid
    )
    const full = buildChapterWriteContext(db, novelId, chId).messages[0].content ?? ''
    expect(full).toContain(MATERIALS_BLOCK_HEADER)
    expect(full).toContain('仙侠回暖')
    expect(full).toContain('山雨欲来')
    const filtered = buildChapterWriteContext(db, novelId, chId, { include: ['contract', 'summary'] }).messages[0].content ?? ''
    expect(filtered).not.toContain(MATERIALS_BLOCK_HEADER)
  })
})
