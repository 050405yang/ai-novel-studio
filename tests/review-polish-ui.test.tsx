// @vitest-environment jsdom
// 战役三（D169）：润色三批面板 diff/应用 与 风格样本面板
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const mocks = vi.hoisted(() => ({
  preview: vi.fn(), apply: vi.fn(), list: vi.fn(), add: vi.fn(), rate: vi.fn(), remove: vi.fn(),
  chapters: vi.fn(), reviewRounds: vi.fn(), reviewConfirm: vi.fn(), reviewReopen: vi.fn(),
  reviewGoalSnapshot: vi.fn(), reviewGoalCheck: vi.fn(), chapterDetail: vi.fn(), revisionPreview: vi.fn(), revisionApply: vi.fn()
}))
vi.mock('../client/src/api', () => ({
  polishApi: { preview: mocks.preview, apply: mocks.apply, deslopProposal: vi.fn() },
  styleSampleApi: { list: mocks.list, add: mocks.add, rate: mocks.rate, remove: mocks.remove },
  reviewProposalApi: { create: vi.fn(), detail: vi.fn(), adopt: vi.fn(), reject: vi.fn() },
  novelApi: {
    chapters: mocks.chapters, reviewRounds: mocks.reviewRounds, reviewConfirm: mocks.reviewConfirm, reviewReopen: mocks.reviewReopen,
    reviewGoalSnapshot: mocks.reviewGoalSnapshot, reviewGoalCheck: mocks.reviewGoalCheck, chapterDetail: mocks.chapterDetail,
    revisionPreview: mocks.revisionPreview, revisionApply: mocks.revisionApply, reviewRun: vi.fn(), reviewDispose: vi.fn()
  }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { PolishPanel } from '../client/src/pages/chapter/PolishPanel'
import { StyleSamplesPanel } from '../client/src/workspace/StyleSamplesPanel'
import { ReviewPanel } from '../client/src/components/ReviewPanel'

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('战役三 前端面板', () => {
  it('润色三批：预览 diff 后应用并提示写入正文', async () => {
    mocks.preview.mockResolvedValue({
      ok: true, before: '他缓缓抬头。', after: '他慢慢抬头。', changed: true,
      changes: [{ batch: 'expression', rule: 'AI 腔词「缓缓」→「慢慢」', from: '缓缓', to: '慢慢' }],
      diff: { lines: [{ type: 'del', text: '他缓缓抬头。' }, { type: 'add', text: '他慢慢抬头。' }], added: 1, removed: 1 }
    })
    mocks.apply.mockResolvedValue({ ok: true, changed: true, content: '他慢慢抬头。', wordCount: 5, versionId: 9 })
    wrap(<PolishPanel novelId={7} chapterId={3} />)
    fireEvent.click(screen.getByRole('button', { name: '打开润色' }))
    fireEvent.click(screen.getByRole('button', { name: '预览润色 diff' }))
    await waitFor(() => expect(mocks.preview).toHaveBeenCalledWith(7, 3, ['expression', 'rhythm', 'platform']))
    expect(screen.getByText(/预览完成：1 处改动/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /应用润色/ }))
    await waitFor(() => expect(mocks.apply).toHaveBeenCalled())
    expect(mocks.apply.mock.calls[0][2]).toMatchObject({ batches: ['expression', 'rhythm', 'platform'], expectedContent: '他缓缓抬头。' })
    expect(screen.getByText(/已应用并写入正文/)).toBeTruthy()
  })

  it('风格样本面板：7 场景展示、空态与添加样本', async () => {
    mocks.list.mockResolvedValue({
      ok: true,
      sceneTypes: [
        { key: 'dialogue', label: '对话' }, { key: 'battle', label: '战斗' }, { key: 'environment', label: '环境' },
        { key: 'psychology', label: '心理' }, { key: 'narrative', label: '叙事推进' }, { key: 'emotional', label: '情感爆发' }, { key: 'suspense', label: '悬疑' }
      ],
      samples: []
    })
    mocks.add.mockResolvedValue({ ok: true, sample: { id: 1 } })
    wrap(<StyleSamplesPanel novelId={7} />)
    await waitFor(() => expect(screen.getByText('风格样本（7 场景）')).toBeTruthy())
    expect(screen.getByRole('button', { name: /悬疑/ })).toBeTruthy()
    expect(screen.getByText('还没有风格样本。')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText(/样本段落/), { target: { value: '他握紧刀，呼吸压低。' } })
    fireEvent.click(screen.getByRole('button', { name: '添加样本' }))
    await waitFor(() => expect(mocks.add).toHaveBeenCalled())
    expect(mocks.add.mock.calls[0][1]).toMatchObject({ sceneType: 'narrative', text: '他握紧刀，呼吸压低。' })
  })

  // 战役六（D175）：审读结论口径/确认按钮/证据定位/按段修稿合同预览与应用
  it('审读闭环：verdict/veto + 确认采纳 + 证据定位 + 修稿合同预览应用', async () => {
    const finding = {
      id: 11, roundId: 1, novelId: 7, chapterId: 3, chapterNo: 1, module: 'plot', code: 'PLOT_HOLE', severity: 'block', blocking: true,
      message: '门外来人缺少铺垫', quote: '门外有人。', fixHint: '补一句脚步声', disposition: 'pending', reason: '', inherited: false,
      createdAt: '', updatedAt: '', findingId: 'ch-3-abcdef012345', stableFactKey: 'plot:PLOT_HOLE:abc', status: 'open', origin: 'ai',
      authorReopened: false, followUp: ''
    }
    mocks.chapters.mockResolvedValue({ chapters: [{ id: 3, title: '第一章', status: 'written' }] })
    mocks.reviewRounds.mockResolvedValue({
      ok: true, novelId: 7,
      rounds: [{
        id: 1, novelId: 7, chapterId: 3, chapterNo: 1, fingerprint: 'fp', strict: false, status: 'open',
        counts: { total: 1, block: 1, warn: 0, info: 0, blocking: 1 }, createdAt: '', updatedAt: '', findings: [finding],
        verdict: 'REJECT', veto: [{ key: 'hard_plot_hole', label: '硬伤断裂', hit: true, quote: '门外有人。' }], rubricScores: { selling_point: 70 }
      }]
    })
    mocks.reviewGoalSnapshot.mockResolvedValue({ ok: true, novelId: 7, snapshot: null })
    mocks.chapterDetail.mockResolvedValue({ chapter: { id: 3, content: '他推开门。门外有人。' } })
    mocks.reviewConfirm.mockResolvedValue({
      ok: true,
      confirmation: { id: 1, novelId: 7, chapterId: 3, findingId: 'ch-3-abcdef012345', action: 'apply', origin: 'author', authorReopened: false, followUp: 'fixed', reason: '', contentHash: 'h', staleNeedsReview: false, createdAt: '', updatedAt: '' },
      finding: { ...finding, status: 'confirmed', origin: 'author', disposition: 'fixed', followUp: 'fixed' }
    })
    mocks.revisionPreview.mockResolvedValue({
      ok: true, errors: [], units: [{ index: 1, text: '他推开门。' }, { index: 2, text: '门外有人。' }],
      before: '他推开门。\n\n门外有人。', after: '他推开木门。\n\n门外有人。', changed: true,
      fidelity: { ok: true, checkedNames: 1, missingNames: [], missingQuotes: [], changedNumbers: [] },
      length: { before: 10, after: 11, ratio: 1.1, inRange: true, minRatio: 0.7, maxRatio: 1.3 },
      applied: [{ target: 1, action: 'replace', text: '他推开木门。' }], skipped: [],
      diff: { lines: [{ type: 'del', text: '他推开门。' }, { type: 'add', text: '他推开木门。' }] }, contentHash: 'hash-1'
    })
    mocks.revisionApply.mockResolvedValue({
      ok: true, changed: true, content: '他推开木门。\n\n门外有人。', wordCount: 11, versionId: 21,
      length: { before: 10, after: 11, ratio: 1.1, inRange: true, minRatio: 0.7, maxRatio: 1.3 },
      fidelity: { ok: true, checkedNames: 1, missingNames: [], missingQuotes: [], changedNumbers: [] },
      applied: [{ target: 1, action: 'replace', text: '他推开木门。' }], skipped: [], diff: { lines: [] }
    })
    wrap(<ReviewPanel novelId={7} />)
    await waitFor(() => expect(mocks.chapters).toHaveBeenCalled())
    await waitFor(() => expect((screen.getByRole('button', { name: '看最近记录' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '看最近记录' }))
    await waitFor(() => expect(screen.getByTestId('review-verdict')).toBeTruthy())
    expect(screen.getByTestId('review-verdict').textContent).toContain('退回 REJECT')
    expect(screen.getByTestId('review-verdict').textContent).toContain('硬伤断裂')
    fireEvent.click(screen.getByTestId('review-quote-locate'))
    await waitFor(() => expect(screen.getByTestId('review-quote-highlight')).toBeTruthy())
    expect(screen.getByTestId('review-quote-highlight').querySelector('mark')?.textContent).toBe('门外有人。')
    fireEvent.click(screen.getAllByTestId('review-confirm-btn')[0])
    await waitFor(() => expect(mocks.reviewConfirm).toHaveBeenCalledWith(7, 11, { action: 'apply', reason: '' }))
    expect(screen.getByText('已确认采纳（apply）')).toBeTruthy()
    fireEvent.change(screen.getByTestId('revision-contract-input'), {
      target: { value: JSON.stringify({ authorGuidance: '动作提前', instructions: [{ target: 1, action: 'replace', text: '他推开木门。', skipped: false }] }) }
    })
    fireEvent.click(screen.getByTestId('revision-preview-btn'))
    await waitFor(() => expect(mocks.revisionPreview).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByTestId('revision-preview')).toBeTruthy())
    expect(screen.getByTestId('revision-preview').textContent).toContain('校验通过')
    await waitFor(() => expect((screen.getByTestId('revision-apply-btn') as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByTestId('revision-apply-btn'))
    await waitFor(() => expect(mocks.revisionApply).toHaveBeenCalled())
    expect(mocks.revisionApply.mock.calls[0][2]).toMatchObject({ expectedContentHash: 'hash-1' })
    await waitFor(() => expect(screen.getByText(/已应用修稿/)).toBeTruthy())
  })
})
