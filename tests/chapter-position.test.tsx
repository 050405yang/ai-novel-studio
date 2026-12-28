// @vitest-environment jsdom
import { act, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { A, B, api, mount, path } from './fixtures/chapterWorkspace'

const key = 'ans-last-chapter:123'

describe('记住每本书最近成功打开的章节', () => {
  it('手动切章后重开，按书隔离，只记录数字编号', async () => {
    const first = mount()
    await first.waitForContent(11)
    await first.select(22)
    await first.waitForContent(22)
    expect(first.router.state.location.search).toBe('')
    expect(Object.entries(localStorage)).toEqual([[key, '22']])
    first.unmount()
    const other = mount('/novels/124/chapters')
    await other.waitForContent(11)
    other.unmount()
    const reopened = mount()
    await reopened.waitForContent(22)
    expect(api.chapterDetail.mock.calls).toEqual([[123, 11], [123, 22], [124, 11], [123, 22]])
  })

  it('深链优先，手动切章成功才更新原链接中的章节并保留其余定位信息', async () => {
    localStorage.setItem(key, '11')
    const app = mount(path + '?source=stats&chapter=22&tag=a&tag=b#preview')
    await app.waitForContent(22)
    await app.select(11)
    await app.waitForContent(11)
    const loc = app.router.state.location
    expect(loc.search).toBe('?source=stats&chapter=11&tag=a&tag=b')
    expect(loc.hash).toBe('#preview')
    expect(app.router.state.historyAction).toBe('REPLACE')
    app.unmount()
    await mount(loc.pathname + loc.search + loc.hash).waitForContent(11)
  })

  it('详情失败不更新偏好和地址，重试成功再更新', async () => {
    const app = mount(path + '?chapter=22')
    await app.waitForContent(22)
    api.chapterDetail.mockRejectedValueOnce(Error('详情暂不可用'))
    await app.select(11)
    await waitFor(() => expect(app.s.contentError).toBe('详情暂不可用'))
    expect(localStorage.getItem(key)).toBe('22')
    expect(app.router.state.location.search).toBe('?chapter=22')
    await app.select(11)
    await app.waitForContent(11)
    expect(localStorage.getItem(key)).toBe('11')
    expect(app.router.state.location.search).toBe('?chapter=11')
  })

  it('已移除的链接目标回退到有效的最近章节，再回退到计划章', async () => {
    localStorage.setItem(key, '22')
    const app = mount(path + '?chapter=99')
    await app.waitForContent(22)
    expect(app.router.state.location.search).toBe('?chapter=22')
    app.unmount()
    localStorage.setItem(key, '99')
    api.chapters.mockResolvedValueOnce({ chapters: [B, A] })
    await mount().waitForContent(11)
  })

  it.each(['2.2e1', '0x16', '-22', '正文22'])('损坏的偏好 %s 不影响缺省选择', async value => {
    localStorage.setItem(key, value)
    const app = mount()
    await app.waitForContent(11)
    expect(localStorage.getItem(key)).toBe('11')
  })

  it('本地偏好读写被禁时仍能打开和切换', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw Error('禁止读取') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('禁止写入') })
    const app = mount()
    await app.waitForContent(11)
    await app.select(22)
    await app.waitForContent(22)
  })

  it('首轮刷新前不使用缺少链接目标的旧缓存，不发出错误的详情请求', async () => {
    let answer!: (data: unknown) => void
    api.chapters.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const app = mount(path + '?chapter=22', [A])
    expect(app.s.chaptersLoading).toBe(true)
    expect(app.s.createBlocked).toBe(true)
    expect(api.chapterDetail).not.toHaveBeenCalled()
    await act(async () => { answer({ chapters: [A, B] }) })
    await app.waitForContent(22)
    expect(api.chapterDetail.mock.calls).toEqual([[123, 22]])
  })

  it('列表刷新失败不把旧缓存当成成功，重试成功按最近章节定位', async () => {
    localStorage.setItem(key, '22')
    api.chapters.mockRejectedValueOnce(Error('列表重试'))
    const app = mount(path, [A])
    await waitFor(() => expect(app.s.chaptersError).toBeTruthy())
    expect(app.s.selectedChapter).toBeNull()
    expect(localStorage.getItem(key)).toBe('22')
    act(() => app.s.retryChapters())
    await app.waitForContent(22)
    expect(api.chapterDetail.mock.calls).toEqual([[123, 22]])
  })

  it('同书页面收到新章节深链时跳转，手动切章不会再被原地址拉回', async () => {
    const app = mount()
    await app.waitForContent(11)
    await act(async () => { await app.router.navigate(path + '?chapter=22') })
    await app.waitForContent(22)
    await app.select(11)
    await app.waitForContent(11)
    expect(app.router.state.location.search).toBe('?chapter=11')
    expect(api.chapterDetail.mock.calls).toEqual([[123, 11], [123, 22], [123, 11]])
  })
})
