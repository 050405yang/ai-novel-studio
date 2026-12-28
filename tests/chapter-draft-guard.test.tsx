// @vitest-environment jsdom
import { StrictMode, useRef, useState } from 'react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider, useParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChapterDraftGuard } from '../client/src/pages/chapter/hooks/useChapterDraftGuard'
import { useChapterFileOps } from '../client/src/pages/chapter/hooks/useChapterFileOps'
import { useChapterLoader } from '../client/src/pages/chapter/hooks/useChapterLoader'
import { useChapterShortcuts, type ChapterActionRef } from '../client/src/pages/chapter/hooks/useChapterShortcuts'
import { useEditorSession } from '../client/src/pages/chapter/hooks/useEditorSession'
import { hasUnsavedChapterDraft } from '../client/src/services/chapterDraftGuard'

const api = vi.hoisted(() => ({ chapterDetail: vi.fn(), chapterPatch: vi.fn(), exportUrl: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: api, authHeaders: () => ({}) }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const detail = (content: string, id: number) => ({ chapter: { id, content } })
const response = () => ({ ok: true, blob: async () => new Blob(['正文']) })
const fetchFile = vi.fn()
const click = vi.fn()
const toast = vi.fn()
const onError = vi.fn()
let router: ReturnType<typeof createMemoryRouter>
beforeEach(() => {
  api.chapterDetail.mockImplementation(async (id, chapter) => detail('原稿' + id, chapter))
  api.chapterPatch.mockResolvedValue({ ok: true })
  api.exportUrl.mockReturnValue('/export')
  fetchFile.mockResolvedValue(response())
  vi.stubGlobal('fetch', fetchFile)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:local-test'
    static revokeObjectURL = vi.fn()
  })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(click)
})
afterEach(() => {
  cleanup()
  router.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  expect(hasUnsavedChapterDraft()).toBe(false)
})

function useBook(novelId: number, empty: boolean) {
  const [selectedChapter, select] = useState<number | null>(empty ? null : 10)
  const selectedChapterRef = useRef(selectedChapter)
  const contentLoadingRef = useRef(false)
  const loadedChapterRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const savedContentRef = useRef('')
  const streamingRef = useRef(false)
  const editorRef = useRef<ReactCodeMirrorRef | null>(null)
  const latestActionsRef = useRef<ChapterActionRef | null>(null)
  const refs = { novelId, selectedChapter, contentLoadingRef, loadedChapterRef, dirtyRef, savedContentRef }
  const noOp = () => {}
  const done = async () => {}
  const session = useEditorSession({
    ...refs, streamingRef, editorRef: useRef(null), toast, notify: noOp, invalidate: done, onActionError: onError
  })
  const loader = useChapterLoader({
    ...refs, setContent: session.setContent, resetSessionBits: noOp, onSwitchError: onError
  })
  useChapterShortcuts({
    latestActionsRef, editorRef, selectedChapter, contentLoadingRef, dirtyRef, streamingRef,
    setFocusMode: noOp, closeAllPanels: noOp, resetSuggestion: noOp,
    bindActions: () => ({
      saveContent: session.saveContent, generate: done, withBusy: done, runReview: done, backfill: done,
      suggestContinue: done, acceptSuggestion: noOp, hasSuggestion: () => false
    })
  })
  const { prepareExport } = useChapterDraftGuard({
    novelId, selectedChapter, selectedChapterRef, streamingRef, emptyBook: empty,
    ready: () => selectedChapter !== null && selectedChapter === loadedChapterRef.current && !contentLoadingRef.current,
    loadFailed: loader.contentError !== null, saveContent: session.saveContent, hasPendingDraft: session.hasPendingDraft,
    readContent: session.readContent, onError
  })
  const files = useChapterFileOps({
    novelId, selectedChapter, chapterTitle: '章节', prepareExport, toast, invalidate: done, notify: noOp
  })
  return {
    ...refs, files, session, loader, streamingRef, editorRef,
    append(text: string) {
      session.setContent(old => old + text)
      dirtyRef.current = true
      session.humanDeltaRef.current += text.length
    },
    select(id: number) { selectedChapterRef.current = id; select(id) }
  }
}

