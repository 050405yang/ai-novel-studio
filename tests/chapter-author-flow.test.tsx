// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { ConsistencyIssuesPanel, type ChapterCheckFlow } from '../client/src/pages/chapter/ConsistencyIssuesPanel'
import { useCreateChapter } from '../client/src/pages/chapter/hooks/useCreateChapter'
import { useChapterLoader } from '../client/src/pages/chapter/hooks/useChapterLoader'
import { useActionFeedback } from '../client/src/pages/chapter/hooks/useActionFeedback'
import { findUniqueQuote } from '../client/src/pages/chapter/hooks/useIssueEditor'
import { WorkspaceTabs } from '../client/src/pages/chapter/WorkspaceTabs'

const api = vi.hoisted(() => ({
  chapterCreate: vi.fn(), chapterDetail: vi.fn(), consistencyIssues: vi.fn()
}))
vi.mock('../client/src/api', () => ({ assetsApi: api, novelApi: api, studioApi: {} }))

afterEach(() => { cleanup(); vi.resetAllMocks() })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function setup(selectedChapter: number | null = 1) {
  const deps = {
    novelId: 1, chapterCount: selectedChapter === null ? 0 : 1, blocked: false,
    askChapterTitle: vi.fn().mockResolvedValue('  雨夜账本  '),
    saveContent: vi.fn().mockResolvedValue(undefined),
    selectChapter: vi.fn().mockResolvedValue(undefined),
    refreshChapters: vi.fn().mockResolvedValue(true), navigationSeq: { current: 0 }, openState: 'ready' as const
  }
  api.chapterCreate.mockResolvedValue({ id: 42 })
  const view = renderHook(({ chapterId }) => {
    const feedback = useActionFeedback()
    return { feedback, create: useCreateChapter({ ...deps, selectedChapter: chapterId, feedback }) }
  }, { initialProps: { chapterId: selectedChapter } })
  return { ...view, deps }
}

describe('新建并打开章节', () => {
  it('第一次新建不保存空选择，默认第一章，连击只提交一次', async () => {
    const { result, deps } = setup(null)
    await act(async () => { result.current.create(); result.current.create() })
    expect(deps.askChapterTitle).toHaveBeenCalledWith(expect.objectContaining({ defaultValue: '第一章' }))
    expect(deps.askChapterTitle).toHaveBeenCalledTimes(1)
    expect(deps.saveContent).not.toHaveBeenCalled()
    expect(api.chapterCreate).toHaveBeenCalledTimes(1)
    expect(api.chapterCreate).toHaveBeenCalledWith(1, { title: '雨夜账本', operationId: expect.any(String) })
    expect(deps.selectChapter).toHaveBeenCalledWith(42)
  })

  it('先保存，写入成功后刷新，随后走原有的切章保护', async () => {
    const { result, deps } = setup()
    await act(async () => { result.current.create() })
    expect(deps.saveContent).toHaveBeenCalledBefore(api.chapterCreate)
    expect(api.chapterCreate).toHaveBeenCalledBefore(deps.refreshChapters)
    expect(deps.refreshChapters).toHaveBeenCalledBefore(deps.selectChapter)
  })

  it('取消和保存失败均不创建新章，锁可释放', async () => {
    const { result, deps } = setup()
    deps.askChapterTitle.mockResolvedValueOnce(null)
    await act(async () => { result.current.create() })
    expect(deps.saveContent).not.toHaveBeenCalled()
    deps.saveContent.mockRejectedValueOnce(Error('草稿冲突'))
    await act(async () => { result.current.create() })
    expect(result.current.feedback.actionBusy).toBeNull()
    expect(result.current.feedback.actionError).toContain('未新建章节')
    expect(api.chapterCreate).not.toHaveBeenCalled()
    expect(deps.selectChapter).not.toHaveBeenCalled()
  })

  it('提交后切章，迟到的创建仍刷新列表但不抢焦点', async () => {
    const { result, deps, rerender } = setup()
    const d = deferred<{ id: number }>()
    api.chapterCreate.mockReturnValueOnce(d.promise)
    await act(async () => { result.current.create() })
    rerender({ chapterId: 2 })
    await act(async () => { d.resolve({ id: 7 }) })
    expect(deps.refreshChapters).toHaveBeenCalledTimes(1)
    expect(deps.selectChapter).not.toHaveBeenCalled()
  })

  it('保存期间离章再返回，不代表允许旧操作继续创建', async () => {
    const { result, deps, rerender } = setup()
    const d = deferred<void>()
    deps.saveContent.mockReturnValueOnce(d.promise)
    await act(async () => { result.current.create() })
    rerender({ chapterId: 2 })
    rerender({ chapterId: 1 })
    await act(async () => { d.resolve() })
    expect(api.chapterCreate).not.toHaveBeenCalled()
  })

  it('创建已落库后列表读取失败，明确提示已创建，避免重复点', async () => {
    const { result, deps } = setup()
    deps.refreshChapters.mockRejectedValueOnce(Error('离线'))
    await act(async () => { result.current.create() })
    expect(result.current.feedback.actionError).toContain('章节已创建')
    expect(deps.selectChapter).not.toHaveBeenCalled()
  })
})

