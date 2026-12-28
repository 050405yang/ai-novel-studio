// P4 迁移：DSH arc 长程结构（三线交织/张力/人物在场/全书结构处方）
import { describe, expect, it } from 'vitest'
import { analyzeStrands } from '../server/src/services/consistency/arc/strand'
import { analyzeTension } from '../server/src/services/consistency/arc/tension'
import { analyzePresence } from '../server/src/services/consistency/arc/voice'

const strandRows = [
  { chapter: 1, strand: '主线' }, { chapter: 2, strand: '主线' }, { chapter: 3, strand: '主线' },
  { chapter: 4, strand: '主线' }, { chapter: 5, strand: '主线' }, { chapter: 6, strand: '主线' },
  { chapter: 7, strand: '主线' }, { chapter: 8, strand: '主线' }, { chapter: 9, strand: '主线' },
  { chapter: 10, strand: '主线' }, { chapter: 11, strand: '主线' }, { chapter: 12, strand: '主线' },
]

describe('P4 长程结构（arc 移植）', () => {
  it('三线交织：主线连排超限 → STRAND_RUN，主占比过高 → STRAND_HIGH', () => {
    const s = analyzeStrands({ chapters: strandRows, currentChapter: 12 })
    expect(s.ok).toBe(true)
    const codes = s.violations.map((v) => v.code)
    expect(codes).toContain('STRAND_RUN')
    expect(codes).toContain('STRAND_HIGH')
  })

  it('三线交织：断档（尾段缺口）+ 最饿的线 + 切换率', () => {
    const rows = [
      { chapter: 1, strand: '主线' }, { chapter: 2, strand: '主线' }, { chapter: 3, strand: '感情' },
      { chapter: 4, strand: '主线' }, { chapter: 5, strand: '世界观' }, { chapter: 6, strand: '主线' },
    ]
    const s = analyzeStrands({ chapters: rows, currentChapter: 30 })
    expect(s.violations.some((v) => v.code === 'STRAND_GAP_TAIL' || v.code === 'STRAND_GAP')).toBe(true)
    expect(s.starvation.length).toBeGreaterThan(0)
    expect(typeof s.alternation).toBe('number')
  })

  it('张力全景：从数值或正文算曲线，能识别无峰/平坦/下滑', () => {
    const flat = analyzeTension({ chapters: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((c) => ({ chapter: c, tension: 0.3 })) })
    expect(flat.ok).toBe(true)
    expect(flat.violations.length).toBeGreaterThan(0)
    const t = analyzeTension({ chapters: [{ chapter: 1, text: '他拔出刀，吼道：「滚！」血溅了一地。' }, { chapter: 2, text: '风平浪静的一天。' }] })
    expect(t.ok).toBe(true)
    expect(t.series.length).toBe(2)
  })

  it('人物在场：长时间未出现的角色被报 ABSENT', () => {
    const p = analyzePresence({
      chapters: [
        { chapter: 1, characters: ['林昭', '沈砚'], text: '林昭和沈砚一起上山。' },
        { chapter: 2, characters: ['林昭'], text: '林昭一个人走。' },
        { chapter: 3, characters: ['林昭', '沈砚'], text: '沈砚回头看了林昭一眼。' },
        { chapter: 4, characters: ['林昭'], text: '林昭继续走。' },
        { chapter: 5, characters: ['林昭'], text: '林昭到了山顶。' },
        { chapter: 6, characters: ['林昭'], text: '林昭坐下。' },
        { chapter: 7, characters: ['林昭'], text: '林昭下山。' },
      ],
      characters: ['林昭', '沈砚'],
      currentChapter: 7,
      absenceLimit: 3,
    })
    expect(p.ok).toBe(true)
    expect(p.problems.some((x) => x.code === 'ABSENT')).toBe(true)
  })
})