let book: ReturnType<typeof useBook>
const path = () => router.state.location.pathname
const go = async (where: string | number) => {
  await act(async () => { if (typeof where === 'number') await router.navigate(where); else await router.navigate(where) })
}
async function mount({ loading = false, empty = false, strict = false } = {}) {
  function Editor({ id }: { id: number }) {
    book = useBook(id, empty)
    return <div>{book.session.content}</div>
  }
  function Page() {
    const { id } = useParams()
    return <Editor key={id} id={Number(id)} />
  }
  router = createMemoryRouter([
    { path: '/book/:id', element: <Page /> },
    { path: '/', element: <p>书架</p> },
    { path: '/settings', element: <p>设置</p> }
  ], { initialEntries: ['/', '/book/1'] })
  const app = <RouterProvider router={router} />
  const view = render(strict ? <StrictMode>{app}</StrictMode> : app)
  if (!loading) await waitFor(() => expect(book.loader.contentLoading).toBe(false))
  return view
}

describe('正文离开保护', () => {
  it('严格模式下干净章节直接切书，来回导航不多存也不弹窗', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    await mount({ strict: true })
    expect(hasUnsavedChapterDraft()).toBe(false)
    await go('/book/2')
    expect(book.session.content).toBe('原稿2')
    await go(-1)
    expect(book.session.content).toBe('原稿1')
    expect(api.chapterPatch).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('导航等待保存与补写，最后一次切书目标生效，旧书回执不污染新书', async () => {
    const first = deferred<object>()
    const second = deferred<object>()
    api.chapterPatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await mount()
    act(() => book.append('甲'))
    await go('/')
    expect(path()).toBe('/book/1')
    expect(hasUnsavedChapterDraft()).toBe(true)
    act(() => book.append('乙'))
    await go('/book/2')
    await act(async () => { first.resolve({}) })
    expect(path()).toBe('/book/1')
    expect(api.chapterPatch.mock.calls.map(([id, cid, body]) => [id, cid, body.content])).toEqual([
      [1, 10, '原稿1甲'], [1, 10, '原稿1甲乙']
    ])
    await act(async () => { second.resolve({}) })
    expect(path()).toBe('/book/2')
    expect(book.session.content).toBe('原稿2')
    expect(hasUnsavedChapterDraft()).toBe(false)
  })

  it('浏览器后退失败保留本地稿，再次后退可重试；前进仍返回原章节', async () => {
    await mount()
    act(() => book.append('稿'))
    api.chapterPatch.mockRejectedValueOnce(Error('保存未送达'))
    await go(-1)
    expect(path()).toBe('/book/1')
    expect(book.session.content).toBe('原稿1稿')
    expect(hasUnsavedChapterDraft()).toBe(true)
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/已留在当前页.*未送达/))
    await go(-1)
    expect(path()).toBe('/')
    await go(1)
    expect(path()).toBe('/book/1')
    expect(api.chapterPatch.mock.calls[1][2].operationId).toBe(api.chapterPatch.mock.calls[0][2].operationId)
  })

  it('响应丢失后撤销到原稿，切书仍先重放旧请求再保存撤销正文', async () => {
    await mount()
    act(() => { book.session.setContent('原稿1，'); book.dirtyRef.current = true })
    api.chapterPatch.mockRejectedValueOnce(Error('响应丢失'))
    await go('/book/2')
    expect(path()).toBe('/book/1')
    const original = api.chapterPatch.mock.calls[0][2]

    // 模拟正文已回到上一次确认值，且本地修改标记也被清除，只有未决请求能拦住离开。
    act(() => { book.session.setContent('原稿1'); book.dirtyRef.current = false })
    const replay = deferred<object>()
    const undo = deferred<object>()
    api.chapterPatch.mockReturnValueOnce(replay.promise).mockReturnValueOnce(undo.promise)
    await go('/book/2')
    expect(path()).toBe('/book/1')
    expect(api.chapterPatch.mock.calls[1]).toEqual([1, 10, original])
    await act(async () => { replay.resolve({ currentContent: '原稿1，' }) })
    expect(path()).toBe('/book/1')
    expect(api.chapterPatch.mock.calls[2]).toEqual([1, 10, expect.objectContaining({
      expectedContent: '原稿1，', content: '原稿1', operationId: expect.any(String)
    })])
    expect(api.chapterPatch.mock.calls[2][2].operationId).not.toBe(original.operationId)
    await act(async () => { undo.resolve({ currentContent: '原稿1' }) })
    expect(api.chapterPatch).toHaveBeenCalledTimes(3)
    expect(path()).toBe('/book/2')
    expect(book.session.content).toBe('原稿2')
    expect(hasUnsavedChapterDraft()).toBe(false)
  })

  it('冲突时拒绝导航和导出，保留输入且不重复发起覆盖', async () => {
    await mount()
    act(() => book.append('独有草稿'))
    const conflict = Object.assign(Error('版本冲突'), { code: 'CHAPTER_CONTENT_CONFLICT' })
    api.chapterPatch.mockRejectedValueOnce(conflict)
    await go('/settings')
    await go('/book/2')
    await act(() => book.files.openExportPreview('md'))
    expect(book.session.hasConflict).toBe(true)
    expect(book.session.content).toBe('原稿1独有草稿')
    expect(path()).toBe('/book/1')
    expect(api.chapterPatch).toHaveBeenCalledTimes(1)
    expect(book.files.exportPreviewFormat).toBeNull()
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('导出失败'))
  })

  it('加载中可以离开，迟到的失败不会污染另一书；生成中留页', async () => {
    const prior = deferred<object>()
    api.chapterDetail.mockReturnValueOnce(prior.promise)
    await mount({ loading: true })
    await act(() => book.files.openExportPreview('txt'))
    expect(book.files.exportPreviewFormat).toBeNull()
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('加载中'))
    await go('/book/2')
    await act(async () => { prior.reject(Error('旧书详情失败')) })
    expect(book.session.content).toBe('原稿2')
    expect(onError).not.toHaveBeenCalled()
    book.streamingRef.current = true
    await go('/settings')
    await act(() => book.files.openExportPreview('md'))
    expect(path()).toBe('/book/2')
    expect(book.files.exportPreviewFormat).toBeNull()
    expect(onError).toHaveBeenCalledWith(expect.stringContaining('正在生成'))
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })

  it('编辑器迟挂载，内部焦点切换不保存，离开才保存，关窗同步读取草稿', async () => {
    const { container } = await mount()
    const dom = container.appendChild(document.createElement('div'))
    const input = dom.appendChild(document.createElement('div'))
    const next = dom.appendChild(document.createElement('button'))
    book.editorRef.current = { editor: dom }
    const close = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(close()).toBe(true)
    act(() => book.session.setContent('无脏标记的新输入'))
    expect(close()).toBe(false)
    fireEvent.focusOut(input, { relatedTarget: next })
    expect(api.chapterPatch).not.toHaveBeenCalled()
    await act(async () => { fireEvent.focusOut(next, { relatedTarget: document.body }) })
    expect(api.chapterPatch).toHaveBeenCalledTimes(1)
    expect(api.chapterPatch.mock.calls[0][2].content).toBe('无脏标记的新输入')
    expect(close()).toBe(true)
  })
})

