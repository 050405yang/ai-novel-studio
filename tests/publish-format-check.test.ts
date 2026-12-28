// 战役五（D174）：发布格式检查纯确定性单测（表驱动 + 边界：空值/恰好上限/全半角标点/章长档位/段落/引号/省略号）
import { describe, expect, it } from 'vitest'
import { getPlatformProfile } from '../server/src/data/platformProfiles'
import { formatCheck, parseTags, type CheckResult } from '../server/src/services/publish/formatCheck'

const fanqie = getPlatformProfile('fanqie')
const generic = getPlatformProfile('generic')

function baseFields(over: Record<string, string> = {}): Record<string, string> {
  return { book_title: '旧物证人', blurb: '字'.repeat(60), protagonist_name: '林默', tags: '悬疑，都市', platform: 'fanqie', ...over }
}
function cleanChapter(): string {
  return Array.from({ length: 25 }, () => '他推开门，屋里没有灯。'.repeat(8)).join('\n\n')
}
const codes = (rs: CheckResult[], level?: string): string[] => rs.filter((r) => !level || r.level === level).map((r) => r.code)

describe('formatCheck 字段规则（fanqie 参考规则）', () => {
  it('书名：恰好 15 字通过、16 字失败；空/emoji/不允符号失败；允许符号与全半角边界', () => {
    const ok15 = formatCheck({ profile: fanqie, fields: baseFields({ book_title: '字'.repeat(15) }) })
    expect(codes(ok15.results, 'fail')).not.toContain('TITLE_TOO_LONG')
    const bad16 = formatCheck({ profile: fanqie, fields: baseFields({ book_title: '字'.repeat(16) }) })
    expect(codes(bad16.results, 'fail')).toContain('TITLE_TOO_LONG')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ book_title: '   ' }) }).results, 'fail')).toContain('TITLE_EMPTY')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ book_title: '旧物😀' }) }).results, 'fail')).toContain('TITLE_EMOJI')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ book_title: '旧物·证人' }) }).results, 'fail')).toContain('TITLE_PUNCT')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ book_title: '旧物,证人' }) }).results, 'fail')).toContain('TITLE_PUNCT')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ book_title: '旧物：证人来信！' }) }).results, 'fail')).toEqual([])
  })

  it('简介：49/50/500/501 边界；缺失对具体平台 fail、对 generic 不报', () => {
    const r = (n: number): CheckResult[] => formatCheck({ profile: fanqie, fields: baseFields({ blurb: '字'.repeat(n) }) }).results
    expect(codes(r(49), 'fail')).toContain('BLURB_TOO_SHORT')
    expect(codes(r(50), 'fail')).not.toContain('BLURB_TOO_SHORT')
    expect(codes(r(500), 'fail')).not.toContain('BLURB_TOO_LONG')
    expect(codes(r(501), 'fail')).toContain('BLURB_TOO_LONG')
    expect(codes(r(0), 'fail')).toContain('BLURB_MISSING')
    const g = formatCheck({ profile: generic, fields: { book_title: '旧物证人', blurb: '' } })
    expect(codes(g.results, 'fail')).not.toContain('BLURB_MISSING')
  })

  it('主角名与标签：长度/数量/缺失边界与 index', () => {
    const nameOk = formatCheck({ profile: fanqie, fields: baseFields({ protagonist_name: '字'.repeat(5) }) })
    expect(codes(nameOk.results, 'fail')).toEqual([])
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ protagonist_name: '字'.repeat(6) }) }).results, 'fail')).toContain('NAME_TOO_LONG')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ protagonist_name: '' }) }).results, 'fail')).toContain('NAME_MISSING')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ tags: '' }) }).results, 'fail')).toContain('TAGS_MISSING')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ tags: '1,2,3,4,5' }) }).results, 'fail')).not.toContain('TAGS_TOO_MANY')
    expect(codes(formatCheck({ profile: fanqie, fields: baseFields({ tags: '1,2,3,4,5,6' }) }).results, 'fail')).toContain('TAGS_TOO_MANY')
    const longTag = formatCheck({ profile: fanqie, fields: baseFields({ tags: `悬疑,${'字'.repeat(11)}` }) })
    const hit = longTag.results.find((x) => x.code === 'TAG_TOO_LONG')
    expect(hit?.index).toBe(1)
    expect(formatCheck({ profile: fanqie, fields: baseFields({ tags: '字'.repeat(10) }) }).results.some((x) => x.code === 'TAG_TOO_LONG')).toBe(false)
    expect(parseTags('a，b、c;d')).toEqual(['a', 'b', 'c', 'd'])
  })

  it('平台值：未知平台 fail；空 platform 也通过（按传入 profile 检查）', () => {
    const bad = formatCheck({ profile: fanqie, fields: baseFields({ platform: 'unknown' }) })
    expect(codes(bad.results, 'fail')).toContain('PLATFORM_INVALID')
    const empty = formatCheck({ profile: fanqie, fields: baseFields({ platform: '' }) })
    expect(codes(empty.results, 'fail')).not.toContain('PLATFORM_INVALID')
  })
})

