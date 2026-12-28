// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { A, B, api, mount, path } from './fixtures/chapterWorkspace'

const draft = '当天最后一行，尚未保存。'
const queryKey = ['chapters', 123]

async function edit(markDirty = true) {
  const app = mount()
  await app.waitForContent(11)
  act(() => {
    app.s.setContent(draft)
    if (markDirty) app.s.dirtyRef.current = true
  })
  return app
}

describe('刷新章节列表，当前章节已移除', () => {
  it('没有改动时，自动定位剩余计划章并同步深链', async () => {
    const app = mount(path + '?chapter=11&from=outline')
    await app.waitForContent(11)
    await app.refresh([B, { ...A, id: 33 }])
    await app.waitForContent(33)
    expect(app.s.selectedChapter).toBe(33)
    expect(app.router.state.location.search).toBe('?chapter=33&from=outline')
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })

  it('移除最后一章时清掉旧正文和保存快照，允许从空书开始', async () => {
    const app = mount()
    await app.waitForContent(11)
    await app.refresh([])
    await waitFor(() => expect(app.s.selectedChapter).toBeNull())
    expect(app.s.content).toBe('')
    expect(app.s.savedContentRef.current).toBe('')
    expect(app.s.dirtyRef.current).toBe(false)
    expect(app.s.createBlocked).toBe(false)
    expect(app.s.hanCount).toBe(0)
    await app.refresh([{ ...B, id: 33 }])
    await app.waitForContent(33)
    expect(api.chapterDetail.mock.calls).toEqual([[123, 11], [123, 33]])
  })

  it('移除发生在详情加载中时，旧响应不能覆盖新章', async () => {
    let finish!: (value: unknown) => void
    api.chapterDetail.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const app = mount()
    await waitFor(() => expect(api.chapterDetail).toHaveBeenCalledWith(123, 11))
    await app.refresh([B])
    await app.waitForContent(22)
    await act(async () => { finish({ chapter: { id: 11, content: '迟到的旧章' } }) })
    expect(app.s.content).toBe('正文22')
    expect(app.s.savedContentRef.current).toBe('正文22')
  })

  it('列表请求失败保留已加载章节，不把失败当成移除', async () => {
    const app = mount()
    await app.waitForContent(11)
    api.chapters.mockRejectedValueOnce(Error('暂不可用'))
    await act(async () => { await app.client.invalidateQueries({ queryKey }) })
    await waitFor(() => expect(app.s.chaptersError).toBeTruthy())
    expect(app.s.chapterMissing).toBe(false)
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe('正文11')
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('保留正文和保存底稿，不依赖脏标记更新时序（标记 %s）', async marked => {
    const app = await edit(marked)
    await app.refresh([])
    expect(app.s.chapterMissing).toBe(true)
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.session.readContent()).toBe(draft)
    expect(app.s.savedContentRef.current).toBe('正文11')
    expect(app.s.session.hasPendingDraft()).toBe(true)
    expect(app.s.createBlocked).toBe(true)
    await app.refresh([B])
    expect(app.s.content).toBe(draft)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
  })

  it('移除期间阻止切章、新建、保存、生成与选区处理，恢复后可保存原草稿', async () => {
    const app = await edit()
    const delayedSave = app.s.saveContent
    await app.refresh([B])
    await app.select(22)
    await act(async () => {
      await app.s.openNewChapter()
      await app.s.generate()
      await app.s.requestAi('rewrite', '', '一行')
      await expect(app.s.saveContent()).rejects.toThrow('章节')
      await expect(delayedSave()).rejects.toThrow('章节')
    })
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe(draft)
    expect(api.chapterPatch).not.toHaveBeenCalled()
    expect(api.chapterCreate).not.toHaveBeenCalled()
    expect(api.prompt).not.toHaveBeenCalled()
    expect(api.aiAction).not.toHaveBeenCalled()
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
    await app.refresh([A, B])
    expect(app.s.chapterMissing).toBe(false)
    expect(app.s.content).toBe(draft)
    expect(app.s.dirtyRef.current).toBe(true)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
    api.chapterPatch.mockResolvedValueOnce({ currentContent: draft })
    await act(async () => { await app.s.saveContent() })
    expect(api.chapterPatch).toHaveBeenCalledTimes(1)
    expect(api.chapterPatch).toHaveBeenCalledWith(123, 11, expect.objectContaining({ content: draft }))
    expect(app.s.session.hasPendingDraft()).toBe(false)
  })

  it('保留保存冲突，不用列表刷新自动覆盖原稿', async () => {
    const app = await edit()
    act(() => app.s.session.markConflict('远端已变化'))
    await app.refresh([B])
    expect(app.s.chapterMissing).toBe(true)
    await app.refresh([B, A])
    expect(app.s.session.hasConflict).toBe(true)
    expect(app.s.content).toBe(draft)
    expect(app.s.savedContentRef.current).toBe('正文11')
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })

  it('保存请求在途时禁止自动切章，迟到失败仍保持草稿', async () => {
    const app = await edit()
    let fail!: (error: Error) => void
    api.chapterPatch.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    let saved!: Promise<unknown>
    await act(async () => { saved = app.s.saveContent().catch(error => error) })
    await app.refresh([B])
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.chapterMissing).toBe(true)
    expect(app.s.leaveBlocked).toBe(true)
    act(() => app.s.closeCopiedDraft(draft))
    expect(app.s.selectedChapter).toBe(11)
    await act(async () => { fail(Error('保存未确认')); await saved })
    expect(app.s.content).toBe(draft)
    expect(app.s.session.saveError).toContain('保存未确认')
    expect(app.s.session.hasPendingDraft()).toBe(true)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
  })
})

