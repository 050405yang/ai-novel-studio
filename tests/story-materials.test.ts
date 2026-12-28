// P6 迁移：素材库——词料库与热点库（登记/打标/校验/召回；纯函数、不联网）
import { describe, expect, it } from 'vitest'
import {
  normalizeLexiconEntries, validateLexiconEntries, recallLexicon,
} from '../server/src/services/story/lexicon'
import {
  normalizeHotspots, validateHotspots, parseHotspotLines, recallHotspots, isHotspotDate,
} from '../server/src/services/story/hotspot'

describe('P6 词料库（lexicon 移植）', () => {
  it('归一化：缺 id 补 lex-NNNN、重复加后缀、类型枚举归一', () => {
    const rows = normalizeLexiconEntries([
      { text: '剑光如雪', tags: ['剑', '雪'] },
      { id: 'lex-0001', text: '山雨欲来', kind: 'phrase' },
      { id: 'lex-0001', text: '风满楼', kind: 'bad' },
    ])
    expect(rows[0].id).toBe('lex-0001')
    expect(rows[1].id).toBe('lex-0001-2')
    expect(rows[2].kind).toBe('word')
  })

  it('校验：id 必填唯一、text 必填且 ≤200', () => {
    expect(validateLexiconEntries([{ id: 'a', text: '好' }]).ok).toBe(true)
    const bad = validateLexiconEntries([{ id: 'a', text: '' }, { id: 'a', text: 'x' }, { id: 'b', text: '长'.repeat(201) }])
    expect(bad.ok).toBe(false)
    expect(bad.problems.map((p) => p.code)).toContain('LEXICON_TEXT_REQUIRED')
    expect(bad.problems.map((p) => p.code)).toContain('LEXICON_ID_DUPLICATE')
    expect(bad.problems.map((p) => p.code)).toContain('LEXICON_TEXT_TOO_LONG')
  })

  it('召回：按标签/关键词/类型过滤，标签命中多排前', () => {
    const entries = [
      { id: 'e1', text: '剑光如雪', tags: ['剑'], kind: 'phrase' },
      { id: 'e2', text: '山雨欲来', tags: ['剑', '雨'], kind: 'phrase' },
      { id: 'e3', text: '剑客', tags: ['人'], kind: 'name' },
    ]
    const r = recallLexicon(entries, { tags: ['剑'] })
    expect(r.total).toBe(2)
    expect(recallLexicon(entries, { tags: ['剑', '雨'] }).rows[0].id).toBe('e2') // 命中标签多排前
    expect(recallLexicon(entries, { query: '雨' }).rows[0].id).toBe('e2')
    expect(recallLexicon(entries, { kind: 'name' }).rows[0].id).toBe('e3')
  })
})

describe('P6 热点库（hotspot 移植）', () => {
  it('日期校验：YYYY-MM-DD 且是真实日历日', () => {
    expect(isHotspotDate('2026-12-19')).toBe(true)
    expect(isHotspotDate('2026-02-30')).toBe(false)
    expect(isHotspotDate('2026-13-01')).toBe(false)
  })

  it('粘贴导入解析：标题 | 来源 | 日期 | 标签 | 备注', () => {
    const rows = parseHotspotLines('# 注释\n仙侠回暖 | 起点月票榜 | 2026-12-01 | 仙侠,穿越 | 备注一\n\n赘婿流 | 番茄 | 2026-12-02 | 女婿')
    expect(rows.length).toBe(2)
    expect(rows[0].title).toBe('仙侠回暖')
    expect(rows[0].tags).toEqual(['仙侠', '穿越'])
    expect(rows[1].note).toBe('')
  })

  it('校验：title/source/date 三项必填 + 分类合法', () => {
    const bad = validateHotspots([{ id: 'h1', title: '', source: '', date: '2026-02-30', category: 'bad' }])
    expect(bad.ok).toBe(false)
    const codes = bad.problems.map((p) => p.code)
    expect(codes).toContain('HOTSPOT_TITLE_REQUIRED')
    expect(codes).toContain('HOTSPOT_DATE_INVALID')
    expect(codes).toContain('HOTSPOT_CATEGORY_INVALID')
  })

  it('召回：日期窗 + 分类 + 标签 + 关键词，日期倒序', () => {
    const cards = normalizeHotspots([
      { id: 'h1', title: '仙侠回暖', source: '起点', date: '2026-12-01', tags: ['仙侠'], category: 'title' },
      { id: 'h2', title: '仙侠新番', source: '番茄', date: '2026-12-10', tags: ['仙侠'], category: 'title' },
      { id: 'h3', title: '社会话题', source: '微博', date: '2026-12-05', tags: ['社会'], category: 'society' },
    ])
    const r = recallHotspots(cards, { tags: ['仙侠'] })
    expect(r.total).toBe(2)
    expect(r.rows[0].id).toBe('h2')
    expect(recallHotspots(cards, { since: '2026-12-05' }).rows.length).toBe(2)
    expect(recallHotspots(cards, { category: 'society' }).rows[0].id).toBe('h3')
    expect(recallHotspots(cards, { query: '新番' }).rows[0].id).toBe('h2')
  })
})
