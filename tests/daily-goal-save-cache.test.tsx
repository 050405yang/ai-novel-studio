// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { A, api, mount, path } from './fixtures/chapterWorkspace'

const stats = '/novels/123/stats'

async function draft() {
  const view = mount()
  await view.select(A.id)
  await view.waitForContent(A.id)
  act(() => {
    view.s.setContent('准备查看统计的草稿')
    view.s.dirtyRef.current = true
    view.s.feedback.setActionError('批注导出失败')
  })
  return view
}

it('打开写作统计时保存失败留页，重试后只消除保存错误，原有操作错误仍在', async () => {
  const view = await draft()
  api.chapterPatch.mockRejectedValueOnce(Error('连接中断')).mockResolvedValueOnce({ ok: true })
  await act(async () => { await view.router.navigate(stats) })
  await waitFor(() => expect(view.s.session.saveError).toBe('连接中断'))
  expect(view.router.state.location.pathname).toBe(path)
  expect(view.s.content).toBe('准备查看统计的草稿')
  expect(api.toast).toHaveBeenCalledWith('info', expect.stringContaining('已留在当前页'))
  await act(async () => { await view.s.saveContent() })
  expect(view.s.session.saveError).toBeNull()
  expect(view.s.feedback.actionError).toBe('批注导出失败')
  expect(api.chapterPatch.mock.calls[1]).toEqual(api.chapterPatch.mock.calls[0])
  await act(async () => { await view.router.navigate(stats) })
  expect(view.router.state.location.pathname).toBe(stats)
  expect(api.chapterPatch).toHaveBeenCalledTimes(2)
})

it('去统计页遇到保存冲突，保留版本并载入最新稿后不残留导航报错', async () => {
  const view = await draft()
  api.chapterPatch.mockRejectedValueOnce(Object.assign(Error('正文冲突'), { code: 'CHAPTER_CONTENT_CONFLICT' }))
  await act(async () => { await view.router.navigate(stats) })
  await waitFor(() => expect(view.s.session.hasConflict).toBe(true))
  expect(view.router.state.location.pathname).toBe(path)
  api.createVersion.mockResolvedValueOnce({ versionId: 91 })
  api.chapterDetail.mockResolvedValueOnce({ chapter: { id: A.id, content: '云端新稿' } })
  await act(async () => { await view.s.session.resolveConflict() })
  expect(api.createVersion).toHaveBeenCalledWith(123, A.id, expect.any(String), '准备查看统计的草稿')
  expect(view.s.content).toBe('云端新稿')
  expect(view.s.session.saveError).toBeNull()
  expect(view.s.feedback.actionError).toBe('批注导出失败')
  expect(api.chapterPatch).toHaveBeenCalledTimes(1)
})

it('写作统计入口等待保存回执时显示去向，切到其他目的页时及时撤下', async () => {
  const view = await draft()
  let finish!: () => void
  api.chapterPatch.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true }) }))
  await act(async () => { await view.router.navigate(stats) })
  await waitFor(() => expect(view.s.saving).toBe(true))
  expect(view.s.openingStats).toBe(true)
  expect(view.router.state.location.pathname).toBe(path)
  await act(async () => { await view.router.navigate('/novels/124/chapters') })
  expect(view.s.openingStats).toBe(false)
  await act(async () => { finish() })
  await waitFor(() => expect(view.router.state.location.pathname).toBe('/novels/124/chapters'))
  expect(api.chapterPatch).toHaveBeenCalledTimes(1)
})

it('正文保存失败不刷新写作统计，回执确认后只刷新当前书', async () => {
  const view = mount()
  await view.select(A.id)
  await view.waitForContent(A.id)
  const own = ['novel-stats', 123]
  const other = ['novel-stats', 124]
  view.client.setQueryData(own, { dailyGoal: { todayWords: 1 } })
  view.client.setQueryData(other, { dailyGoal: { todayWords: 7 } })

  act(() => {
    view.s.setContent('正文十一章后续')
    view.s.trackHumanWords({
      docChanged: true,
      transactions: [],
      changes: { iterChanges: visit => visit(4, 4, 4, 9, '十一章后续') }
    })
    view.s.dirtyRef.current = true
  })
  await waitFor(() => expect(view.s.content).toBe('正文十一章后续'))

  api.chapterPatch.mockRejectedValueOnce(Error('连接中断')).mockResolvedValueOnce({ ok: true })
  await act(async () => { await expect(view.s.saveContent()).rejects.toThrow('连接中断') })
  expect(view.client.getQueryState(own)?.isInvalidated).toBe(false)
  expect(view.client.getQueryState(other)?.isInvalidated).toBe(false)

  await act(async () => { await view.s.saveContent() })
  expect(api.chapterPatch).toHaveBeenCalledTimes(2)
  expect(api.chapterPatch.mock.calls[0]?.[2]).toMatchObject({ humanWordsDelta: 5 })
  expect(api.chapterPatch.mock.calls[1]).toEqual(api.chapterPatch.mock.calls[0])
  expect(view.client.getQueryState(own)?.isInvalidated).toBe(true)
  expect(view.client.getQueryState(other)?.isInvalidated).toBe(false)
  expect(view.client.getQueryData(other)).toEqual({ dailyGoal: { todayWords: 7 } })
})
