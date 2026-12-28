// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, afterEach, it, vi } from 'vitest'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { useSuggestion } from '../client/src/pages/chapter/hooks/useSuggestion'
import { SuggestionOverlay } from '../client/src/pages/chapter/ChapterPanels'

const aiAction = vi.hoisted(() => vi.fn())
vi.mock('../client/src/api', () => ({ novelApi: { aiAction } }))

afterEach(() => {
  cleanup()
  aiAction.mockReset()
})

function deferred() {
  let resolve!: (result: { content: string, appliedAt?: number }) => void
  let reject!: (err: Error) => void
  const promise = new Promise<Parameters<typeof resolve>[0]>((ok, fail) => { resolve = ok; reject = fail })
  aiAction.mockReturnValueOnce(promise)
  return { resolve, reject }
}

function mount() {
  const selectedChapterRef = { current: 11 }
  const editorRef = { current: { view: { state: { selection: { main: { head: 4 } } } } } as ReactCodeMirrorRef }
  const insertAi = vi.fn()
  const onActionError = vi.fn()
  const hook = renderHook(() => useSuggestion({
    novelId: 7, selectedChapterRef, selectedChapter: selectedChapterRef.current,
    streaming: false, editorRef, insertAi, onActionError
  }))
  function start() {
    let pending!: Promise<void>
    act(() => { pending = hook.result.current.suggestContinue() })
    return pending
  }
  return { ...hook, selectedChapterRef, insertAi, onActionError, start }
}

describe('光标续写取消与恢复', () => {
  it('等待时可用鼠标取消，不能误插入旧建议', () => {
    const close = vi.fn()
    render(<SuggestionOverlay busy suggestion={{ text: '过期建议', pos: 0 }}
      onClose={close} onAccept={vi.fn()} onRegenerate={vi.fn()} />)
    expect(screen.getByRole('status').textContent).toContain('正在生成续写建议')
    expect(screen.queryByText('过期建议')).toBeNull()
    expect(screen.queryByRole('button', { name: /插入/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /取消续写/ }))
    expect(close).toHaveBeenCalledOnce()
  })

  it.each(['resolve', 'reject'])('取消无需等待模型返回，旧请求 %s 也不会清除新请求的忙状态', async outcome => {
    const old = deferred()
    const next = deferred()
    const f = mount()
    const first = f.start()
    expect(f.result.current.sugBusy).toBe(true)
    const oldSignal = aiAction.mock.calls[0][3] as AbortSignal
    act(() => f.result.current.resetSuggestion())
    expect(oldSignal.aborted).toBe(true)
    expect(f.result.current.sugBusy).toBe(false)
    const second = f.start()
    expect(aiAction).toHaveBeenCalledTimes(2)
    await act(async () => {
      if (outcome === 'resolve') old.resolve({ content: '旧建议' })
      else old.reject(Error('已中止'))
      await first
    })
    expect(f.result.current.sugBusy).toBe(true)
    expect(f.result.current.hasSuggestion()).toBe(false)
    expect(f.onActionError.mock.calls).toEqual([[null], [null]])
    await act(async () => { next.resolve({ content: '新建议', appliedAt: 0 }); await second })
    expect(f.result.current.sugBusy).toBe(false)
    act(() => f.result.current.acceptSuggestion())
    expect(f.insertAi.mock.calls).toEqual([['新建议', 0]])
    expect(f.result.current.suggestion).toBeNull()
  })

  it('同一事件循环连按续写仅发出一次模型请求', async () => {
    const request = deferred()
    const f = mount()
    let pending!: Promise<void[]>
    act(() => { pending = Promise.all([f.result.current.suggestContinue(), f.result.current.suggestContinue()]) })
    expect(aiAction).toHaveBeenCalledOnce()
    await act(async () => { request.resolve({ content: '唯一建议' }); await pending })
    expect(f.result.current.suggestion).toEqual({ text: '唯一建议', pos: 4 })
  })

  it('切章后再次续写，旧章迟到结果不能覆盖当前建议', async () => {
    const old = deferred()
    aiAction.mockResolvedValueOnce({ content: '第二章建议' })
    const f = mount()
    const first = f.start()
    act(() => {
      f.selectedChapterRef.current = 22
      f.result.current.resetSuggestion()
    })
    f.rerender()
    await act(async () => { await f.result.current.suggestContinue() })
    expect(aiAction.mock.calls.map(c => c[1])).toEqual([11, 22])
    await act(async () => { old.resolve({ content: '第一章建议' }); await first })
    expect(f.result.current.suggestion?.text).toBe('第二章建议')
  })

  it('离开工作区时中止请求，卸载后不再通知错误', async () => {
    const request = deferred()
    const f = mount()
    const pending = f.start()
    f.unmount()
    expect(aiAction.mock.calls[0][3].aborted).toBe(true)
    request.reject(Error('中止'))
    await pending
    expect(f.onActionError.mock.calls).toEqual([[null]])
  })

  it('真实失败释放忙状态，可重新生成并关闭已返回的建议', async () => {
    aiAction.mockRejectedValueOnce(Error('暂不可用')).mockResolvedValueOnce({ content: '可用建议' })
    const f = mount()
    await act(async () => { await f.result.current.suggestContinue() })
    expect(f.onActionError).toHaveBeenLastCalledWith('暂不可用')
    expect(f.result.current.sugBusy).toBe(false)
    await act(async () => { await f.result.current.suggestContinue() })
    expect(f.result.current.hasSuggestion()).toBe(true)
    act(() => f.result.current.resetSuggestion())
    expect(f.result.current.suggestion).toBeNull()
    expect(f.insertAi).not.toHaveBeenCalled()
  })

  it('重新生成期间不能用 Tab 插入旧建议', async () => {
    aiAction.mockResolvedValueOnce({ content: '旧建议' })
    const request = deferred()
    const f = mount()
    await act(async () => { await f.result.current.suggestContinue() })
    const pending = f.start()
    expect(f.result.current.hasSuggestion()).toBe(false)
    act(() => f.result.current.acceptSuggestion())
    expect(f.insertAi).not.toHaveBeenCalled()
    await act(async () => { request.resolve({ content: '新建议' }); await pending })
    expect(f.result.current.suggestion?.text).toBe('新建议')
  })
})
