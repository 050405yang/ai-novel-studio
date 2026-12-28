// 战役九（暂存，待集成）：首屏 300 字冲突密度 + 阈值 verdict 测试
import { describe, expect, it } from 'vitest'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import {
  buildFirstScreenCounts,
  DEFAULT_P1_BLOCK,
  firstScreenConflictDensity,
  FIRST_SCREEN_MIN_CHARS,
  FIRST_SCREEN_WINDOW,
  verdictFromCounts
} from '../server/src/services/review/thresholdVerdict'

function plainText(chars: number): string {
  return '他'.repeat(chars)
}

describe('firstScreenConflictDensity 首屏 300 字冲突密度', () => {
  it('正例：前 300 字（去空白）无冲突词且 ≥120 字 → lowDensity=true，chars/hits 正确', () => {
    const r = firstScreenConflictDensity(plainText(150))
    expect(r.window).toBe(FIRST_SCREEN_WINDOW)
    expect(r.chars).toBe(150)
    expect(r.hits).toBe(0)
    expect(r.lowDensity).toBe(true)
  })

  it('反例：含基线 CONFLICT_TRIGGERS 词/标点 → lowDensity=false 且 hits 计数', () => {
    const kill = firstScreenConflictDensity('他握紧刀。' + plainText(150))
    expect(kill.hits).toBeGreaterThanOrEqual(1)
    expect(kill.lowDensity).toBe(false)

    const bang = firstScreenConflictDensity(plainText(140) + '！')
    expect(bang.hits).toBe(1)
    expect(bang.lowDensity).toBe(false)

    const multi = firstScreenConflictDensity('杀！杀！杀！' + plainText(150))
    expect(multi.hits).toBe(6)
    expect(multi.lowDensity).toBe(false)
  })

  it('边界：去空白后不足 120 字 → 即使 0 命中也不判 lowDensity', () => {
    const short = firstScreenConflictDensity(plainText(FIRST_SCREEN_MIN_CHARS - 1))
    expect(short.lowDensity).toBe(false)
    expect(short.chars).toBe(FIRST_SCREEN_MIN_CHARS - 1)
    const exact = firstScreenConflictDensity(plainText(FIRST_SCREEN_MIN_CHARS))
    expect(exact.lowDensity).toBe(true)
  })

  it('边界：窗口只取前 300 个非空白字符，300 之后的冲突词不计入；空白被移除后再截取', () => {
    const tailTrigger = plainText(300) + '杀'
    const r1 = firstScreenConflictDensity(tailTrigger)
    expect(r1.chars).toBe(300)
    expect(r1.hits).toBe(0)
    expect(r1.lowDensity).toBe(true)

    const withSpaces = ' '.repeat(50) + plainText(150) + '\n\n' + plainText(150)
    const r2 = firstScreenConflictDensity(withSpaces)
    expect(r2.chars).toBe(300)

    const customWindow = firstScreenConflictDensity(plainText(50) + '杀' + plainText(100), 50)
    expect(customWindow.window).toBe(50)
    expect(customWindow.chars).toBe(50)
    expect(customWindow.hits).toBe(0)
    expect(customWindow.lowDensity).toBe(false)
  })

  it('边界：空文本/非法 window 安全回落默认窗口', () => {
    const empty = firstScreenConflictDensity('')
    expect(empty.chars).toBe(0)
    expect(empty.hits).toBe(0)
    expect(empty.lowDensity).toBe(false)
    const badWindow = firstScreenConflictDensity(plainText(140), Number.NaN)
    expect(badWindow.window).toBe(FIRST_SCREEN_WINDOW)
  })
})

describe('verdictFromCounts 计数阈值结论', () => {
  it('正例：P0>0 → block；P1≥3 → needs_revision；其余 → enter_human_review', () => {
    expect(verdictFromCounts({ p0: 1, p1: 9, p2: 9 })).toBe('block')
    expect(verdictFromCounts({ p0: 0, p1: DEFAULT_P1_BLOCK })).toBe('needs_revision')
    expect(verdictFromCounts({ p0: 0, p1: DEFAULT_P1_BLOCK - 1 })).toBe('enter_human_review')
    expect(verdictFromCounts({ p0: 0, p1: 0, p2: 99 })).toBe('enter_human_review')
  })

  it('边界：p1Block 可配置；非法/小于 1 的阈值回落默认 3', () => {
    expect(verdictFromCounts({ p0: 0, p1: 2 }, { p1Block: 2 })).toBe('needs_revision')
    expect(verdictFromCounts({ p0: 0, p1: 4 }, { p1Block: 5 })).toBe('enter_human_review')
    expect(verdictFromCounts({ p0: 0, p1: 3 }, { p1Block: 0 })).toBe('needs_revision')
    expect(verdictFromCounts({ p0: 0, p1: 3 }, { p1Block: Number.NaN })).toBe('needs_revision')
  })

  it('边界：缺失/负数/NaN 计数按 0 处理，不抛错', () => {
    expect(verdictFromCounts({})).toBe('enter_human_review')
    expect(verdictFromCounts({ p0: -1, p1: -3 })).toBe('enter_human_review')
    expect(verdictFromCounts({ p0: Number.NaN, p1: Number.NaN })).toBe('enter_human_review')
  })
})

describe('buildFirstScreenCounts 读取 GoldenThreeReport', () => {
  it('正例：冲突/对话/首段/钩子率均通过的章节 → P1=0', () => {
    const report = analyzeGoldenThree({
      chapters: [{
        chapterId: 1, chapterNo: 1, title: '第1章',
        content: '滚！\n\n“你凭什么拿我的东西？”他冷笑一声。\n\n忽然，门外传来敲门声。'
      }],
      n: 3
    })
    const counts = buildFirstScreenCounts(report)
    expect(counts.p0).toBe(0)
    expect(counts.p1).toBe(0)
  })

  it('反例：短章无冲突/无对话/无钩子 → P1 计入 firstConflictPos/firstDialoguePos/hookRate 共 3 项，P2 记录其余不通过项', () => {
    const report = analyzeGoldenThree({
      chapters: [{ chapterId: 1, chapterNo: 1, title: '短章', content: '窗外很安静。\n\n天已经黑了。' }],
      n: 3
    })
    const counts = buildFirstScreenCounts(report)
    expect(counts.p0).toBe(0)
    expect(counts.p1).toBe(3)
    expect(counts.p2).toBeGreaterThanOrEqual(6)
    expect(verdictFromCounts(counts)).toBe('needs_revision')
  })

  it('边界：空报告/无章节安全返回全 0，且不修改输入报告', () => {
    const report = analyzeGoldenThree({ chapters: [], n: 3 })
    const snapshot = JSON.stringify(report)
    expect(buildFirstScreenCounts(report)).toEqual({ p0: 0, p1: 0, p2: 0 })
    expect(JSON.stringify(report)).toBe(snapshot)
  })
})
