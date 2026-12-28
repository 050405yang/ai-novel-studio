// 战役十 A7-2（暂存，待集成）：平台 rubric 表驱动引擎测试（vitest 风格）
import { describe, expect, it } from 'vitest'
import {
  PLATFORM_RUBRIC_KEYS,
  PLATFORM_RUBRIC_NOTICE,
  PLATFORM_RUBRICS,
  RUBRIC_METRIC_KEYS,
  evaluatePlatformRubric,
  getPlatformRubric,
  type PlatformRubricInput,
  type RubricChapterInput
} from '../server/src/services/review/platformRubric'

const PASS_METRICS = {
  chapterWords: 2200,
  avgParagraphLength: 30,
  longSentenceRatio: 0.05,
  endingHookRate: 1,
  payoffDensity: 2
}

function ch(chapterNo: number, over: Partial<RubricChapterInput> = {}, metricOver: Record<string, unknown> = {}): RubricChapterInput {
  return { chapterNo, metrics: { ...PASS_METRICS, ...metricOver } as RubricChapterInput['metrics'], ...over }
}

function input(platform: string, chapters: RubricChapterInput[]): PlatformRubricInput {
  return { platform, chapters }
}

describe('平台 rubric 表', () => {
  it('四张表齐全且每张覆盖 5 项指标，默认值标注经验基线非官方', () => {
    expect([...PLATFORM_RUBRIC_KEYS]).toEqual(['fanqie', 'qidian', 'jinjiang', 'qimao'])
    for (const key of PLATFORM_RUBRIC_KEYS) {
      const t = PLATFORM_RUBRICS[key]
      expect(t.key).toBe(key)
      expect(t.status).toBe('reference')
      expect(t.notice).toBe(PLATFORM_RUBRIC_NOTICE)
      expect(PLATFORM_RUBRIC_NOTICE).toContain('经验基线、非官方')
      for (const m of RUBRIC_METRIC_KEYS) {
        const r = t.metrics[m]
        expect(r.key).toBe(m)
        expect(['block', 'warn', 'info']).toContain(r.severity)
        expect(r.consecutive).toBeGreaterThanOrEqual(1)
        expect(r.tolerance).toBeGreaterThanOrEqual(0)
        expect(r.min !== null || r.max !== null).toBe(true)
      }
    }
  })

  it('番茄/起点/晋江复用基线 PlatformKey，七猫是 rubric 专用扩展 key', () => {
    expect(PLATFORM_RUBRICS.fanqie.name).toBe('番茄小说')
    expect(PLATFORM_RUBRICS.qidian.name).toBe('起点中文网')
    expect(PLATFORM_RUBRICS.jinjiang.name).toBe('晋江文学城')
    expect(PLATFORM_RUBRICS.qimao.key).toBe('qimao')
  })
})

describe('区间上下界（含容差与边界）', () => {
  it('有效界内（含恰好等于有效界）全部通过', () => {
    const res = evaluatePlatformRubric(
      input('fanqie', [ch(1, {}, { chapterWords: 1600 }), ch(2, {}, { chapterWords: 1800 }), ch(3, {}, { chapterWords: 2600 }), ch(4, {}, { chapterWords: 2800 })])
    )
    expect(res.known).toBe(true)
    expect(res.findings).toHaveLength(0)
    expect(res.verdict).toBe('APPROVE')
    expect(res.stats.chapterWords.evaluated).toBe(4)
  })

  it('恰好低于有效下界即越线，excess 按有效界计算', () => {
    const res = evaluatePlatformRubric(input('fanqie', [ch(1, {}, { chapterWords: 1599 })]), {
      overrides: { chapterWords: { consecutive: 1 } }
    })
    expect(res.findings).toHaveLength(1)
    const f = res.findings[0]
    expect(f.metric).toBe('chapterWords')
    expect(f.direction).toBe('low')
    expect(f.rawBound).toBe(1800)
    expect(f.tolerance).toBe(200)
    expect(f.bound).toBe(1600)
    expect(f.excess).toBe(1)
    expect(f.module).toBe('platform_readability')
    expect(f.code).toBe('RUBRIC_CHAPTER_WORDS_LOW')
  })

  it('恰好高于有效上界即越线，excess 按有效界计算', () => {
    const res = evaluatePlatformRubric(input('qidian', [ch(1, {}, { chapterWords: 3801 })]), {
      overrides: { chapterWords: { consecutive: 1 } }
    })
    expect(res.findings).toHaveLength(1)
    const f = res.findings[0]
    expect(f.direction).toBe('high')
    expect(f.rawBound).toBe(3600)
    expect(f.bound).toBe(3800)
    expect(f.excess).toBe(1)
  })
})

