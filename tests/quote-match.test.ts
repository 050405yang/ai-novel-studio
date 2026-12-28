// 战役六（D175）：统一 quote 匹配器（容忍空白/外层引号/省略号/全半角标点，不改词）
import { describe, expect, it } from 'vitest'
import { matchQuote, sectionRefFor } from '../server/src/services/consistency/quoteMatch'
import { validateEvidenceQuote } from '../server/src/services/settle/evidence'

describe('quoteMatch 统一逐字证据匹配', () => {
  it('原文精确命中返回 index/length 且 degraded=false', () => {
    const r = matchQuote('林默推开门。门外站着一个人。', '门外站着一个人')
    expect(r.ok).toBe(true)
    expect(r.degraded).toBe(false)
    expect(r.index).toBe(6)
    expect(r.length).toBe(7)
  })

  it('容忍首尾/内部多余空白与外层引号', () => {
    const source = '林默推开门。\n门外站着一个人。'
    expect(matchQuote(source, '  「门外站着 一个人」 ').ok).toBe(true)
    expect(matchQuote(source, '"门外站着一个人。"').ok).toBe(true)
  })

  it('容忍省略号断段拼接（…… / ...）', () => {
    const source = '他推开门，看见桌上放着一封旧信，信封上没有署名。'
    expect(matchQuote(source, '他推开门……信封上没有署名').ok).toBe(true)
    expect(matchQuote(source, '他推开门...信封上没有署名').ok).toBe(true)
  })

  it('容忍全半角标点差异但不改词', () => {
    const source = '他说：“好！”然后转身走了。'
    const r = matchQuote(source, '他说:"好!"然后转身走了')
    expect(r.ok).toBe(true)
    expect(r.degraded).toBe(true)
    // 改词必须失败
    expect(matchQuote(source, '他说:"不好!"然后转身走了').ok).toBe(false)
    // 找不到不抛错
    const miss = matchQuote(source, '完全不存在的一句话')
    expect(miss.ok).toBe(false)
    expect(miss.degraded).toBe(true)
    expect(matchQuote(source, '   ').ok).toBe(false)
  })

  it('sectionRefFor 返回段落定位', () => {
    const source = '第一段。\n\n第二段有证据句。\n\n第三段。'
    expect(sectionRefFor(source, '第二段有证据句')).toMatch(/^para-2@\d+$/)
  })

  it('settle/evidence 走统一匹配器：容错命中带偏移，改词拒收', () => {
    const content = '他推开门……桌上放着一封旧信。'
    const ok = validateEvidenceQuote(content, '他推开门...桌上放着一封旧信')
    expect(ok.ok).toBe(true)
    expect(ok.offset).toBe(0)
    const bad = validateEvidenceQuote(content, '他推开门……桌上放着一封新信')
    expect(bad.ok).toBe(false)
    expect(validateEvidenceQuote(content, '').ok).toBe(false)
  })
})
