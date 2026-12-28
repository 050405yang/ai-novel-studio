// @vitest-environment jsdom
// 战役二（D168）：章节材料面板 / 资源面板可增改 / 沉淀候选面板
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

const m = vi.hoisted(() => ({
  materialsGet: vi.fn(), addSupp: vi.fn(), delSupp: vi.fn(), refine: vi.fn(), backfill: vi.fn(),
  characters: vi.fn(), charCreate: vi.fn(), charPatch: vi.fn(), detail: vi.fn(), patchNovel: vi.fn(),
  worldEntries: vi.fn(), worldCreate: vi.fn(), worldPatch: vi.fn(), styleList: vi.fn(),
  cands: vi.fn(), adopt: vi.fn(), reject: vi.fn(), batch: vi.fn(), runs: vi.fn(), settings: vi.fn(), run: vi.fn(),
  chapters: vi.fn(), preview: vi.fn(), confirm: vi.fn()
}))
vi.mock('../client/src/api', () => ({
  chapterMaterialsApi: { get: m.materialsGet, addSupplement: m.addSupp, deleteSupplement: m.delSupp },
  novelApi: {
    chapterRefine: m.refine, backfill: m.backfill, characters: m.characters,
    characterCreate: m.charCreate, characterPatch: m.charPatch, detail: m.detail, patch: m.patchNovel
  },
  bookCoreApi: { worldEntries: m.worldEntries, worldEntryCreate: m.worldCreate, worldEntryPatch: m.worldPatch },
  styleApi: { list: m.styleList },
  settleApi: {
    chapters: m.chapters, preview: m.preview,
    candidates: m.cands, adopt: m.adopt, reject: m.reject, batch: m.batch, runs: m.runs,
    settings: m.settings, run: m.run, runDetail: vi.fn(), saveSettings: vi.fn(), manualStyleRule: vi.fn()
  }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('../client/src/components/useConfirm', () => ({ useConfirm: () => [m.confirm, null] }))

import { MaterialPanel } from '../client/src/pages/chapter/MaterialPanel'
import { ResourcePanel } from '../client/src/pages/chapter/ResourcePanel'
import { SettlePanel } from '../client/src/workspace/SettlePanel'

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

const sections = [
  { key: 'task_outline', index: 1, label: '本章任务与确认细纲', completeness: 'full', chars: 80, tokens: 40, sources: ['chapter.goal_json'], segments: [], supplements: [], fillLabel: '去细化本章', fillAction: 'refine', fillHint: '' },
  { key: 'facts_continuity', index: 3, label: '当前事实与连续性', completeness: 'empty', chars: 0, tokens: 0, sources: [], segments: [], supplements: [], fillLabel: '状态回灌', fillAction: 'backfill', fillHint: '运行状态回灌' },
  { key: 'tentative_warnings', index: 9, label: '暂定与警告', completeness: 'empty', chars: 0, tokens: 0, sources: [], segments: [], supplements: [], fillLabel: '补充提醒', fillAction: 'supplement', fillHint: '补充提醒' }
]

describe('战役二 章节前端', () => {
  it('本章材料：缺段高亮 + 补齐按钮触发 backfill + 保存补充材料', async () => {
    m.materialsGet.mockResolvedValue({
      ok: true, sections, counts: { full: 1, partial: 0, empty: 2 }, supplements: [], totalTokens: 40, budgetLimit: 12000,
      availableSections: sections.map((s) => ({ key: s.key, label: s.label }))
    })
    m.backfill.mockResolvedValue({ ok: true })
    m.addSupp.mockResolvedValue({ ok: true, supplement: { id: 1 } })
    wrap(<MaterialPanel novelId={7} chapterId={3} />)
    fireEvent.click(screen.getByRole('button', { name: '查看十段材料' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '状态回灌' })).toBeTruthy())
    expect(screen.getAllByText('缺段').length).toBeGreaterThanOrEqual(1)
    fireEvent.click(screen.getByRole('button', { name: '状态回灌' }))
    expect(m.backfill).not.toHaveBeenCalled()
    expect(m.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/已保存.*正文.*模型.*费用/) }))
    await act(async () => { m.confirm.mock.calls[0][0].action() })
    await waitFor(() => expect(m.backfill).toHaveBeenCalledWith(7, 3))
    await waitFor(() => expect(screen.getByRole('button', { name: '状态回灌' })).toBeTruthy())
    fireEvent.change(screen.getByLabelText('补充材料段落'), { target: { value: 'tentative_warnings' } })
    fireEvent.change(screen.getByPlaceholderText(/手工补充材料/), { target: { value: '本章注意节奏' } })
    fireEvent.click(screen.getByRole('button', { name: '保存补充材料' }))
    await waitFor(() => expect(m.addSupp).toHaveBeenCalled())
    expect(m.addSupp.mock.calls[0][2]).toMatchObject({ sectionKey: 'tentative_warnings', content: '本章注意节奏' })
  })

  it('资源面板：角色/设定空态按钮可新增并写库；规则拆红线与写法', async () => {
    m.characters.mockResolvedValue({ characters: [] })
    m.worldEntries.mockResolvedValue({ ok: true, entries: [] })
    m.detail.mockResolvedValue({ novel: { constraints: [] } })
    m.styleList.mockResolvedValue({ assets: [] })
    m.charCreate.mockResolvedValue({ id: 1 })
    m.worldCreate.mockResolvedValue({ ok: true, entry: { id: 1 } })
    m.patchNovel.mockResolvedValue({ ok: true })
    const props = {
      novelId: 7, hidden: false, chapters: [], loading: false, error: null, selectedChapter: null,
      onSelectChapter: vi.fn(), onShowDetail: vi.fn(), onNewChapter: vi.fn(), onOpenWorkspace: vi.fn()
    }
    wrap(<ResourcePanel {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /角色/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: '填入新角色名' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '填入新角色名' }))
    fireEvent.click(screen.getByRole('button', { name: '添加' }))
    await waitFor(() => expect(m.charCreate).toHaveBeenCalled())
    expect(m.charCreate.mock.calls[0][1]).toMatchObject({ name: '新角色' })

    fireEvent.click(screen.getByRole('button', { name: /设定/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: '开始新增设定' })).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: '开始新增设定' }))
    fireEvent.click(screen.getByRole('button', { name: '新增设定' }))
    await waitFor(() => expect(m.worldCreate).toHaveBeenCalled())
    expect(m.worldCreate.mock.calls[0][1]).toMatchObject({ name: '新设定' })

    fireEvent.click(screen.getByRole('button', { name: /规则/ }))
    await waitFor(() => expect(screen.getByText('还没有写作红线。')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText('如：主角不能暴露身份'), { target: { value: '主角不能暴露身份' } })
    fireEvent.click(screen.getByRole('button', { name: '添加红线' }))
    await waitFor(() => expect(m.patchNovel).toHaveBeenCalled())
    const constraints = (m.patchNovel.mock.calls[0][1] as { constraints: Array<{ text: string; level: string }> }).constraints
    expect(constraints[0]).toMatchObject({ text: '主角不能暴露身份', level: 'must' })
  })

  it('沉淀候选：展示证据并可采纳', async () => {
    m.chapters.mockResolvedValue({ ok: true, chapters: [] })
    m.preview.mockResolvedValue({ ok: true, preview: {
      label: '世界书 · 楠木盒 · 事实', before: null, after: '楠木盒陈旧', operation: 'insert', revision: 'version-one'
    } })
    m.settings.mockResolvedValue({ ok: true, autoSettle: true })
    m.runs.mockResolvedValue({ ok: true, runs: [] })
    m.cands.mockResolvedValue({
      ok: true,
      candidates: [{
        id: 11, runId: 1, novelId: 7, chapterId: 3, kind: 'world_fact', op: 'add', payload: { entryName: '楠木盒' },
        evidenceQuote: '那只楠木盒很旧', evidenceChapterId: 3, evidenceOffset: 3, confidence: 0.7,
        status: 'pending', decidedAt: null, decisionNote: '', targetType: '', targetId: null, result: {}, createdAt: ''
      }]
    })
    m.adopt.mockResolvedValue({ ok: true })
    wrap(<SettlePanel novelId={7} />)
    await waitFor(() => expect(screen.getByText(/那只楠木盒很旧/)).toBeTruthy())
    fireEvent.click(screen.getByTestId('settle-preview'))
    await screen.findByText('楠木盒陈旧')
    expect(m.preview).toHaveBeenCalledWith(7, 11)
    fireEvent.click(screen.getByRole('button', { name: '采纳' }))
    await waitFor(() => expect(m.adopt).toHaveBeenCalledWith(7, 11, 'version-one'))
  })
})