it('读取失败与空章分开；重试立即清除旧错误，迟到的响应不覆盖新章', async () => {
  const deps = {
    novelId: 1, setContent: vi.fn(), savedContentRef: { current: '' },
    dirtyRef: { current: false }, loadedChapterRef: { current: null },
    contentLoadingRef: { current: false }, resetSessionBits: vi.fn(), onSwitchError: vi.fn()
  }
  const d = deferred<{ chapter: { content: string } }>()
  api.chapterDetail.mockRejectedValueOnce(Error('离线')).mockReturnValueOnce(d.promise)
    .mockResolvedValueOnce({ chapter: { id: 2, content: '第二章' } })
  const { result, rerender } = renderHook(({ id, key }) =>
    useChapterLoader({ ...deps, selectedChapter: id, reloadKey: key }), { initialProps: { id: 1, key: 0 } })
  await waitFor(() => expect(result.current.contentError).toBe('离线'))
  expect(deps.loadedChapterRef.current).toBeNull()
  rerender({ id: 1, key: 1 })
  expect(result.current.contentLoading).toBe(true)
  expect(result.current.contentError).toBeNull()
  rerender({ id: 2, key: 1 })
  await waitFor(() => expect(result.current.contentLoading).toBe(false))
  await act(async () => { d.resolve({ chapter: { content: '旧文' } }) })
  expect(deps.savedContentRef.current).toBe('第二章')
  expect(deps.loadedChapterRef.current).toBe(2)
})

function makeFlow(): ChapterCheckFlow {
  return { content: '雨夜账本', blocked: null, nextLabel: '新建下一章', onEdit: vi.fn(), onNext: vi.fn() }
}

function panel(flow: ChapterCheckFlow, chapterId: number | null = 1) {
  return <ConsistencyIssuesPanel novelId={5} chapterId={chapterId} onFix={vi.fn()} flow={flow} />
}

