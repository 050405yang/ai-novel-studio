// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { useChapterWorkspace } from '../client/src/pages/chapter/hooks/useChapterWorkspace'

const m = vi.hoisted(() => ({
  confirm: vi.fn(), review: vi.fn(), backfill: vi.fn(), request: vi.fn(), generate: vi.fn(),
  selected: (id: number) => { void id }, patch: vi.fn(), suggest: vi.fn(), candidates: vi.fn()
}))
vi.mock('react-router-dom', () => ({ useParams: () => ({ novelId: '9' }), useNavigate: vi.fn(), useSearchParams: () => [new URLSearchParams()] }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({
  invalidateQueries: vi.fn(),
  getQueryData: () => ({ chapters: [{ id: 2 }, { id: 3 }] })
}) }))
vi.mock('../client/src/components/PromptDialog', () => ({ usePrompt: () => ({}) }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({}) }))
vi.mock('../client/src/components/useConfirm', () => ({ useConfirm: () => [m.confirm, null] }))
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
vi.mock('../client/src/pages/chapter/hooks/useChapterFileOps', () => ({ useChapterFileOps: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterDraftGuard', () => ({ useChapterDraftGuard: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useChapterNavigation', () => ({ useChapterNavigation: () => ({}) }))
vi.mock('../client/src/pages/chapter/hooks/useCreateChapter', () => ({ useCreateChapter: () => vi.fn() }))
vi.mock('../client/src/api', () => ({
  generateChapterSse: m.generate,
  novelApi: {
    chapterPatch: m.patch, aiAction: m.suggest, generateCandidates: m.candidates,
    chapterDetail: vi.fn(), createVersion: vi.fn()
  }
}))
import { novelApi } from '../client/src/api'

function gate() {
  let resolve!: (data?: unknown) => void
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function mount(editor = false) {
  const view = renderHook(useChapterWorkspace)
  act(() => m.selected(2))
  act(() => view.result.current.setContent('手写稿'))
  if (editor) {
    const doc = { toString: () => '手写稿' }
    const editorView = { state: { doc, selection: { main: { head: 3 } } } }
    Object.assign(view.result.current.editorRef, { current: { view: editorView } })
  }
  return view.result
}
async function authorize(result: ReturnType<typeof mount>) {
  await act(async () => result.current.generate())
  const confirm = m.confirm.mock.calls.at(-1)?.[0].action
  expect(confirm).toBeTypeOf('function')
  return confirm as () => void
}
beforeEach(() => { m.generate.mockImplementation(() => gate().promise) })
afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('保存和章节模型任务的同步互斥', () => {
  it('同帧内，先开始的手写保存优先于已弹出的生成确认，保存成功后可再次生成', async () => {
    const result = mount()
    const confirm = await authorize(result)
    const saved = gate()
    m.patch.mockReturnValue(saved.promise)
    await act(async () => {
      void result.current.saveContent().catch(() => {})
      confirm()
    })
    expect(m.generate).not.toHaveBeenCalled()
    expect(m.patch).toHaveBeenCalledTimes(1)
    expect(result.current.content).toBe('手写稿')
    await act(async () => saved.resolve())
    expect(result.current.savedContentRef.current).toBe('手写稿')
    const retry = await authorize(result)
    act(() => retry())
    expect(m.generate).toHaveBeenCalledTimes(1)
  })

  it('生成中按保存不标脏、不误报保存失败，且不会写入生成中的片段', async () => {
    const result = mount()
    const confirm = await authorize(result)
    await act(async () => {
      confirm()
      await expect(result.current.saveContent()).rejects.toThrow('生成期间')
    })
    expect(m.patch).not.toHaveBeenCalled()
    expect(result.current.session.saveError).toBeNull()
    expect(result.current.dirtyRef.current).toBe(false)
  })

  it.each(['network', 'conflict', 'rejected'])('保存失败 %s 后先处理原稿，禁止另发生成请求', async fail => {
    const result = mount()
    const error = Object.assign(new Error('保存失败'), { status: fail === 'network' ? 0 : fail === 'conflict' ? 409 : 422 })
    m.patch.mockRejectedValue(error)
    await act(async () => { await expect(result.current.saveContent()).rejects.toBe(error) })
    await act(async () => result.current.generate())
    expect(m.confirm).not.toHaveBeenCalled()
    expect(result.current.content).toBe('手写稿')
  })

  it.each(['修句', '审核', '候选', '光标续写'])('%s 和旧生成确认同帧触发时只允许首个请求', async task => {
    const result = mount(true)
    const confirm = await authorize(result)
    for (const call of [m.request, m.review, m.candidates, m.suggest]) call.mockReturnValue(gate().promise)
    await act(async () => {
      if (task === '修句') void result.current.requestAi('修句')
      if (task === '审核') void result.current.actions.withBusy('review', m.review)
      if (task === '候选') void result.current.candidates.generateCandidates(2)
      if (task === '光标续写') void result.current.suggestion.suggestContinue()
      confirm()
    })
    expect([m.request, m.review, m.candidates, m.suggest].flatMap(call => call.mock.calls)).toHaveLength(1)
    expect(m.generate).not.toHaveBeenCalled()
  })

  it('生成抢先拿到授权，挡住同一帧的其他模型任务', async () => {
    const result = mount(true)
    const confirm = await authorize(result)
    await act(async () => {
      confirm()
      void result.current.requestAi('修句')
      void result.current.actions.withBusy('review', m.review)
      void result.current.candidates.generateCandidates(2)
      void result.current.suggestion.suggestContinue()
    })
    expect(m.generate).toHaveBeenCalledTimes(1)
    for (const call of [m.request, m.review, m.candidates, m.suggest]) expect(call).not.toHaveBeenCalled()
  })

  it('取消光标续写可同帧重试，旧请求迟到不能让正文生成抢占新请求', async () => {
    const result = mount(true)
    const old = gate(), current = gate()
    m.suggest.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    await act(async () => { void result.current.suggestion.suggestContinue() })
    await act(async () => {
      result.current.suggestion.resetSuggestion()
      void result.current.suggestion.suggestContinue()
      old.resolve({ content: '旧' })
    })
    expect(m.suggest).toHaveBeenCalledTimes(2)
    await act(async () => result.current.generate())
    expect(m.confirm).not.toHaveBeenCalled()
    await act(async () => current.resolve({ content: '新' }))
    expect(result.current.suggestion.suggestion?.text).toBe('新')
    await authorize(result)
  })
})

describe('生成回执不确定时保护手写稿', () => {
  it.each(['conflict', 'version-failure', 'server-failure', 'eof', 'error', 'aborted-clean'])('%s 后静默保存不得覆盖服务端正文', async mode => {
    const result = mount()
    result.current.savedContentRef.current = mode === 'aborted-clean' ? '手写稿' : '上次已保存'
    vi.mocked(novelApi.chapterDetail).mockImplementation(async () => {
      if (mode === 'server-failure') throw Error('核对失败')
      return { chapter: { content: '另一份新稿' } } as never
    })
    vi.mocked(novelApi.createVersion).mockRejectedValue(Error('版本失败'))
    m.generate.mockImplementation(async (_id, _cid, callbacks) => {
      if (mode === 'eof') return
      if (mode === 'error') return callbacks.onError('连接中断')
      if (mode === 'version-failure' || mode === 'aborted-clean') {
        await callbacks.onAborted({ localFallback: true, content: '未确认片段' })
      } else {
        await callbacks.onDone({ content: '未采用', persisted: false, usage: {}, wordCount: 3 })
      }
    })
    const confirm = await authorize(result)
    await act(async () => confirm())
    expect(result.current.content).toBe(mode === 'aborted-clean' ? '未确认片段' : '手写稿')
    expect(result.current.session.hasConflict).toBe(true)
    if (mode === 'conflict') expect(result.current.savedContentRef.current).toBe('上次已保存')
    await act(async () => { await result.current.saveContent({ silent: true }).catch(() => {}) })
    expect(m.patch).not.toHaveBeenCalled()
  })

  it('只有确实落库的生成结果才清除被替换手写稿的待计字数', async () => {
    const result = mount()
    result.current.session.humanDeltaRef.current = 7
    result.current.session.aiDeltaRef.current = 3
    m.generate.mockImplementation(async (_id, _cid, events) => {
      await events.onDone({ content: '生成已落库', usage: {}, wordCount: 5 })
    })
    const confirm = await authorize(result)
    await act(async () => confirm())
    expect(result.current.session.humanDeltaRef.current).toBe(0)
    expect(result.current.session.aiDeltaRef.current).toBe(0)
    expect(result.current.session.hasPendingDraft()).toBe(false)
    await act(async () => result.current.saveContent({ silent: true }))
    expect(m.patch).not.toHaveBeenCalled()
  })

  it('同步冲突需先保留草稿，确认载入最新正文后才允许再次生成', async () => {
    const result = mount()
    act(() => result.current.session.markConflict('服务器正文已变化'))
    const saved = gate()
    vi.mocked(novelApi.createVersion).mockReturnValue(saved.promise as never)
    vi.mocked(novelApi.chapterDetail).mockResolvedValue({ chapter: { content: '已同步' } } as never)
    await act(async () => {
      void result.current.session.resolveConflict()
      await result.current.generate()
    })
    expect(m.confirm).not.toHaveBeenCalled()
    expect(novelApi.createVersion).toHaveBeenCalledWith(9, 2, expect.any(String), '手写稿')
    await act(async () => saved.resolve())
    expect(result.current.content).toBe('已同步')
    expect(result.current.session.hasConflict).toBe(false)
    await authorize(result)
  })
})
