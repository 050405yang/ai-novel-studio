// @vitest-environment jsdom
// 战役七（D176）：黄金三章面板（数值/阈值/钩子/开篇/RH/F-01/张力 policy）与开书 brief/前30承诺面板
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const mocks = vi.hoisted(() => ({
  goldenThree: vi.fn(), openingPlan: vi.fn(), payoffLoop: vi.fn(), foreshadowCross: vi.fn(), tensionPolicy: vi.fn(),
  platformRubric: vi.fn(),
  brief: vi.fn(), promises: vi.fn(), saveOpeningPlan: vi.fn(), saveBrief: vi.fn(), confirmBrief: vi.fn(), savePromises: vi.fn()
}))
vi.mock('../client/src/api', () => ({ campaign7Api: mocks }))

import { GoldenThreePanel } from '../client/src/components/GoldenThreePanel'
import { BookBriefPanel } from '../client/src/components/BookBriefPanel'

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}
const metric = (value: number | null, pass: boolean) => ({ value, threshold: '18–90', pass, reason: pass ? 'ok' : 'bad' })
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('战役七 前端面板（不占 main 槽，挂在写作统计/设计页签内）', () => {
  it('黄金三章面板：显示原始数值+阈值+问题定位+钩子类型+开篇规划+RH+伏笔F-01+张力policy', async () => {
    mocks.goldenThree.mockResolvedValue({
      summary: {
        pass: false, totalIssues: 1, chapterCount: 1,
        hookRate: metric(1, true), goldenFingerReveal: metric(1, true), avgDialogueRatio: metric(0.2, true),
        issues: [{ chapterNo: 1, metric: 'firstConflictPos', message: '冲突出现偏晚', value: 420, threshold: '≤300 字' }]
      },
      thresholdVerdict: { counts: { p0: 0, p1: 1, p2: 0 }, verdict: 'enter_human_review', lowDensity: false },
      chapters: [{
        chapterNo: 1, title: '雨夜来客', chars: 1800,
        metrics: { chars: metric(1800, true), paragraphMedian: metric(30, true), shortParaRatio: metric(0.3, true), longParaRatio: metric(0.05, true), dialogueRatio: metric(0.2, true), firstParagraphChars: metric(40, true), firstDialoguePos: metric(20, true), firstConflictPos: metric(420, false), endingHook: metric(3, true) },
        hook: { kind: 'crisis', label: '紧急危机', hookType: 'crisis_interrupt', strength: 3 },
        openingHook: { hookType: 'open_anomaly', name: '异常开场', strength: 2 },
        goldenFinger: { keyword: '系统', excerpt: '眼前浮出系统面板' }
      }]
    })
    mocks.openingPlan.mockResolvedValue({
      plan: { templateId: 'crisis_cold', templateName: '冷开场危机', chapters: [{ chapterNo: 1, title: '雨夜来客', positioning: '危机落到主角眼前', mustInclude: ['x'], openingHookType: 'open_anomaly', endingHookType: 'crisis_interrupt', wordTarget: 2000, conflictLevel: 3 }] },
      templates: [{ id: 'crisis_cold', name: '冷开场危机', premise: '先危机后交代', beats: ['a', 'b', 'c'], genres: ['都市'] }],
      hookTypes: [{ id: 'crisis_interrupt', name: '危机打断', side: 'close', strength: 3 }, { id: 'open_conflict', name: '开场冲突', side: 'open', strength: 3 }],
      suggestions: [{ code: 'OPENING_PLAN_NEEDS_CHAPTERS', message: '前三章尚未建齐' }]
    })
    mocks.payoffLoop.mockResolvedValue({
      summary: { cycleCount: 1, payoffChapters: 1, maxDrought: 2, intensityTrend: 'insufficient' },
      cycles: [{ cycleId: 'RH-001', setupChapter: 1, payoffChapter: 2, reactChapter: 3, linkChapter: 4, intensity: 3, gaps: [] }],
      issues: []
    })
    mocks.foreshadowCross.mockResolvedValue({ summary: { total: 1, open: 1, closed: 0, invalid: 0 }, rows: [{ id: 1, code: 'F-01', setup: '铜片刻字', plantedChapter: 1, planChapter: 3, resolvedChapter: null, state: 'open', valid: true, problems: [] }] })
    mocks.tensionPolicy.mockResolvedValue({
      policy: { version: 1, volumes: [{ volumeId: 1, start: 0.35, peak: 0.85, end: 0.45, rewardLevelTarget: 3, tr: [] }] },
      evaluation: [{ volumeId: 1, volumeTitle: '第一卷', written: 1, metrics: { start: 0.3, peak: 0.8, end: 0.4, peakChapter: 1 }, rewardLevelActual: 2, issues: [] }]
    })
    mocks.platformRubric.mockResolvedValue({
      platform: 'fanqie', platformName: '番茄小说', known: true, notice: '经验基线、非官方：仅作创作提示', verdict: 'CONCERNS',
      evaluatedChapters: 3, counts: { block: 0, warn: 1, info: 0, blocking: 0 },
      findings: [{ code: 'RUBRIC_CHAPTER_WORDS_LOW', chapterNo: 1, severity: 'warn', message: '第1章 章字数 1599字 低于经验下限', fixHint: '补足本章内容' }]
    })
    wrap(<GoldenThreePanel novelId={7} />)
    await waitFor(() => expect(screen.getByTestId('golden-three-summary')).toBeTruthy())
    expect(screen.getByTestId('golden-three-panel').textContent).toContain('章末钩子率')
    expect(screen.getByTestId('golden-three-panel').textContent).toContain('首冲突位 420')
    expect(screen.getByTestId('golden-three-issues').textContent).toContain('冲突出现偏晚')
    expect(screen.getByTestId('golden-three-threshold-verdict').textContent).toContain('P0 0 · P1 1 · P2 0')
    expect(screen.queryByTestId('golden-three-low-density')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('opening-plan-data')).toBeTruthy())
    expect(screen.getByTestId('hook-types-preview').textContent).toContain('危机打断')
    expect(screen.getByTestId('payoff-loop-preview').textContent).toContain('RH-001')
    expect(screen.getByTestId('foreshadow-cross-preview').textContent).toContain('F-01')
    expect(screen.getByTestId('tension-policy-preview').textContent).toContain('卷级张力 policy')
    const rubric = await waitFor(() => screen.getByTestId('platform-rubric-preview'))
    expect(rubric.closest('[data-testid="golden-three-panel"]')).toBeTruthy()
    expect(rubric.closest('main')).toBeNull()
    expect(rubric.textContent).toContain('经验基线、非官方')
    expect(rubric.textContent).toContain('CONCERNS')
    expect(rubric.textContent).toContain('第1章 章字数 1599字')
  })

  it('开书 brief + 前30承诺面板：显示 AI 建议待确认与确认按钮、里程碑与证据', async () => {
    mocks.brief.mockResolvedValue({
      fields: [
        { key: 'logline', label: '一句话卖点', value: '守灯人用记忆换光', status: 'ai_suggested', confirmed: false },
        { key: 'ending_direction', label: '结局方向', value: '', status: 'blank', confirmed: false }
      ],
      readiness: { authorLocked: 0, aiSuggested: 1, blank: 1, total: 2, pct: 0, ready: false }
    })
    mocks.promises.mockResolvedValue({ promises: [{ id: 1, chapterNo: 3, content: '揭开灯灭代价', status: 'planned', evidenceQuote: '', milestone: 3 }] })
    wrap(<BookBriefPanel novelId={7} />)
    await waitFor(() => expect(screen.getByTestId('book-brief-panel').textContent).toContain('AI 建议·待确认'))
    await waitFor(() => expect(screen.getByRole('button', { name: '确认采用' })).toBeTruthy())
    await waitFor(() => expect(screen.getByTestId('first30-promises').textContent).toContain('里程碑'))
    expect(screen.getByTestId('brief-logline')).toBeTruthy()
  })
})
