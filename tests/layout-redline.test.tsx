// @vitest-environment jsdom
// 战役十 C4-1（D179）：布局红线断言——写作助手页签仍 3 个、预检/发布面板落在既有页签容器、
// 新面板（platform-rubric-preview / reader-perspective-panel）内嵌已有面板，不占 main 槽。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const mocks = vi.hoisted(() => ({
  chapters: vi.fn(), reviewRounds: vi.fn(), reviewConfirm: vi.fn(), reviewReopen: vi.fn(),
  reviewGoalSnapshot: vi.fn(), reviewGoalCheck: vi.fn(), chapterDetail: vi.fn(), revisionPreview: vi.fn(), revisionApply: vi.fn(),
  reviewReader: vi.fn(), reviewRun: vi.fn(), reviewDispose: vi.fn(),
  goldenThree: vi.fn(), openingPlan: vi.fn(), payoffLoop: vi.fn(), foreshadowCross: vi.fn(), tensionPolicy: vi.fn(),
  platformRubric: vi.fn(), saveOpeningPlan: vi.fn()
}))
vi.mock('../client/src/api', () => ({
  polishApi: { preview: vi.fn(), apply: vi.fn(), deslopProposal: vi.fn() },
  styleSampleApi: { list: vi.fn(), add: vi.fn(), rate: vi.fn(), remove: vi.fn() },
  reviewProposalApi: { create: vi.fn(), detail: vi.fn(), adopt: vi.fn(), reject: vi.fn() },
  campaign7Api: {
    goldenThree: mocks.goldenThree, openingPlan: mocks.openingPlan, payoffLoop: mocks.payoffLoop,
    foreshadowCross: mocks.foreshadowCross, tensionPolicy: mocks.tensionPolicy, platformRubric: mocks.platformRubric,
    saveOpeningPlan: mocks.saveOpeningPlan
  },
  novelApi: {
    chapters: mocks.chapters, reviewRounds: mocks.reviewRounds, reviewConfirm: mocks.reviewConfirm, reviewReopen: mocks.reviewReopen,
    reviewGoalSnapshot: mocks.reviewGoalSnapshot, reviewGoalCheck: mocks.reviewGoalCheck, chapterDetail: mocks.chapterDetail,
    revisionPreview: mocks.revisionPreview, revisionApply: mocks.revisionApply, reviewReader: mocks.reviewReader,
    reviewRun: mocks.reviewRun, reviewDispose: mocks.reviewDispose
  }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { GoldenThreePanel } from '../client/src/components/GoldenThreePanel'
import { ReviewPanel } from '../client/src/components/ReviewPanel'

const src = (rel: string): string => readFileSync(join(__dirname, '..', rel), 'utf8')
const metric = (value: number | null, pass: boolean) => ({ value, threshold: '18–90', pass, reason: pass ? 'ok' : 'bad' })

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('C4-1 布局红线：写作助手页签与面板落位', () => {
  it('WorkspaceTabs 仍只有 3 个页签（write|check|versions）', () => {
    const tabs = src('client/src/pages/chapter/WorkspaceTabs.tsx')
    const m = /const tabs[^\n]*=\s*\[(.*)\]\s*$/m.exec(tabs)
    expect(m).toBeTruthy()
    const entries = (m?.[1] ?? '').match(/\['/g) ?? []
    expect(entries).toHaveLength(3)
    expect(tabs).toContain("['write'")
    expect(tabs).toContain("['check'")
    expect(tabs).toContain("['versions'")
  })

  it('ExecutionPanel：PrewritePanel 在 write 容器、PublishKitPanel 在 check 容器', () => {
    const panel = src('client/src/pages/chapter/ExecutionPanel.tsx')
    const writeAt = panel.indexOf("<div hidden={tab !== 'write'}>")
    const checkAt = panel.indexOf("<div hidden={tab !== 'check'}>")
    const versionsAt = panel.indexOf("<div hidden={tab !== 'versions'}>")
    const prewriteAt = panel.indexOf('<PrewritePanel')
    const publishAt = panel.indexOf('<PublishKitPanel')
    expect(writeAt).toBeGreaterThan(-1)
    expect(checkAt).toBeGreaterThan(writeAt)
    expect(versionsAt).toBeGreaterThan(checkAt)
    expect(prewriteAt).toBeGreaterThan(writeAt)
    expect(prewriteAt).toBeLessThan(checkAt)
    expect(publishAt).toBeGreaterThan(checkAt)
    expect(publishAt).toBeLessThan(versionsAt)
    // 不新占页签：ExecutionPanel 自身不渲染 tab 按钮
    expect(panel).not.toContain('role="tab"')
    // 工作台与对话/编辑区同时可用：章节执行页同时挂载 EditorPane 与 ExecutionPanel
    const page = src('client/src/pages/ChapterExecutionPage.tsx')
    expect(page).toContain('EditorPane')
    expect(page).toContain('ExecutionPanel')
  })

  it('StatsPage 中 GoldenThreePanel / QualityTrendPanel / ReviewPanel 仍挂在既有统计页内', () => {
    const stats = src('client/src/pages/StatsPage.tsx')
    expect(stats).toContain('<QualityTrendPanel')
    expect(stats).toContain('<GoldenThreePanel')
    expect(stats).toContain('<ReviewPanel')
    expect(stats).not.toContain('data-testid="main-slot"')
  })
})

describe('C4-1 布局红线：新面板内嵌已有面板（不占 main 槽）', () => {
  it('platform-rubric-preview 在 golden-three-panel 内；reader-perspective-panel 在 review-panel 内', async () => {
    mocks.goldenThree.mockResolvedValue({
      summary: {
        pass: true, totalIssues: 0, chapterCount: 1,
        hookRate: metric(1, true), goldenFingerReveal: metric(1, true), avgDialogueRatio: metric(0.2, true), issues: []
      },
      thresholdVerdict: { counts: { p0: 0, p1: 0, p2: 0 }, verdict: 'enter_human_review', lowDensity: false },
      chapters: []
    })
    mocks.openingPlan.mockResolvedValue({ plan: null, templates: [], hookTypes: [], suggestions: [] })
    mocks.payoffLoop.mockResolvedValue({ summary: { cycleCount: 0, payoffChapters: 0, maxDrought: 0, intensityTrend: 'insufficient' }, cycles: [], issues: [] })
    mocks.foreshadowCross.mockResolvedValue({ summary: { total: 0, open: 0, closed: 0, invalid: 0 }, rows: [] })
    mocks.tensionPolicy.mockResolvedValue({ policy: { version: 1, volumes: [] }, evaluation: [] })
    mocks.platformRubric.mockResolvedValue({
      platform: 'fanqie', platformName: '番茄小说', known: true, notice: '经验基线、非官方', verdict: 'APPROVE',
      evaluatedChapters: 1, counts: { block: 0, warn: 0, info: 0, blocking: 0 }, findings: []
    })
    mocks.chapters.mockResolvedValue({ chapters: [{ id: 3, title: '第一章', status: 'written' }] })
    mocks.reviewRounds.mockResolvedValue({
      ok: true, novelId: 7,
      rounds: [{
        id: 1, novelId: 7, chapterId: 3, chapterNo: 1, fingerprint: 'fp', strict: false, status: 'open',
        counts: { total: 0, block: 0, warn: 0, info: 0, blocking: 0 }, createdAt: '', updatedAt: '',
        findings: [], verdict: 'APPROVE', veto: [], rubricScores: {}, layers: {
          heuristic: { score: 80, scope: 'heuristic_observation', note: '观察参考' },
          gate: { pass: true, blocking: false, issues: [], scope: 'deterministic_gate' },
          semantic: { verdict: 'APPROVE', scope: 'semantic_review' },
          blocking: false, blockingReason: 'none'
        }
      }]
    })
    mocks.reviewGoalSnapshot.mockResolvedValue({ ok: true, novelId: 7, snapshot: null })
    mocks.chapterDetail.mockResolvedValue({ chapter: { id: 3, content: '他推开门。' } })
    mocks.reviewReader.mockResolvedValue({ ok: true, degraded: false, review: null, findings: [], consensus: [], coverage: { level: 'single_session', label: 'x' } })

    wrap(
      <main className="main-scroll">
        <div className="page">
          <GoldenThreePanel novelId={7} />
        </div>
        <div className="page">
          <ReviewPanel novelId={7} />
        </div>
      </main>
    )
    const rubric = await waitFor(() => screen.getByTestId('platform-rubric-preview'))
    expect(rubric.closest('[data-testid="golden-three-panel"]')).toBeTruthy()
    expect(rubric.closest('main')).toBeTruthy()
    expect(rubric.parentElement?.tagName.toLowerCase()).not.toBe('main')

    await waitFor(() => expect((screen.getByRole('button', { name: '看最近记录' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '看最近记录' }))
    const reader = await waitFor(() => screen.getByTestId('reader-perspective-panel'))
    expect(reader.closest('[data-testid="review-panel"]')).toBeTruthy()
    expect(reader.closest('main')).toBeTruthy()
    expect(reader.parentElement?.tagName.toLowerCase()).not.toBe('main')
  })
})