describe('连续越线门槛', () => {
  it('默认门槛 2：单章越线不触发，连续 2 章在第 2 章触发', () => {
    const single = evaluatePlatformRubric(input('fanqie', [ch(1, {}, { chapterWords: 1500 })]))
    expect(single.findings).toHaveLength(0)
    const pair = evaluatePlatformRubric(
      input('fanqie', [ch(1, {}, { chapterWords: 1500 }), ch(2, {}, { chapterWords: 1500 })])
    )
    expect(pair.findings).toHaveLength(1)
    expect(pair.findings[0].chapterNo).toBe(2)
    expect(pair.findings[0].consecutive).toBe(2)
    expect(pair.findings[0].streakStartChapterNo).toBe(1)
    expect(pair.findings[0].excess).toBe(100)
    expect(pair.findings[0].message).toContain('连续 2 章越线')
  })

  it('门槛 3：连续 2 章（N-1）不触发，连续 3 章（N）触发', () => {
    const opts = { overrides: { chapterWords: { consecutive: 3 } } }
    const two = evaluatePlatformRubric(
      input('fanqie', [
        ch(1, {}, { chapterWords: 1500 }),
        ch(2, {}, { chapterWords: 1500 }),
        ch(3, {}, { chapterWords: 2200 })
      ]),
      opts
    )
    expect(two.findings).toHaveLength(0)
    expect(two.stats.chapterWords.maxStreak).toBe(2)
    const three = evaluatePlatformRubric(
      input('fanqie', [
        ch(1, {}, { chapterWords: 1500 }),
        ch(2, {}, { chapterWords: 1500 }),
        ch(3, {}, { chapterWords: 1500 })
      ]),
      opts
    )
    expect(three.findings).toHaveLength(1)
    expect(three.findings[0].chapterNo).toBe(3)
    expect(three.findings[0].consecutive).toBe(3)
    expect(three.stats.chapterWords.triggered).toBe(1)
  })

  it('不连续越线被正常章打断后不触发', () => {
    const res = evaluatePlatformRubric(
      input('fanqie', [
        ch(1, {}, { chapterWords: 1500 }),
        ch(2, {}, { chapterWords: 2200 }),
        ch(3, {}, { chapterWords: 1500 })
      ])
    )
    expect(res.findings).toHaveLength(0)
    expect(res.stats.chapterWords.maxStreak).toBe(1)
  })
})

describe('overrides 与 rubricSet', () => {
  it('overrides 覆盖上下界/容差/门槛/严重度并生效', () => {
    const res = evaluatePlatformRubric(input('fanqie', [ch(1, {}, { chapterWords: 1900 })]), {
      overrides: { chapterWords: { min: 2000, tolerance: 0, consecutive: 1, severity: 'block' } }
    })
    expect(res.findings).toHaveLength(1)
    const f = res.findings[0]
    expect(f.rawBound).toBe(2000)
    expect(f.bound).toBe(2000)
    expect(f.tolerance).toBe(0)
    expect(f.excess).toBe(100)
    expect(f.severity).toBe('block')
    expect(res.counts.blocking).toBe(1)
    expect(res.verdict).toBe('REJECT')
  })

  it('getPlatformRubric 应用 overrides 且不污染内置表', () => {
    const r = getPlatformRubric('fanqie', { overrides: { chapterWords: { max: 3000 } } })
    expect(r?.metrics.chapterWords.max).toBe(3000)
    expect(PLATFORM_RUBRICS.fanqie.metrics.chapterWords.max).toBe(2600)
  })

  it('rubricSet 可整体替换表集', () => {
    const custom = {
      ...PLATFORM_RUBRICS.fanqie,
      key: 'fanqie' as const,
      name: '自定义番茄',
      metrics: {
        ...PLATFORM_RUBRICS.fanqie.metrics,
        chapterWords: { ...PLATFORM_RUBRICS.fanqie.metrics.chapterWords, min: 1000, max: 1500, tolerance: 0, consecutive: 1 }
      }
    }
    const res = evaluatePlatformRubric(input('fanqie', [ch(1, {}, { chapterWords: 2200 })]), {
      rubricSet: { fanqie: custom }
    })
    expect(res.platformName).toBe('自定义番茄')
    expect(res.findings).toHaveLength(1)
    expect(res.findings[0].direction).toBe('high')
    expect(res.findings[0].rawBound).toBe(1500)
  })
})

describe('未知平台与输入容错', () => {
  it('未知平台返回空 findings + 说明 notice，不套用默认表', () => {
    const res = evaluatePlatformRubric(input('feilu', [ch(1, {}, { chapterWords: 100 })]))
    expect(res.known).toBe(false)
    expect(res.rubric).toBeNull()
    expect(res.platformName).toBe('')
    expect(res.findings).toHaveLength(0)
    expect(res.verdict).toBe('APPROVE')
    expect(res.notice).toContain('未知平台 key「feilu」')
    expect(res.notice).toContain('fanqie/qidian/jinjiang/qimao')
  })

  it('空输入、缺章节、缺字段、非数字都不抛', () => {
    expect(() => evaluatePlatformRubric(undefined)).not.toThrow()
    expect(() => evaluatePlatformRubric(null)).not.toThrow()
    expect(() => evaluatePlatformRubric({})).not.toThrow()
    const empty = evaluatePlatformRubric(input('fanqie', []))
    expect(empty.known).toBe(true)
    expect(empty.findings).toHaveLength(0)
    expect(empty.evaluatedChapters).toBe(0)
    const dirty = evaluatePlatformRubric({
      platform: 'fanqie',
      chapters: [
        { chapterNo: 1 },
        { chapterNo: 'x', content: 42 as unknown as string },
        { chapterNo: 3, metrics: { chapterWords: 'abc' as unknown as number, endingHookRate: Number.NaN } }
      ]
    })
    expect(dirty.findings).toHaveLength(0)
    expect(dirty.evaluatedChapters).toBe(3)
    expect(dirty.stats.chapterWords.missing).toBe(3)
    expect(dirty.stats.endingHookRate.missing).toBe(3)
  })
})