describe('检查已保存的正文和手动改稿', () => {
  it('没有选择章节不偷偷扫描全书，作者显式选择全书后才扫描', async () => {
    api.consistencyIssues.mockResolvedValue({ issues: [] })
    render(panel(makeFlow(), null))
    fireEvent.click(screen.getByText('扫描一致性问题'))
    expect(api.consistencyIssues).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('扫描范围'), { target: { value: 'book' } })
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await screen.findByText('没有发现问题 ✓')
    expect(api.consistencyIssues).toHaveBeenCalledWith(5, {})
    expect(screen.queryByText('新建下一章')).toBeNull()
  })

  it('空章、未保存、保存失败和冲突不能冒充已保存正文扫描', () => {
    const flow = makeFlow()
    const { rerender } = render(panel({ ...flow, content: ' \n ' }))
    fireEvent.click(screen.getByText('扫描一致性问题'))
    for (const blocked of ['正文有改动', '保存失败', '保存冲突']) {
      rerender(panel({ ...flow, blocked }))
      fireEvent.click(screen.getByText('扫描一致性问题'))
      expect(screen.getByText(blocked)).toBeTruthy()
    }
    expect(api.consistencyIssues).not.toHaveBeenCalled()
  })

  it('手动定位，修改即隐藏旧报告，保存后重扫才进入下一章', async () => {
    const flow = makeFlow()
    api.consistencyIssues.mockResolvedValueOnce({ issues: [
      { id: '1', source: 'lore', level: 'warn', chapter: 1, message: '账本来历', quote: '账本', fixHint: '补来历' }
    ] }).mockResolvedValueOnce({ issues: [] })
    const { rerender } = render(panel(flow))
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await screen.findByText('账本来历')
    fireEvent.click(screen.getByText('展开改法'))
    fireEvent.click(screen.getByText('定位原句'))
    expect(flow.onEdit).toHaveBeenCalledWith('账本')
    fireEvent.click(screen.getByText('回到正文修改'))
    expect(flow.onEdit).toHaveBeenCalledWith()
    const revised = { ...flow, content: '母亲留下的账本', nextLabel: '打开下一章' }
    rerender(panel({ ...revised, blocked: '请先保存' }))
    expect(screen.queryByText('账本来历')).toBeNull()
    expect(screen.queryByText('打开下一章')).toBeNull()
    rerender(panel(revised))
    expect(screen.getByText(/正文已修改/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^重新扫描/ }))
    fireEvent.click(await screen.findByText('打开下一章'))
    expect(flow.onNext).toHaveBeenCalledTimes(1)
    expect(api.consistencyIssues).toHaveBeenCalledTimes(2)
  })

  it('扫描期间改稿，旧响应不显示通过；换范围清空结果', async () => {
    const flow = makeFlow()
    const d = deferred<{ issues: [] }>()
    api.consistencyIssues.mockReturnValueOnce(d.promise)
    const { rerender } = render(panel(flow))
    fireEvent.click(screen.getByText('扫描一致性问题'))
    rerender(panel({ ...flow, content: '新文' }))
    await act(async () => { d.resolve({ issues: [] }) })
    expect(screen.queryByText('新建下一章')).toBeNull()
    expect(screen.getByText(/正文已修改/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('扫描范围'), { target: { value: 'book' } })
    expect(screen.queryByText(/重新扫描/)).toBeNull()
  })

  it('切章后旧扫描不混入，重扫失败不保留上一份通过结果', async () => {
    const flow = makeFlow()
    const d = deferred<{ issues: [] }>()
    api.consistencyIssues.mockReturnValueOnce(d.promise).mockResolvedValueOnce({ issues: [] })
      .mockRejectedValueOnce(Error('暂不可用'))
    const { rerender } = render(panel(flow))
    fireEvent.click(screen.getByText('扫描一致性问题'))
    rerender(panel(flow, 2))
    await act(async () => { d.resolve({ issues: [] }) })
    expect(screen.queryByText('新建下一章')).toBeNull()
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await screen.findByText('新建下一章')
    fireEvent.click(screen.getByRole('button', { name: /^重新扫描/ }))
    await screen.findByText('失败：暂不可用')
    expect(screen.queryByText('新建下一章')).toBeNull()
  })
})

it('只定位唯一原句，保留编辑器使用的 UTF-16 偏移', () => {
  expect(findUniqueQuote('📚雨夜账本', '账本')).toEqual({ anchor: 4, head: 6 })
  for (const quote of ['雨', '雨雨', ' ', '风']) expect(findUniqueQuote('雨雨雨', quote)).toBeNull()
})

it('从写作切到检查后，滚动区域回到本地检查入口', () => {
  const { rerender } = render(<WorkspaceTabs value="write" onChange={vi.fn()}>任务</WorkspaceTabs>)
  const body = screen.getByRole('tabpanel')
  body.scrollTop = 400
  rerender(<WorkspaceTabs value="check" onChange={vi.fn()}>检查</WorkspaceTabs>)
  expect(body.scrollTop).toBe(0)
})
