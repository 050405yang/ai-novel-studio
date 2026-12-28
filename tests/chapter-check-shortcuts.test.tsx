// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useChapterWorkspace } from '../client/src/pages/chapter/hooks/useChapterWorkspace'

const m = vi.hoisted(() => ({
  confirm: vi.fn(), review: vi.fn(), backfill: vi.fn(), request: vi.fn(), generate: vi.fn(),
  content: '', selected: (id: number) => { void id }, stream: false, busy: false
}))
vi.mock('react-router-dom', () => ({ useParams: () => ({ novelId: '9' }), useNavigate: vi.fn(), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }))
vi.mock('../client/src/components/PromptDialog', () => ({ usePrompt: () => ({}) }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({}) }))
vi.mock('../client/src/components/useConfirm', () => ({ useConfirm: () => [m.confirm, null] }))
vi.mock('../client/src/pages/chapter/hooks/useEditorSession', () => ({ useEditorSession: () => ({
  content: m.content, readContent: () => m.content
}) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterLoader', () => ({ useChapterLoader: (options: {
  loadedChapterRef: { current: number | null }, selectedChapter: number | null
}) => {
  options.loadedChapterRef.current = options.selectedChapter
  return { contentLoading: false, contentError: null }
} }))
vi.mock('../client/src/pages/chapter/hooks/useChapterList', () => ({ useChapterList: (options: { onSelect: typeof m.selected }) => {
  m.selected = options.onSelect
  return { list: [{ id: 2 }, { id: 3 }] }
} }))
vi.mock('../client/src/pages/chapter/hooks/useChapterActions', () => ({ useChapterActions: ({ feedback }: { feedback: object }) =>
  ({ ...feedback, runReview: m.review }) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterArtifacts', () => ({ useChapterArtifacts: () => ({ backfill: m.backfill }) }))
vi.mock('../client/src/pages/chapter/hooks/useAiDrafts', () => ({ useAiDrafts: () => ({ request: m.request, running: null }) }))
vi.mock('../client/src/pages/chapter/hooks/useGenerationController', () => ({ useGenerationController: () => ({ streaming: m.stream, generate: m.generate }) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterCandidates', () => ({ useChapterCandidates: () => ({ candidatesBusy: m.busy }) }))
vi.mock('../client/src/pages/chapter/hooks/useSuggestion', () => ({ useSuggestion: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterFileOps', () => ({ useChapterFileOps: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterDraftGuard', () => ({ useChapterDraftGuard: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterNavigation', () => ({ useChapterNavigation: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useCreateChapter', () => ({ useCreateChapter: () => vi.fn() }))

beforeEach(() => { m.content = '河上有雾'; m.stream = false; m.busy = false })
afterEach(() => { cleanup(); vi.resetAllMocks() })

function mount() {
  const view = renderHook(useChapterWorkspace)
  act(() => m.selected(2))
  return view
}
const press = (detail: string) => act(() => { window.dispatchEvent(new CustomEvent('app-shortcut', { detail })) })

describe('快捷键和修句共用章节任务保护', () => {
  it.each(['review', 'backfill'] as const)('%s 先说明范围与费用，单次确认只执行一次', async key => {
    const { result } = mount()
    press(key)
    expect(m[key]).not.toHaveBeenCalled()
    expect(m.confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/正文.*模型.*费用/) }))
    expect(result.current.feedback.actionBusy).toBeNull()
    const confirm = m.confirm.mock.calls[0][0].action
    await act(async () => { confirm(); confirm() })
    expect(m[key]).toHaveBeenCalledTimes(1)
  })

  it.each(['chapter', 'text', 'streaming', 'candidates'])('%s 发生变化时确认失效', async change => {
    const { rerender } = mount()
    press('review')
    const confirm = m.confirm.mock.calls[0]?.[0].action
    expect(confirm).toBeTypeOf('function')
    if (change === 'chapter') { act(() => m.selected(3)); act(() => m.selected(2)) }
    if (change === 'text') m.content += '。'
    if (change === 'streaming') m.stream = true
    if (change === 'candidates') m.busy = true
    rerender()
    await act(async () => confirm())
    expect(m.review).not.toHaveBeenCalled()
  })

  it('同一帧修句、回灌和重复修句只会调一次模型', async () => {
    const { result } = mount()
    press('backfill')
    const confirm = m.confirm.mock.calls[0]?.[0].action
    await act(async () => {
      void result.current.requestAi('修句')
      void result.current.requestAi('修句')
      confirm?.()
    })
    expect(m.request).toHaveBeenCalledTimes(1)
    expect(m.backfill).not.toHaveBeenCalled()
  })

  it('生成候选期间屏蔽审核、回灌、修句与再次生成', async () => {
    m.busy = true
    const { result } = mount()
    press('review')
    press('backfill')
    press('generate')
    await act(async () => result.current.requestAi('修句'))
    expect(m.confirm).not.toHaveBeenCalled()
    for (const call of [m.review, m.backfill, m.generate, m.request]) expect(call).not.toHaveBeenCalled()
  })
})
