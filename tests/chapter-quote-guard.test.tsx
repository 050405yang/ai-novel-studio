// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { useIssueEditor } from '../client/src/pages/chapter/hooks/useIssueEditor'
import { useAiDrafts } from '../client/src/pages/chapter/hooks/useAiDrafts'
import { ConsistencyIssuesPanel } from '../client/src/pages/chapter/ConsistencyIssuesPanel'

const api = vi.hoisted(() => ({ aiAction: vi.fn(), createVersion: vi.fn(), consistencyIssues: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: api, studioApi: {} }))

afterEach(() => { cleanup(); vi.useRealTimers(); vi.resetAllMocks() })

function editor(text?: string) {
  const focus = vi.fn()
  const dispatch = vi.fn()
  const view = { focus, dispatch, state: { doc: { toString: () => text }, selection: { main: { from: 0, head: 1, to: 1 } } } }
  const ready = { view } as unknown as ReactCodeMirrorRef
  const editorRef = { current: text === undefined ? null : ready }
  return { editorRef, ready, focus, dispatch, notify: vi.fn(), openEditor: vi.fn() }
}

describe('检查后定位到当前正文', () => {
  it('编辑器延迟挂载后定位最新一次请求，并只聚焦一次', () => {
    vi.useFakeTimers()
    const options = editor('甲账本乙')
    options.editorRef.current = null
    const { result } = renderHook(() => useIssueEditor({ chapterId: 3, ...options }))
    act(() => { result.current('甲'); result.current('账本'); vi.advanceTimersToNextFrame() })
    options.editorRef.current = options.ready
    act(() => vi.runAllTimers())
    expect(options.dispatch).toHaveBeenCalledWith({ selection: { anchor: 1, head: 3 }, scrollIntoView: true })
    expect(options.focus).toHaveBeenCalledTimes(1)
    expect(options.notify).not.toHaveBeenCalled()
  })

  it('编辑器一直未挂载时有限重试并提示', () => {
    vi.useFakeTimers()
    const options = editor()
    const { result } = renderHook(() => useIssueEditor({ chapterId: 3, ...options }))
    act(() => { result.current('账本'); vi.advanceTimersByTime(2000) })
    expect(options.notify).toHaveBeenCalledWith(expect.stringMatching(/编辑器.*重试/))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('切章或卸载时停止等待，不抢走新编辑器焦点', () => {
    vi.useFakeTimers()
    const options = editor('账本')
    options.editorRef.current = null
    const { result, rerender, unmount } = renderHook((chapterId: number) => useIssueEditor({ chapterId, ...options }), { initialProps: 3 })
    act(() => { result.current('账本'); vi.advanceTimersToNextFrame() })
    rerender(4)
    options.editorRef.current = options.ready
    act(() => vi.runAllTimers())
    act(() => result.current('账本'))
    unmount()
    act(() => vi.runAllTimers())
    expect(options.focus).not.toHaveBeenCalled()
    expect(options.notify).not.toHaveBeenCalled()
  })

  it('重复原句只提示如何查找，保留原选区', () => {
    vi.useFakeTimers()
    const options = editor('甲账本，乙账本')
    const { result } = renderHook(() => useIssueEditor({ chapterId: 3, ...options }))
    act(() => { result.current('账本'); vi.runAllTimers() })
    expect(options.focus).toHaveBeenCalled()
    expect(options.dispatch).not.toHaveBeenCalled()
    expect(options.notify).toHaveBeenCalledWith(expect.stringMatching(/查找/))
  })
})

function drafts(text?: string) {
  const options = { ...editor(text), selectedChapter: 3, novelId: 2, saveContent: vi.fn(async () => {}),
    applySelection: vi.fn(), insertAt: vi.fn(), onError: vi.fn() }
  api.aiAction.mockResolvedValue({ content: '新句' })
  api.createVersion.mockResolvedValue({ versionId: 20 })
  const { result } = renderHook(() => useAiDrafts(options))
  return { options, result }
}

describe('按证据修句', () => {
  it.each(['账本', '丢失', '  ', ''])('拒绝无法唯一定位的证据 %j，不回退到其他选区', async quote => {
    const { options, result } = drafts('甲账本，乙账本')
    await act(() => result.current.request('polish', '修句', quote))
    expect(options.saveContent).not.toHaveBeenCalled()
    expect(api.aiAction).not.toHaveBeenCalled()
    expect(api.createVersion).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledWith(expect.stringMatching(/原句/))
    expect(result.current.drafts).toHaveLength(0)
  })

  it('编辑器尚未就绪时不请求模型，并提示重试', async () => {
    const { options, result } = drafts()
    await act(() => result.current.request('polish', '修句', '账本'))
    expect(api.aiAction).not.toHaveBeenCalled()
    expect(options.onError).toHaveBeenCalledWith(expect.stringMatching(/编辑器.*重试/))
  })

  it('唯一证据只替换版本中的目标句，正文等待作者采用', async () => {
    const { result, options } = drafts('甲账本乙')
    await act(() => result.current.request('polish', '修句', '账本'))
    expect(api.aiAction).toHaveBeenCalledWith(2, 3, { action: 'polish', instruction: '修句', selection: '账本' })
    expect(api.createVersion).toHaveBeenCalledWith(2, 3, expect.any(String), '甲新句乙')
    expect(result.current.drafts[0]).toMatchObject({ from: 1, to: 3 })
    expect(options.applySelection).not.toHaveBeenCalled()
  })

  it('作者自己选区仍可修重复句，续写仍取光标', async () => {
    const { result } = drafts('甲账本，甲账本')
    await act(() => result.current.request('polish'))
    await act(() => result.current.request('continue'))
    expect(api.aiAction.mock.calls.map(call => call[2])).toEqual([{ action: 'polish', selection: '甲' }, { action: 'continue', cursorPosition: 1 }])
  })
})

it('问题卡保留定位入口，停用有歧义的修句并说明如何查找', async () => {
  const flow = { content: '甲账本，乙账本', onEdit: vi.fn(), blocked: null, nextLabel: '下一章', onNext: vi.fn() }
  const onFix = vi.fn()
  api.consistencyIssues.mockResolvedValue({ total: 1, issues: [
    { id: 'a', source: 'lore', level: 'warn', chapter: 3, message: '证据', quote: '账本', fixHint: '补一句解释' }
  ] })
  render(<ConsistencyIssuesPanel novelId={2} chapterId={3} onFix={onFix} flow={flow} />)
  fireEvent.click(screen.getByText('扫描一致性问题'))
  fireEvent.click(await screen.findByRole('button', { name: /展开改法/ }))
  fireEvent.click(screen.getByText('定位原句'))
  expect(flow.onEdit).toHaveBeenCalledWith('账本')
  fireEvent.click(screen.getByText('让 AI 修这句'))
  expect(onFix).not.toHaveBeenCalled()
  expect(screen.getByText(/查找/)).toBeTruthy()
})
