// @vitest-environment jsdom
import { useRef, useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useActionFeedback } from '../client/src/pages/chapter/hooks/useActionFeedback'
import { useChapterLoader } from '../client/src/pages/chapter/hooks/useChapterLoader'
import { useChapterNavigation } from '../client/src/pages/chapter/hooks/useChapterNavigation'
import { useCreateChapter } from '../client/src/pages/chapter/hooks/useCreateChapter'
import { useEditorSession } from '../client/src/pages/chapter/hooks/useEditorSession'

const api = vi.hoisted(() => ({
  chapterDetail: vi.fn(), chapterPatch: vi.fn(), chapterCreate: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: api, assetsApi: api }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const detail = (content: string, id = 10) => ({ chapter: { id, content } })
beforeEach(() => {
  api.chapterDetail.mockImplementation(async (id, chapter) => detail(chapter === 10 ? '原稿' + id : '', chapter))
  api.chapterPatch.mockResolvedValue({ ok: true })
  api.chapterCreate.mockResolvedValue({ id: 11 })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

// 只替换网络和模态输入。正文、保存、切章、创建和反馈使用页面上的真实 hook。
function mount(initialBook = 1) {
  const ask = vi.fn().mockResolvedValue('风起')
  const refresh = vi.fn().mockResolvedValue(true)
  const selected = vi.fn()
  const toast = vi.fn()
  const view = renderHook(({ book: novelId }) => {
    const [selectedChapter, setChapter] = useState(10)
    const feedback = useActionFeedback()
    const savedContentRef = useRef('')
    const dirtyRef = useRef(false)
    const loadedChapterRef = useRef<number | null>(null)
    const contentLoadingRef = useRef(false)
    const streamingRef = useRef(false)
    const editorRef = useRef(null)
    const refs = { novelId, selectedChapter, savedContentRef, dirtyRef, loadedChapterRef, contentLoadingRef }
    const session = useEditorSession({
      ...refs, streamingRef, editorRef, toast, notify: feedback.notify,
      invalidate: async () => {}, onActionError: feedback.setActionError
    })
    const loader = useChapterLoader({
      ...refs, setContent: session.setContent, onSwitchError: feedback.setActionError,
      resetSessionBits: () => { session.humanDeltaRef.current = 0; session.aiDeltaRef.current = 0 }
    })
    const { selectChapter, navigationSeq } = useChapterNavigation({
      novelId, selectedChapter, streamingRef, saveContent: session.saveContent,
      onError: feedback.setActionError, onStreaming: () => toast('info', '生成中'),
      onSelect: id => { selected(novelId, id); setChapter(id); feedback.setActionError(null) }
    })
    const create = useCreateChapter({
      novelId, selectedChapter, chapterCount: 1, feedback, askChapterTitle: ask,
      blocked: !!feedback.actionBusy || loader.contentLoading || !!loader.contentError || session.hasConflict,
      saveContent: session.saveContent, selectChapter, navigationSeq, refreshChapters: () => refresh(novelId),
      openState: loader.contentLoading ? 'loading' : loader.contentError ? 'failed' : 'ready'
    })
    const append = (text: string) => {
      session.setContent(old => old + text)
      session.humanDeltaRef.current += text.length
      dirtyRef.current = true
    }
    return { ...refs, session, feedback, loader, create, append, selectChapter, streamingRef }
  }, { initialProps: { book: initialBook } })
  return { ...view, ask, refresh, selected, toast }
}

describe('跨书及章节创建并发', () => {
  it('同章号切书又返回，迟到的旧内容和错误不能修改当前正文、保存快照或加载状态', async () => {
    const oldA = deferred<ReturnType<typeof detail>>()
    const oldB = deferred<ReturnType<typeof detail>>()
    const latest = deferred<ReturnType<typeof detail>>()
    api.chapterDetail.mockReturnValueOnce(oldA.promise).mockReturnValueOnce(oldB.promise).mockReturnValueOnce(latest.promise)
    const { result, rerender } = mount()
    rerender({ book: 2 })
    rerender({ book: 1 })
    expect(api.chapterDetail.mock.calls).toEqual([[1, 10], [2, 10], [1, 10]])
    await act(async () => { oldB.reject(Error('另一本书读取失败')) })
    expect(result.current.loader.contentLoading).toBe(true)
    expect(result.current.contentLoadingRef.current).toBe(true)
    expect(result.current.feedback.actionError).toBeNull()
    await act(async () => { latest.resolve(detail('新版')) })
    act(() => result.current.append('新字'))
    await act(async () => { oldA.resolve(detail('旧版')) })
    expect(result.current.session.content).toBe('新版新字')
    expect(result.current.savedContentRef.current).toBe('新版')
    expect(result.current.dirtyRef.current).toBe(true)
    expect(result.current.loader.contentLoading).toBe(false)
    expect(result.current.loader.contentError).toBeNull()
    await act(async () => { await result.current.session.saveContent() })
    expect(api.chapterPatch).toHaveBeenCalledWith(1, 10, expect.objectContaining({ expectedContent: '新版', content: '新版新字' }))
  })

  it.each(['标题', '保存', '新建'] as const)('在等待%s时切书，旧请求不得继续创建、抢焦点或刷新新书', async phase => {
    const gate = deferred<unknown>()
    const first = mount()
    await act(async () => {})
    if (phase === '标题') first.ask.mockReturnValueOnce(gate.promise)
    if (phase === '保存') api.chapterPatch.mockReturnValueOnce(gate.promise)
    if (phase === '新建') api.chapterCreate.mockReturnValueOnce(gate.promise)
    act(() => first.result.current.append('霜'))
    await act(async () => { first.result.current.create() })
    expect(first.result.current.feedback.actionBusy).toBe('chapter-create')
    // 此处模拟 ChapterWorkspace key={novelId}，旧组件卸载后第二本书重新挂载。
    first.unmount()
    const second = mount(2)
    await act(async () => {})
    act(() => second.result.current.append('雪'))
    await act(async () => { gate.resolve(phase === '标题' ? '旧书下一章' : { id: 11 }) })
    expect(api.chapterPatch).toHaveBeenCalledTimes(phase === '标题' ? 0 : 1)
    expect(api.chapterCreate).toHaveBeenCalledTimes(phase === '新建' ? 1 : 0)
    expect(first.refresh.mock.calls).toEqual(phase === '新建' ? [[1]] : [])
    expect(first.selected).not.toHaveBeenCalled()
    expect(first.toast).not.toHaveBeenCalled()
    expect(second.refresh).not.toHaveBeenCalled()
    expect(second.result.current.session.content).toBe('原稿2雪')
    expect(second.result.current.savedContentRef.current).toBe('原稿2')
    expect(second.result.current.dirtyRef.current).toBe(true)
    expect(second.result.current.feedback.actionBusy).toBeNull()
    expect(second.result.current.feedback.actionError).toBeNull()
    expect(second.result.current.feedback.actionMsg).toBeNull()
  })

  it('慢保存时继续写、连点新建及列表刷新中补写，按确认快照串行保存，只创建并打开一次', async () => {
    const first = deferred<void>()
    const second = deferred<void>()
    const refreshDone = deferred<boolean>()
    api.chapterPatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { result, ask, selected, refresh } = mount()
    refresh.mockReturnValueOnce(refreshDone.promise)
    await act(async () => {})
    act(() => result.current.append('风起'))
    const initialCreate = result.current.create
    await act(async () => { initialCreate(); initialCreate() })
    act(() => result.current.append('云'))
    await act(async () => { initialCreate(); first.resolve() })
    expect(api.chapterCreate).not.toHaveBeenCalled()
    expect(api.chapterPatch).toHaveBeenCalledTimes(2)
    await act(async () => { second.resolve() })
    expect(api.chapterCreate.mock.calls).toEqual([[1, { title: '风起', operationId: expect.any(String) }]])
    expect(refresh.mock.calls).toEqual([[1]])
    expect(selected).not.toHaveBeenCalled()
    act(() => result.current.append('又来了'))
    await act(async () => { initialCreate(); refreshDone.resolve(true) })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(api.chapterPatch.mock.calls.map(([book, chapter, body]) =>
      [book, chapter, body.expectedContent, body.content, body.humanWordsDelta])).toEqual([
      [1, 10, '原稿1', '原稿1风起', 2],
      [1, 10, '原稿1风起', '原稿1风起云', 1],
      [1, 10, '原稿1风起云', '原稿1风起云又来了', 3]
    ])
    expect(new Set(api.chapterPatch.mock.calls.map(call => call[2].operationId)).size).toBe(3)
    expect(api.chapterCreate).toHaveBeenCalledTimes(1)
    expect(selected.mock.calls).toEqual([[1, 11]])
    expect(result.current.selectedChapter).toBe(11)
    expect(result.current.session.content).toBe('')
    expect(result.current.feedback.actionMsg).toContain('打开新章')
    expect(result.current.feedback.actionError).toBeNull()
    expect(result.current.feedback.actionBusy).toBeNull()
  })

  it('新章已落库，等待期间补写内容保存冲突，应停留原章保留草稿，说明新章已存在', async () => {
    const creating = deferred<{ id: number }>()
    api.chapterCreate.mockReturnValueOnce(creating.promise)
    const { result, selected } = mount()
    await act(async () => {})
    await act(async () => { result.current.create() })
    act(() => result.current.append('这句不能丢'))
    api.chapterPatch.mockRejectedValueOnce(Object.assign(Error('版本不同'), { code: 'CHAPTER_CONTENT_CONFLICT' }))
    await act(async () => { creating.resolve({ id: 11 }) })
    expect(selected).not.toHaveBeenCalled()
    expect(result.current.selectedChapter).toBe(10)
    expect(result.current.session.content).toBe('原稿1这句不能丢')
    expect(result.current.dirtyRef.current).toBe(true)
    expect(result.current.session.hasConflict).toBe(true)
    expect(result.current.feedback.actionMsg).toBeNull()
    expect(result.current.feedback.actionError).toContain('章节已创建')
    expect(result.current.feedback.actionError).toContain('原章')
    expect(result.current.feedback.actionBusy).toBeNull()
  })

  it('新章落库后开始生成，未能切章应分别说明生成和创建状态', async () => {
    const creating = deferred<{ id: number }>()
    api.chapterCreate.mockReturnValueOnce(creating.promise)
    const { result, selected, toast } = mount()
    await act(async () => {})
    await act(async () => { result.current.create() })
    result.current.streamingRef.current = true
    await act(async () => { creating.resolve({ id: 11 }) })
    expect(selected).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('info', '生成中')
    expect(result.current.feedback.actionMsg).toBeNull()
    expect(result.current.feedback.actionError).toContain('生成')
    expect(result.current.feedback.actionError).toContain('章节已创建')
  })

  it('新章落库后补写慢保存期间改选其他章，遵从作者最新选择，不显示已打开新章', async () => {
    const creating = deferred<{ id: number }>()
    const saving = deferred<void>()
    api.chapterCreate.mockReturnValueOnce(creating.promise)
    api.chapterPatch.mockReturnValueOnce(saving.promise)
    const { result, selected } = mount()
    await act(async () => {})
    await act(async () => { result.current.create() })
    act(() => result.current.append('又一行'))
    await act(async () => { creating.resolve({ id: 11 }) })
    expect(api.chapterPatch).toHaveBeenCalledTimes(1)
    await act(async () => {
      const finalSelection = result.current.selectChapter(12)
      saving.resolve()
      await finalSelection
    })
    expect(api.chapterCreate).toHaveBeenCalledTimes(1)
    expect(selected.mock.calls).toEqual([[1, 12]])
    expect(result.current.feedback.actionMsg).toBeNull()
    expect(result.current.feedback.actionError).toBeNull()
  })
})
