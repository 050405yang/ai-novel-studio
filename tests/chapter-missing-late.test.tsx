// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { A, B, api, mount, path } from './fixtures/chapterWorkspace'

describe('原章已被移除时的迟到保存回执', () => {
  it('回执后的首次列表刷新才发现移除，也不误报成功或清掉草稿', async () => {
    const app = mount()
    await app.waitForContent(11)
    const draft = '列表刷新回执前留下的一段正文。'
    act(() => { app.s.setContent(draft); app.s.dirtyRef.current = true })
    app.s.session.humanDeltaRef.current = 5
    api.chapterPatch.mockResolvedValueOnce({ currentContent: draft })
    api.chapters.mockResolvedValue({ chapters: [B] })
    let result: unknown
    await act(async () => { result = await app.s.saveContent().catch(error => error) })
    await waitFor(() => expect(app.s.list.map(c => c.id)).toEqual([22]))
    expect(result).toBeInstanceOf(Error)
    expect(app.s.session.humanDeltaRef.current).toBe(0)
    expect(api.chapterPatch).toHaveBeenCalledWith(123, 11, expect.objectContaining({ humanWordsDelta: 5 }))
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe(draft)
    expect(app.s.session.hasPendingDraft()).toBe(true)
    expect(app.s.chapterMissing).toBe(true)
    await app.refresh([A, B])
    await act(async () => { await app.s.saveContent() })
    expect(app.s.session.saveError).toBeNull()
    expect(app.s.session.hasPendingDraft()).toBe(false)
    expect(api.chapterPatch).toHaveBeenCalledTimes(1)
  })

  it.each(['保存失败', '版本冲突'])('%s后原章被移除，仍须核对副本，且不能再发起模型请求', async reason => {
    const app = mount()
    await app.waitForContent(11)
    const draft = '当前草稿仍需核对。'
    act(() => { app.s.setContent(draft); app.s.dirtyRef.current = true })
    if (reason === '版本冲突') {
      act(() => app.s.session.markConflict(reason))
    } else {
      api.chapterPatch.mockRejectedValueOnce(Error(reason))
      await act(async () => { await expect(app.s.saveContent()).rejects.toThrow(reason) })
    }
    expect(app.s.session.saveError).toContain(reason)
    expect(app.s.modelBusy).toBe(true)
    expect(app.s.canConfirmModel()).toBe(false)
    await app.refresh([B])
    expect(app.s.chapterMissing).toBe(true)
    expect(app.s.modelBusy).toBe(true)
    expect(app.s.session.hasPendingDraft()).toBe(true)
    expect(app.s.leaveBlocked).toBe(false)
    act(() => app.s.closeCopiedDraft('旧副本'))
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe(draft)
    act(() => app.s.closeCopiedDraft(draft))
    await app.waitForContent(22)
    expect(app.s.session.hasPendingDraft()).toBe(false)
    expect(api.chapterPatch).toHaveBeenCalledTimes(reason === '保存失败' ? 1 : 0)
  })

  it('迟到的成功响应不代表已另存，导航仍应挡住，直到作者核对副本', async () => {
    const app = mount()
    await app.waitForContent(11)
    const draft = '保存途中章节被删除，这一段必须留下。'
    act(() => { app.s.setContent(draft); app.s.dirtyRef.current = true })
    let finish!: (result: unknown) => void
    api.chapterPatch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let saved!: Promise<unknown>
    await act(async () => { saved = app.s.saveContent().catch(error => error) })
    await app.refresh([B])
    expect(app.s.chapterMissing).toBe(true)
    expect(app.s.leaveBlocked).toBe(true)
    await act(async () => { finish({ currentContent: draft }); await saved })
    expect(await saved).toBeInstanceOf(Error)
    expect(app.s.saving).toBe(false)
    expect(app.s.session.saveError).toContain('章节已不在列表中')
    expect(app.s.modelBusy).toBe(true)
    expect(app.s.canConfirmModel()).toBe(false)
    await waitFor(() => expect(app.s.leaveBlocked).toBe(false))
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe(draft)
    expect(app.s.session.hasPendingDraft()).toBe(true)
    await act(async () => { await app.router.navigate(path + '?chapter=22') })
    expect(app.router.state.location.search).toBe('')
    expect(app.s.selectedChapter).toBe(11)
    expect(app.s.content).toBe(draft)
    act(() => app.s.closeCopiedDraft(draft))
    await app.waitForContent(22)
    expect(api.chapterPatch).toHaveBeenCalledTimes(1)
  })
})
