// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { novelApi } from '../client/src/api'
import { ChapterToolbar } from '../client/src/pages/chapter/EditorArea'
import { useActionFeedback } from '../client/src/pages/chapter/hooks/useActionFeedback'
import { useChapterNavigation } from '../client/src/pages/chapter/hooks/useChapterNavigation'
import { useEditorSession } from '../client/src/pages/chapter/hooks/useEditorSession'

vi.mock('../client/src/api', () => ({ novelApi: {
  chapterPatch: vi.fn(), createVersion: vi.fn(), chapterDetail: vi.fn()
} }))
beforeEach(() => { vi.resetAllMocks() })
afterEach(cleanup)

function setup() {
  const toast = vi.fn()
  const invalidate = vi.fn().mockResolvedValue(undefined)
  const onSelect = vi.fn()
  const refs = {
    editorRef: { current: null }, contentLoadingRef: { current: false }, loadedChapterRef: { current: 10 },
    streamingRef: { current: false }, savedContentRef: { current: '原稿' }, dirtyRef: { current: true }
  }
  const { result, rerender } = renderHook((chapter: number) => {
    const feedback = useActionFeedback()
    const session = useEditorSession({
      novelId: 1, selectedChapter: chapter, ...refs, invalidate, toast, notify: feedback.notify,
      saveErrorDisplay: 'inline', onActionError: feedback.setActionError
    })
    const navigation = useChapterNavigation({
      novelId: 1, selectedChapter: chapter, streamingRef: refs.streamingRef, saveContent: session.saveContent,
      onSelect, onError: msg => toast('info', msg), onStreaming: vi.fn()
    })
    return { session, feedback, navigation }
  }, { initialProps: 10 })
  act(() => result.current.session.setContent('修改后的正文'))
  return { result, rerender, toast, invalidate, onSelect }
}

it('切章失败保留正文及可重试的详细原因，重试后不残留保存失败且保留其他操作错误', async () => {
  const { result, toast, onSelect } = setup()
  vi.mocked(novelApi.chapterPatch).mockRejectedValueOnce(Error('写入被拒绝')).mockResolvedValue({ ok: true } as never)
  act(() => result.current.feedback.setActionError('批注导出失败'))
  await act(async () => { expect(await result.current.navigation.selectChapter(11)).toBe('save-failed') })
  expect(onSelect).not.toHaveBeenCalled()
  expect(result.current.session.readContent()).toBe('修改后的正文')
  expect(result.current.session.saveError).toBe('写入被拒绝')
  expect(result.current.feedback.actionError).toBe('批注导出失败')
  expect(toast.mock.calls).toEqual([['info', expect.stringContaining('中断切换')]])
  await act(async () => { await result.current.session.saveContent() })
  expect(result.current.session.saveError).toBeNull()
  expect(result.current.feedback.actionError).toBe('批注导出失败')
})

it('重试成功时仍保留本次刷新失败的提示', async () => {
  const { result, toast, invalidate } = setup()
  vi.mocked(novelApi.chapterPatch).mockRejectedValueOnce(Error('离线')).mockResolvedValue({ ok: true } as never)
  await act(async () => { await expect(result.current.session.saveContent()).rejects.toThrow('离线') })
  expect(result.current.feedback.actionError).toBeNull()
  expect(toast).not.toHaveBeenCalled()
  invalidate.mockRejectedValueOnce(Error('刷新被拒绝'))
  await act(async () => { await result.current.session.saveContent() })
  expect(result.current.session.saveError).toBeNull()
  expect(result.current.feedback.actionError).toBe('正文已保存，章节列表刷新失败')
})

it('冲突和保留副本失败只在当前章节显示，解决后不抹掉期间其他操作的错误', async () => {
  const { result } = setup()
  act(() => result.current.session.markConflict('原稿已变化'))
  expect(result.current.session.saveError).toBe('原稿已变化')
  expect(result.current.feedback.actionError).toBeNull()
  vi.mocked(novelApi.createVersion).mockRejectedValueOnce(Error('副本未写入')).mockResolvedValue({ versionId: 2 })
  vi.mocked(novelApi.chapterDetail).mockResolvedValue({ chapter: { content: '新正文' } } as never)
  await act(async () => { await expect(result.current.session.resolveConflict()).rejects.toThrow('副本未写入') })
  expect(result.current.session.saveError).toContain('副本未写入')
  expect(result.current.feedback.actionError).toBeNull()
  act(() => result.current.feedback.setActionError('批注加载失败'))
  await act(async () => { await result.current.session.resolveConflict() })
  expect(result.current.session.saveError).toBeNull()
  expect(result.current.feedback.actionError).toBe('批注加载失败')
  expect(result.current.session.readContent()).toBe('新正文')
})

it('换章后旧章的保存失败原因不会显示到新章', async () => {
  const { result, rerender } = setup()
  vi.mocked(novelApi.chapterPatch).mockRejectedValue(Error('离线'))
  await act(async () => { await expect(result.current.session.saveContent()).rejects.toThrow('离线') })
  rerender(11)
  expect(result.current.session.saveError).toBeNull()
  expect(result.current.feedback.actionError).toBeNull()
})

it('失败原因可以直接阅读，状态文本和重试按钮保持可用，成功后移除失败原因', () => {
  const props = {
    title: '第一章', hanCount: 8, saving: false, dirty: true, streaming: false, contentLoading: false,
    hasChapter: true, onSave: vi.fn(), viewMode: 'edit' as const, onToggleViewMode: vi.fn(),
    focusMode: false, onToggleFocus: vi.fn(), onTogglePanel: vi.fn(), exportBusy: null, onExport: vi.fn(),
    onSaveTitle: vi.fn()
  }
  const { rerender } = render(<ChapterToolbar {...props} saveError="写入被拒绝" />)
  expect(screen.getByRole('status').textContent).toBe('保存失败')
  expect(screen.getByRole('alert').textContent).toBe('写入被拒绝')
  expect(screen.getByRole('button', { name: '重试保存' }).hasAttribute('disabled')).toBe(false)
  rerender(<ChapterToolbar {...props} saveError={null} dirty={false} />)
  expect(screen.getByRole('status').textContent).toBe('已保存')
  expect(screen.queryByRole('alert')).toBeNull()
})