describe('缺失章节核对另存副本', () => {
  it('副本不一致时留下，核对通过后切换到其他章，不向已移除章写入', async () => {
    const app = await edit()
    await app.refresh([B])
    act(() => app.s.closeCopiedDraft('过期正文'))
    expect(app.s.content).toBe(draft)
    expect(app.s.selectedChapter).toBe(11)
    act(() => app.s.closeCopiedDraft(draft))
    await app.waitForContent(22)
    expect(app.s.session.hasPendingDraft()).toBe(false)
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })

  it('确认离开最后一章才清空旧稿，并允许从空书新建', async () => {
    const app = await edit()
    await app.refresh([])
    expect(app.s.createBlocked).toBe(true)
    act(() => app.s.closeCopiedDraft(draft))
    await waitFor(() => expect(app.s.selectedChapter).toBeNull())
    expect(app.s.content).toBe('')
    expect(app.s.savedContentRef.current).toBe('')
    expect(app.s.session.hasPendingDraft()).toBe(false)
    expect(app.s.createBlocked).toBe(false)
    expect(api.chapterPatch).not.toHaveBeenCalled()
  })

  it('移除、恢复、再次移除同一章节时，过期确认不能清除本地稿', async () => {
    const app = await edit()
    await app.refresh([B])
    const close = app.s.closeCopiedDraft
    await app.refresh([A, B])
    act(() => close(draft))
    expect(app.s.content).toBe(draft)
    await app.refresh([B])
    act(() => close(draft))
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe(draft)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
  })

  it('编辑器尚未通知 React 的输入也要保留并按实时文本核对', async () => {
    const app = mount()
    await app.waitForContent(11)
    const editor = app.s.editorRef
    editor.current = { view: { state: { doc: { toString: () => draft } } } } as unknown as typeof editor.current
    await app.refresh([B])
    expect(app.s.chapterMissing).toBe(true)
    expect(app.s.session.readContent()).toBe(draft)
    act(() => app.s.closeCopiedDraft('正文11'))
    expect(app.s.selectedChapter).toBe(11)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
    editor.current = null
  })
})

describe('章节列表重试', () => {
  it('首次请求失败后，连点重试只请求一次，空书首章只加载一遍', async () => {
    api.chapters.mockRejectedValueOnce(Error('第一次失败'))
    const app = mount()
    await waitFor(() => expect(app.s.chaptersError).toBeTruthy())
    let finish!: (result: unknown) => void
    api.chapters.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    act(() => { app.s.retryChapters(); app.s.retryChapters() })
    await waitFor(() => expect(app.s.refreshing).toBe(true))
    expect(api.chapters).toHaveBeenCalledTimes(2)
    await act(async () => { finish({ chapters: [] }) })
    await waitFor(() => expect(app.s.refreshing).toBe(false))
    expect(app.s.chaptersError).toBeNull()
    expect(app.s.selectedChapter).toBeNull()
    expect(app.s.createBlocked).toBe(false)
    await app.refresh([A])
    await app.waitForContent(11)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
  })

  it('缺失确认后，重试中与重试失败都不解除保护，连点只刷新当前书的列表', async () => {
    const app = await edit()
    await app.refresh([B])
    const other = vi.fn(async () => ({}))
    const close = app.s.closeCopiedDraft
    await app.client.fetchQuery({ queryKey: [...queryKey, 'preview'], queryFn: other })
    let fail!: (error: Error) => void
    api.chapters.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject }))
    act(() => { app.s.retryChapters(); app.s.retryChapters() })
    await waitFor(() => expect(app.s.refreshing).toBe(true))
    expect(app.s.chapterMissing).toBe(true)
    expect(api.chapters).toHaveBeenCalledTimes(3)
    act(() => close(draft))
    expect(app.s.selectedChapter).toBe(11)
    expect(other).toHaveBeenCalledTimes(1)
    await act(async () => { fail(Error('仍未恢复')) })
    await waitFor(() => expect(app.s.chaptersError).toBeTruthy())
    expect(app.s.chapterMissing).toBe(true)
    expect(app.s.refreshing).toBe(false)
    act(() => close(draft))
    expect(app.s.content).toBe(draft)
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.createBlocked).toBe(true)
    api.chapters.mockResolvedValueOnce({ chapters: [A, B] })
    act(() => app.s.retryChapters())
    await waitFor(() => expect(app.s.chapterMissing).toBe(false))
    expect(app.s.content).toBe(draft)
    expect(app.s.createBlocked).toBe(false)
    expect(api.chapterDetail).toHaveBeenCalledTimes(1)
  })
})