describe('由正文直接计算的指标（derived）', () => {
  it('从 content 算出章字数、均段、超长句占比', () => {
    const p25 = '字'.repeat(25) + '。'
    const content = `${p25}\n${p25}`
    const res = evaluatePlatformRubric(
      input('fanqie', [{ chapterNo: 1, content }]),
      { overrides: { chapterWords: { min: 60, max: 60, tolerance: 0, consecutive: 1 } } }
    )
    expect(res.stats.chapterWords.evaluated).toBe(1)
    expect(res.stats.avgParagraphLength.evaluated).toBe(1)
    expect(res.stats.longSentenceRatio.evaluated).toBe(1)
    const avg = res.findings.find((f) => f.metric === 'avgParagraphLength')
    expect(avg).toBeUndefined()
    const words = res.findings.find((f) => f.metric === 'chapterWords')
    expect(words?.value).toBe(50)
  })

  it('长句（>50 汉字）占比超标按门槛触发', () => {
    const long = '字'.repeat(60) + '。'
    const short = '字'.repeat(10) + '。'
    const content = `${short}${short}${short}${long}`
    const res = evaluatePlatformRubric(input('fanqie', [{ chapterNo: 1, content }]), {
      overrides: { longSentenceRatio: { max: 0.2, tolerance: 0, consecutive: 1 } }
    })
    const f = res.findings.find((x) => x.metric === 'longSentenceRatio')
    expect(f).toBeDefined()
    expect(f?.direction).toBe('high')
    expect(f?.value).toBeCloseTo(0.25, 5)
  })
})

describe('需外部提供的指标（input）', () => {
  it('章尾钩子率按 3 章滑动窗口计算，连续 2 章低于门槛才触发', () => {
    const res = evaluatePlatformRubric(
      input('fanqie', [
        ch(1, {}, { endingHook: 1, endingHookRate: undefined }),
        ch(2, {}, { endingHook: 0, endingHookRate: undefined }),
        ch(3, {}, { endingHook: 0, endingHookRate: undefined }),
        ch(4, {}, { endingHook: 0, endingHookRate: undefined })
      ])
    )
    expect(res.stats.endingHookRate.missing).toBe(2)
    expect(res.stats.endingHookRate.evaluated).toBe(2)
    expect(res.findings).toHaveLength(1)
    const f = res.findings[0]
    expect(f.metric).toBe('endingHookRate')
    expect(f.chapterNo).toBe(4)
    expect(f.consecutive).toBe(2)
    expect(f.value).toBe(0)
    expect(f.bound).toBeCloseTo(0.62, 5)
  })

  it('爽点计数换算为每千字密度，低于有效下限触发', () => {
    const res = evaluatePlatformRubric(
      input('fanqie', [ch(1, {}, { chapterWords: 2000, payoffDensity: undefined, payoffCount: 1 })]),
      { overrides: { payoffDensity: { consecutive: 1 } } }
    )
    expect(res.stats.payoffDensity.evaluated).toBe(1)
    expect(res.findings).toHaveLength(1)
    const f = res.findings[0]
    expect(f.metric).toBe('payoffDensity')
    expect(f.value).toBeCloseTo(0.5, 5)
    expect(f.bound).toBeCloseTo(0.8, 5)
    expect(f.excess).toBeCloseTo(0.3, 5)
  })
})

describe('结论与不可变', () => {
  it('warn 级越线 → CONCERNS；block 级 → REJECT；无越线 → APPROVE', () => {
    const warn = evaluatePlatformRubric(input('fanqie', [ch(1, {}, { chapterWords: 1500 })]), {
      overrides: { chapterWords: { consecutive: 1 } }
    })
    expect(warn.counts.warn).toBe(1)
    expect(warn.verdict).toBe('CONCERNS')
    const block = evaluatePlatformRubric(input('fanqie', [ch(1, {}, { chapterWords: 1500 })]), {
      overrides: { chapterWords: { consecutive: 1, severity: 'block' } }
    })
    expect(block.verdict).toBe('REJECT')
    expect(block.counts.blocking).toBe(1)
  })

  it('不修改输入对象', () => {
    const inp = input('fanqie', [ch(1, {}, { chapterWords: 1500 }), ch(2, {}, { chapterWords: 1500 })])
    const before = JSON.stringify(inp)
    evaluatePlatformRubric(inp)
    expect(JSON.stringify(inp)).toBe(before)
  })
})
