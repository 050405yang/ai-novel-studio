// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MissingChapterNotice } from '../client/src/pages/chapter/MissingChapterNotice'

const draft = '第八巷的雨\n  第二行。\n'
function fixture() {
  const create = vi.fn((_blob: Blob) => 'blob:chapter')
  const revoke = vi.fn()
  const writeText = vi.fn(async (_text: string) => {})
  vi.stubGlobal('URL', class extends URL { static createObjectURL = create; static revokeObjectURL = revoke })
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const links: string[][] = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    links.push([this.download, this.href])
  })
  const props = { chapterId: 17, readContent: vi.fn(() => draft), busy: false, refreshing: false,
    failed: false, streaming: false, onRetry: vi.fn(), onCancel: vi.fn(), onConfirmLeave: vi.fn() }
  const ui = render(<MissingChapterNotice {...props} />)
  return { props, create, revoke, writeText, links, click, ui }
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const download = '下载草稿副本'
const leave = '已另存，离开本章'
const confirm = '已核对副本，离开本章'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
describe('缺章通知', () => {
  it('按下载时的正文原样另存，名称只含章节编号，并释放临时地址', async () => {
    const app = fixture()
    expect(screen.queryByText(leave)).toBeNull()
    expect(app.props.readContent).not.toHaveBeenCalled()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(button(download))
    expect(app.links).toEqual([['章节草稿-17.txt', 'blob:chapter']])
    expect(app.revoke).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(app.revoke).toHaveBeenCalledWith('blob:chapter')
    vi.useRealTimers()
    const blob = app.create.mock.calls[0][0]
    expect(blob.type).toBe('text/plain;charset=utf-8')
    const content = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.readAsText(blob)
    })
    expect(content).toBe(draft)
    expect(app.props.onConfirmLeave).not.toHaveBeenCalled()
  })

  it('二次确认可取消，确认传回副本内容，避免把后来输入误认作已另存', () => {
    const app = fixture()
    fireEvent.click(button(download))
    fireEvent.click(button(leave))
    fireEvent.click(button('取消'))
    expect(app.props.onConfirmLeave).not.toHaveBeenCalled()
    fireEvent.click(button(leave))
    app.props.readContent.mockReturnValue('又改了')
    fireEvent.click(button(confirm))
    expect(app.props.onConfirmLeave.mock.calls).toEqual([[draft]])
  })

  it('下载失败不给出离开按钮，改用复制成功后仍须明确确认', async () => {
    const app = fixture()
    app.click.mockImplementation(() => { throw Error('下载失败') })
    fireEvent.click(button(download))
    expect(screen.queryByText(leave)).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('无法开始下载')
    fireEvent.click(button('复制正文'))
    await waitFor(() => expect(button(leave)).toBeTruthy())
    expect(app.writeText).toHaveBeenCalledWith(draft)
    expect(app.props.onConfirmLeave).not.toHaveBeenCalled()
    fireEvent.click(button(leave))
    fireEvent.click(button(confirm))
    expect(app.props.onConfirmLeave.mock.calls).toEqual([[draft]])
  })

  it('下载和复制都失败时可手动选中原文，不能通过失效副本离开', async () => {
    const app = fixture()
    fireEvent.click(button(download))
    app.create.mockImplementationOnce(() => { throw Error('下载不可用') })
    fireEvent.click(button(download))
    app.writeText.mockRejectedValueOnce(Error('复制不可用'))
    fireEvent.click(button('复制正文'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('复制失败'))
    expect(screen.queryByText(leave)).toBeNull()
    expect(app.props.onConfirmLeave).not.toHaveBeenCalled()
  })

  it('忙时可下载、停止生成和重试，禁止离开与连点重试', () => {
    const app = fixture()
    app.ui.rerender(<MissingChapterNotice {...app.props} busy streaming failed />)
    fireEvent.click(button(download))
    expect(button(leave).disabled).toBe(true)
    fireEvent.click(button('停止生成'))
    expect(app.props.onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(button('重新加载章节列表'))
    app.ui.rerender(<MissingChapterNotice {...app.props} busy refreshing />)
    fireEvent.click(button('正在重试…'))
    expect(app.props.onRetry).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('停止生成')).toBeNull()
    expect(app.props.onConfirmLeave).not.toHaveBeenCalled()
  })
})
