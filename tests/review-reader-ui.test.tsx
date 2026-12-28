// @vitest-environment jsdom
// 战役九（D178）：读者视角面板 + 结论三层口径 + 首屏阈值 verdict（不占 main 槽，同层内嵌已有审读面板）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const mocks = vi.hoisted(() => ({
  chapters: vi.fn(), reviewRounds: vi.fn(), reviewConfirm: vi.fn(), reviewReopen: vi.fn(),
  reviewGoalSnapshot: vi.fn(), reviewGoalCheck: vi.fn(), chapterDetail: vi.fn(), revisionPreview: vi.fn(), revisionApply: vi.fn(),
  reviewReader: vi.fn(), reviewRun: vi.fn(), reviewDispose: vi.fn(),
  goldenThree: vi.fn(), openingPlan: vi.fn(), payoffLoop: vi.fn(), foreshadowCross: vi.fn(), tensionPolicy: vi.fn(), saveOpeningPlan: vi.fn()
}))
vi.mock('../client/src/api', () => ({
  polishApi: { preview: vi.fn(), apply: vi.fn(), deslopProposal: vi.fn() },
  styleSampleApi: { list: vi.fn(), add: vi.fn(), rate: vi.fn(), remove: vi.fn() },
  reviewProposalApi: { create: vi.fn(), detail: vi.fn(), adopt: vi.fn(), reject: vi.fn() },
  campaign7Api: {
    goldenThree: mocks.goldenThree, openingPlan: mocks.openingPlan, payoffLoop: mocks.payoffLoop,
    foreshadowCross: mocks.foreshadowCross, tensionPolicy: mocks.tensionPolicy, saveOpeningPlan: mocks.saveOpeningPlan
  },
  novelApi: {
    chapters: mocks.chapters, reviewRounds: mocks.reviewRounds, reviewConfirm: mocks.reviewConfirm, reviewReopen: mocks.reviewReopen,
    reviewGoalSnapshot: mocks.reviewGoalSnapshot, reviewGoalCheck: mocks.reviewGoalCheck, chapterDetail: mocks.chapterDetail,
    revisionPreview: mocks.revisionPreview, revisionApply: mocks.revisionApply, reviewReader: mocks.reviewReader,
    reviewRun: mocks.reviewRun, reviewDispose: mocks.reviewDispose
  }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { ReviewPanel } from '../client/src/components/ReviewPanel'
import { GoldenThreePanel } from '../client/src/components/GoldenThreePanel'

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}
const metric = (value: number | null, pass: boolean) => ({ value, threshold: '18–90', pass, reason: pass ? 'ok' : 'bad' })

function roundFixture(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 1, novelId: 7, chapterId: 3, chapterNo: 1, fingerprint: 'fp', strict: false, status: 'open',
    counts: { total: 1, block: 0, warn: 1, info: 0, blocking: 0 }, createdAt: '', updatedAt: '',
    findings: [{
      id: 11, roundId: 1, novelId: 7, chapterId: 3, chapterNo: 1, module: 'plot', code: 'PLOT_SLOW', severity: 'warn', blocking: false,
      message: '开头节奏偏慢', quote: '他推开门。', fixHint: '加快冲突', disposition: 'pending', reason: '', inherited: false,
      createdAt: '', updatedAt: '', findingId: 'ch-3-abcdef012345', stableFactKey: 'plot:PLOT_SLOW:abc', status: 'open', origin: 'ai',
      authorReopened: false, followUp: ''
    }],
    verdict: 'CONCERNS',
    veto: [{ key: 'hard_plot_hole', label: '硬伤断裂', hit: false }],
    rubricScores: { selling_point: 72 },
    layers: {
      heuristic: { score: 72, scope: 'heuristic_observation', note: '启发式统计仅作观察参考，不单独决定阻断' },
      gate: { pass: true, blocking: false, issues: [], scope: 'deterministic_gate' },
      semantic: { verdict: 'CONCERNS', scope: 'semantic_review' },
      blocking: false, blockingReason: 'none'
    },
    ...extra
  }
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('战役九 T8：读者视角与结论三层口径（内嵌审读面板）', () => {
  it('ReviewVerdictSummary 显示 review-verdict-layers 且 review-verdict 仍在', async () => {
    mocks.chapters.mockResolvedValue({ chapters: [{ id: 3, title: '第一章', status: 'written' }] })
    mocks.reviewRounds.mockResolvedValue({ ok: true, novelId: 7, rounds: [roundFixture()] })
    mocks.reviewGoalSnapshot.mockResolvedValue({ ok: true, novelId: 7, snapshot: null })
    mocks.chapterDetail.mockResolvedValue({ chapter: { id: 3, content: '他推开门。' } })
    wrap(<ReviewPanel novelId={7} />)
    await waitFor(() => expect(mocks.chapters).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByRole('button', { name: '看最近记录' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '看最近记录' }))
    await waitFor(() => expect(screen.getByTestId('review-verdict')).toBeTruthy())
    const layers = screen.getByTestId('review-verdict-layers')
    expect(layers.textContent).toContain('启发式观察 72')
    expect(layers.textContent).toContain('确定性门禁 通过')
    expect(layers.textContent).toContain('语义结论 CONCERNS')
    expect(screen.getByTestId('review-verdict').textContent).toContain('需留意 CONCERNS')
  })

  it('ReaderPerspectivePanel 与 review-verdict 同级同父、不占 main 槽；运行后展示判断/评分/弃书点/共识', async () => {
    mocks.chapters.mockResolvedValue({ chapters: [{ id: 3, title: '第一章', status: 'written' }] })
    mocks.reviewRounds.mockResolvedValue({ ok: true, novelId: 7, rounds: [roundFixture()] })
    mocks.reviewGoalSnapshot.mockResolvedValue({ ok: true, novelId: 7, snapshot: null })
    mocks.chapterDetail.mockResolvedValue({ chapter: { id: 3, content: '他推开门。门外有人。' } })
    mocks.reviewReader.mockResolvedValue({
      ok: true, degraded: false,
      review: {
        wouldContinue: false, dropPoints: [{ chapterNo: 1, quote: '他推开门。', why: '开场太慢' }], wantNext: ['想知道门外是谁'],
        scores: { attraction: 68, emotion: 55, curiosity: 72, payoff: 48 }, oneLiner: '氛围够，但钩子偏慢',
        complaints: ['节奏慢'], praise: ['画面感'], degraded: false
      },
      findings: [],
      consensus: [{ chapterNo: 1, perspectives: ['reader'], priority: 'P3' }],
      coverage: { level: 'single_session', label: '同源评审，结果仅供参考' }
    })
    wrap(<ReviewPanel novelId={7} />)
    await waitFor(() => expect(mocks.chapters).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByRole('button', { name: '看最近记录' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '看最近记录' }))
    await waitFor(() => expect(screen.getByTestId('review-verdict')).toBeTruthy())
    const panel = screen.getByTestId('reader-perspective-panel')
    expect(panel.closest('main')).toBeNull()
    expect(panel.parentElement).toBe(screen.getByTestId('review-verdict').parentElement)
    fireEvent.click(screen.getByTestId('reader-run-btn'))
    await waitFor(() => expect(screen.getByTestId('reader-continue-badge')).toBeTruthy())
    expect(screen.getByTestId('reader-continue-badge').textContent).toContain('不会继续读')
    expect(screen.getByTestId('reader-score-row').textContent).toContain('吸引力 68')
    expect(screen.getByTestId('reader-drop-list').textContent).toContain('开场太慢')
    expect(screen.getByTestId('reader-consensus-list').textContent).toContain('第1章 P3')
    expect(screen.queryByTestId('reader-degraded-note')).toBeNull()
  })

  it('读者视角降级：degraded=true 时显示 reader-degraded-note', async () => {
    mocks.chapters.mockResolvedValue({ chapters: [{ id: 3, title: '第一章', status: 'written' }] })
    mocks.reviewRounds.mockResolvedValue({ ok: true, novelId: 7, rounds: [roundFixture()] })
    mocks.reviewGoalSnapshot.mockResolvedValue({ ok: true, novelId: 7, snapshot: null })
    mocks.chapterDetail.mockResolvedValue({ chapter: { id: 3, content: '他推开门。' } })
    mocks.reviewReader.mockResolvedValue({
      ok: true, degraded: true,
      review: {
        wouldContinue: null, dropPoints: [], wantNext: [], scores: { attraction: null, emotion: null, curiosity: null, payoff: null },
        oneLiner: '', complaints: [], praise: [], degraded: true
      },
      findings: [], consensus: [], coverage: { level: 'single_session', label: '同源评审，结果仅供参考' }
    })
    wrap(<ReviewPanel novelId={7} />)
    await waitFor(() => expect((screen.getByRole('button', { name: '看最近记录' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '看最近记录' }))
    await waitFor(() => expect(screen.getByTestId('reader-run-btn')).toBeTruthy())
    fireEvent.click(screen.getByTestId('reader-run-btn'))
    await waitFor(() => expect(screen.getByTestId('reader-degraded-note')).toBeTruthy())
    expect(screen.getByTestId('reader-degraded-note').textContent).toContain('已降级')
  })

  it('GoldenThreePanel 显示 golden-three-threshold-verdict 与 golden-three-low-density，且 golden-three-panel 仍在', async () => {
    mocks.goldenThree.mockResolvedValue({
      summary: {
        pass: false, totalIssues: 1, chapterCount: 1,
        hookRate: metric(1, true), goldenFingerReveal: metric(1, true), avgDialogueRatio: metric(0.2, true),
        issues: [{ chapterNo: 1, metric: 'firstConflictPos', message: '冲突出现偏晚', value: 420, threshold: '≤300 字' }]
      },
      thresholdVerdict: { counts: { p0: 0, p1: 2, p2: 1 }, verdict: 'enter_human_review', lowDensity: true },
      chapters: [{
        chapterNo: 1, title: '雨夜来客', chars: 1800,
        metrics: { chars: metric(1800, true), paragraphMedian: metric(30, true), shortParaRatio: metric(0.3, true), longParaRatio: metric(0.05, true), dialogueRatio: metric(0.2, true), firstParagraphChars: metric(40, true), firstDialoguePos: metric(20, true), firstConflictPos: metric(420, false), endingHook: metric(3, true) },
        hook: { kind: 'crisis', label: '紧急危机', hookType: 'crisis_interrupt', strength: 3 },
        openingHook: { hookType: 'open_anomaly', name: '异常开场', strength: 2 },
        goldenFinger: null
      }]
    })
    mocks.openingPlan.mockResolvedValue({ plan: null, templates: [], hookTypes: [], suggestions: [] })
    mocks.payoffLoop.mockResolvedValue({ summary: { cycleCount: 0, payoffChapters: 0, maxDrought: 0, intensityTrend: 'insufficient' }, cycles: [], issues: [] })
    mocks.foreshadowCross.mockResolvedValue({ summary: { total: 0, open: 0, closed: 0, invalid: 0 }, rows: [] })
    mocks.tensionPolicy.mockResolvedValue({ policy: { version: 1, volumes: [] }, evaluation: [] })
    wrap(<GoldenThreePanel novelId={7} />)
    await waitFor(() => expect(screen.getByTestId('golden-three-summary')).toBeTruthy())
    expect(screen.getByTestId('golden-three-panel')).toBeTruthy()
    const verdict = screen.getByTestId('golden-three-threshold-verdict')
    expect(verdict.textContent).toContain('进入人工审读')
    expect(verdict.textContent).toContain('P0 0 · P1 2 · P2 1')
    expect(screen.getByTestId('golden-three-low-density')).toBeTruthy()
  })
})