describe('导出前的保存顺序和响应归属', () => {
  it('失焦保存未结束又点两次预览，等续写全部落库再打开；下载时重新校验', async () => {
    await mount()
    const first = deferred<object>()
    const second = deferred<object>()
    api.chapterPatch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    act(() => book.append('甲'))
    await act(async () => {
      void book.session.saveContent({ silent: true })
      void book.files.openExportPreview('txt')
      void book.files.openExportPreview('epub')
    })
    expect(book.files.exportPreviewFormat).toBeNull()
    expect(book.files.exportBusy).toBe('txt')
    act(() => book.append('乙'))
    await act(async () => { first.resolve({}) })
    expect(book.files.exportPreviewFormat).toBeNull()
    expect(api.chapterPatch.mock.calls[1][2].content).toBe('原稿1甲乙')
    await act(async () => { second.resolve({}) })
    expect(book.files.exportPreviewFormat).toBe('txt')
    expect(book.files.exportBusy).toBeNull()
    act(() => book.files.toggleExportFormat('docx'))
    const third = deferred<object>()
    api.chapterPatch.mockReturnValueOnce(third.promise)
    act(() => book.append('丙'))
    await act(async () => {
      void book.files.downloadExport('docx', true)
      void book.files.downloadExport('docx', true)
    })
    expect(fetchFile).not.toHaveBeenCalled()
    expect(api.chapterPatch.mock.calls[2][2].content).toBe('原稿1甲乙丙')
    await act(async () => { third.resolve({}) })
    expect(api.exportUrl).toHaveBeenCalledWith(1, 'docx', true)
    expect(fetchFile).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
    expect(book.files.exportPreviewFormat).toBeNull()
  })

  it('下载前保存失败不读旧正文，保留预览和草稿，允许重试', async () => {
    await mount()
    await act(() => book.files.openExportPreview('txt'))
    act(() => book.append('草稿'))
    api.chapterPatch.mockRejectedValueOnce(Error('磁盘未响应'))
    await act(() => book.files.downloadExport('txt'))
    expect(fetchFile).not.toHaveBeenCalled()
    expect(book.files.exportPreviewFormat).toBe('txt')
    expect(book.files.exportBusy).toBeNull()
    expect(book.session.content).toBe('原稿1草稿')
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('磁盘未响应'))
    await act(() => book.files.downloadExport('txt'))
    expect(click).toHaveBeenCalledTimes(1)
  })

  it.each(['关预览', '切章', '切书'] as const)('%s 时丢弃迟到下载，也不干扰下一次导出', async action => {
    const old = deferred<Blob>()
    fetchFile.mockResolvedValueOnce({ ok: true, blob: () => old.promise })
    await mount()
    await act(() => book.files.openExportPreview('md'))
    await act(async () => { void book.files.downloadExport('md') })
    const signal = fetchFile.mock.calls[0][1].signal as AbortSignal
    if (action === '关预览') act(() => book.files.closeExportPreview())
    if (action === '切章') await act(async () => { book.select(11) })
    if (action === '切书') await go('/book/2')
    expect(signal.aborted).toBe(true)
    await act(() => book.files.openExportPreview('epub'))
    await act(async () => { old.resolve(new Blob(['已过时'])) })
    expect(click).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
    expect(book.files.exportPreviewFormat).toBe('epub')
    await act(() => book.files.downloadExport('epub'))
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('下载期间继续修改，拒绝保存旧文件并提示重新预览', async () => {
    const old = deferred<ReturnType<typeof response>>()
    fetchFile.mockReturnValueOnce(old.promise)
    await mount()
    await act(() => book.files.openExportPreview('md'))
    await act(async () => { void book.files.downloadExport('md') })
    act(() => book.append('补写'))
    await act(async () => { old.resolve(response()) })
    expect(click).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('重新预览'))
    expect(book.session.content).toBe('原稿1补写')
  })

  it('详情加载失败时不能导出，允许直接离开', async () => {
    api.chapterDetail.mockRejectedValueOnce(Error('读取失败'))
    await mount()
    await act(() => book.files.openExportPreview('txt'))
    expect(book.files.exportPreviewFormat).toBeNull()
    expect(toast).toHaveBeenCalledWith('error', expect.stringContaining('加载失败'))
    await go('/settings')
    expect(path()).toBe('/settings')
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })

  it('空书可以打开预览，不会写入假章节', async () => {
    await mount({ empty: true })
    await act(() => book.files.openExportPreview('txt'))
    expect(book.files.exportPreviewFormat).toBe('txt')
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })
})
