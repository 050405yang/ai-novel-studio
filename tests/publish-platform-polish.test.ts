// 战役五（D174）：平台格式润色 profile 规则（引号/省略号/禁用字符/段距）+ 保真校验
import { describe, expect, it } from 'vitest'
import { getPlatformProfile } from '../server/src/data/platformProfiles'
import { applyPolishBatch, applyPolishBatches } from '../server/src/services/polish/rules'
import { checkFidelity } from '../server/src/services/polish/fidelity'

const fanqie = getPlatformProfile('fanqie')
const generic = getPlatformProfile('generic')

describe('platform 批 profile 驱动（确定性）', () => {
  it('fanqie：去 emoji/禁用字符、直引号转弯引号、省略号规范、段间单空行；保留数字与英文', () => {
    const raw = '他说"好"...😀★\n\n\n\n第 2 章 AI 来了。\n\n他推开门。'
    const r = applyPolishBatches(raw, ['platform'], fanqie)
    expect(r.text).not.toContain('😀')
    expect(r.text).not.toContain('★')
    expect(r.text).not.toContain('"')
    expect(r.text).not.toContain('...')
    expect(r.text).toContain('他说“好”……')
    expect(r.text).toContain('第 2 章 AI 来了。')
    expect(r.text).toContain('他推开门。')
    expect(r.text).toBe('他说“好”……\n\n第 2 章 AI 来了。\n\n他推开门。')
    expect(r.changes.some((c) => c.rule.includes('emoji'))).toBe(true)
    expect(r.changes.some((c) => c.rule.includes('禁用字符'))).toBe(true)
    expect(r.changes.some((c) => c.rule.includes('直引号'))).toBe(true)
    expect(r.changes.some((c) => c.rule.includes('省略号'))).toBe(true)
  })

  it('corner 引号风格 + 不空行段距；dots 省略号风格（自定义 profile 变体）', () => {
    const custom = {
      ...fanqie,
      quoteStyle: { ...fanqie.quoteStyle, value: 'corner' as const },
      ellipsisStyle: { ...fanqie.ellipsisStyle, value: 'dots' as const },
      paragraphRules: { ...fanqie.paragraphRules, value: { maxChars: 140, blankLineBetweenParas: false, maxConsecutiveBlankLines: 1 } }
    }
    const r = applyPolishBatch('他说"好"……\n\n他走了。', 'platform', custom)
    expect(r.text).toContain('「好」...')
    expect(r.text).not.toContain('“')
    expect(r.text).not.toContain('……')
    expect(r.text).toBe('他说「好」...\n他走了。')
    const curlyToCorner = applyPolishBatch('她说“走吧”。', 'platform', custom)
    expect(curlyToCorner.text).toContain('「走吧」')
  })

  it('generic 保留 emoji（不拦截）但沿用旧格式规则；profile 只改标点不改专名/数字', () => {
    const r = applyPolishBatch('他笑了笑😀，说"好"...', 'platform', generic)
    expect(r.text).toContain('😀')
    expect(r.text).not.toContain('"')
    expect(r.text).toContain('“好”……')
    const raw = '林默在第 3 章说"走"。'
    const out = applyPolishBatches(raw, ['platform'], fanqie).text
    expect(out).toContain('林默')
    expect(out).toContain('第 3 章')
    expect(checkFidelity(raw, out, [{ name: '林默', aliases: ['阿默'] }]).ok).toBe(true)
  })

  it('保真核对：专名丢失/引号内文字变化/数字变化均判 ok=false', () => {
    expect(checkFidelity('林默说"好"。', '林默说“好”。', [{ name: '林默' }]).ok).toBe(true)
    const missing = checkFidelity('林默说"好"。', '他说“好”。', [{ name: '林默' }])
    expect(missing.ok).toBe(false)
    expect(missing.missingNames).toContain('林默')
    const quote = checkFidelity('他说"好"。', '他说“坏”。', [])
    expect(quote.ok).toBe(false)
    expect(quote.missingQuotes).toContain('好')
    const num = checkFidelity('第 3 章', '第 4 章', [])
    expect(num.ok).toBe(false)
    expect(num.changedNumbers.length).toBeGreaterThan(0)
  })
})