describe('formatCheck 正文规则（仅具体平台；generic 不拦截）', () => {
  it('干净 1800 字短段章通过；emoji/禁用字符 fail；字数与段落/引号/省略号 warn', () => {
    const clean = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: cleanChapter() }] })
    expect(clean.summary.fail).toBe(0)
    expect(clean.summary.warn).toBe(0)
    expect(clean.results.some((x) => x.code === 'CHAPTER_OK' && x.level === 'pass')).toBe(true)

    const emoji = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: `${cleanChapter()}\n\n😀` }] })
    expect(codes(emoji.results, 'fail')).toContain('CHAPTER_EMOJI')
    const forbid = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: `${cleanChapter()}\n\n★` }] })
    expect(codes(forbid.results, 'fail')).toContain('CHAPTER_FORBIDDEN_CHAR')

    const low = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: '他推开门。' }] })
    expect(codes(low.results, 'warn')).toContain('CHAPTER_WORDS_LOW')
    const high = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: Array.from({ length: 40 }, () => '字'.repeat(100)).join('\n\n') }] })
    expect(codes(high.results, 'warn')).toContain('CHAPTER_WORDS_HIGH')
    const para = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: '字'.repeat(200) }] })
    expect(codes(para.results, 'warn')).toContain('PARAGRAPH_TOO_LONG')
    const blanks = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: '甲\n\n\n\n乙' }] })
    expect(codes(blanks.results, 'warn')).toContain('PARAGRAPH_BLANK_ABUSE')
    const quote = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: '他说"好"。' }] })
    expect(codes(quote.results, 'warn')).toContain('QUOTE_STYLE')
    const ellipsis = formatCheck({ profile: fanqie, fields: baseFields(), chapters: [{ id: 1, title: '第一章', content: '他想了想...' }] })
    expect(codes(ellipsis.results, 'warn')).toContain('ELLIPSIS_STYLE')
  })

  it('generic profile 跳过正文检查（未选平台不拦截导出）；summary 与 results 计数一致', () => {
    const g = formatCheck({
      profile: generic, fields: { book_title: '旧物证人', platform: 'generic' },
      chapters: [{ id: 1, title: '第一章', content: '他笑了笑😀...\n\n\n\n"好"' }]
    })
    expect(g.results.some((r) => r.field === 'chapter')).toBe(false)
    expect(g.summary.warn).toBe(0)
    const all = [...g.results, ...formatCheck({ profile: fanqie, fields: baseFields({ book_title: '' }), chapters: [{ id: 1, title: 'x', content: '短😀' }] }).results]
    const f = formatCheck({ profile: fanqie, fields: baseFields({ book_title: '' }), chapters: [{ id: 1, title: 'x', content: '短😀' }] })
    expect(f.summary.fail).toBe(f.results.filter((r) => r.level === 'fail').length)
    expect(f.summary.warn).toBe(f.results.filter((r) => r.level === 'warn').length)
    expect(f.summary.pass).toBe(f.results.filter((r) => r.level === 'pass').length)
    expect(all.length).toBeGreaterThan(0)
  })
})
