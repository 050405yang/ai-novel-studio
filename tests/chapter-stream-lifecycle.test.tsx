// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateChapterSse, novelApi, type GenerateHandlers } from '../client/src/api'
import { useGenerationController, type GenerationControllerDeps } from '../client/src/pages/chapter/hooks/useGenerationController'

vi.mock('../client/src/api', () => ({ generateChapterSse: vi.fn(), novelApi: { chapterDetail: vi.fn(), createVersion: vi.fn() } }))

const frames = new Map<number, FrameRequestCallback>()
beforeEach(() => {
  let id = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++id, fn); return id })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
})
afterEach(() => {
  cleanup()
  frames.clear()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

function setup(initial = '原稿') {
  const text = { current: initial }
  const requests: { events: GenerateHandlers; signal: AbortSignal; finish: () => void }[] = []
  vi.mocked(generateChapterSse).mockImplementation((_n, _c, events, signal) =>
    new Promise<void>(finish => { requests.push({ events, signal: signal!, finish }) }))
  const confirm = vi.fn<GenerationControllerDeps['confirmFn']>()
  const deps = {
    novelId: 1, selectedChapter: 2, editorRef: { current: null }, content: initial,
    savedContentRef: { current: initial }, dirtyRef: { current: false }, streamingRef: { current: false },
    setContent: vi.fn((v: string | ((previous: string) => string)) => { text.current = typeof v === 'function' ? v(text.current) : v }),
    confirmFn: confirm, guidanceDraft: '', buildInclude: () => undefined, canStart: (): boolean => true,
    invalidate: vi.fn().mockResolvedValue(undefined), onActionError: vi.fn(), onGenerated: vi.fn()
  }
  const hook = renderHook(props => useGenerationController(props), { initialProps: deps })
  const ask = async () => {
    await act(async () => { await hook.result.current.generate() })
    return confirm.mock.calls.at(-1)![0].action
  }
  const start = async () => {
    const action = await ask()
    act(() => action())
    return requests.at(-1)!
  }
  return { ...hook, deps, text, requests, confirm, ask, start }
}

describe('正文流的确认、取消与失败恢复', () => {
  it('空章在流中出错时清空已显示和待刷新的增量，恢复空稿', async () => {
    const { start, text, deps, result } = setup('')
    const req = await start()
    act(() => {
      req.events.onDelta?.('半段')
      for (const [id, frame] of frames) { frames.delete(id); frame(0) }
      req.events.onDelta?.('未落定')
    })
    expect(text.current).toBe('半段')
    await act(async () => { req.events.onError?.('连接断开'); req.finish() })
    expect(text.current).toBe('')
    expect(frames.size).toBe(0)
    expect(deps.onActionError).toHaveBeenLastCalledWith('连接断开')
    expect(result.current.streaming).toBe(false)
  })

  it.each(['EOF', 'reject'])('%s 未收到服务端终态时恢复原稿并释放任务', async reason => {
    const { start, text, deps, result } = setup()
    vi.mocked(generateChapterSse).mockImplementationOnce(async (_n, _c, events) => {
      events.onDelta?.('不完整的开头')
      if (reason === 'reject') throw Error('模拟内部错误')
    })
    await start()
    await act(async () => {})
    expect(text.current).toBe('原稿')
    expect(deps.onActionError).toHaveBeenLastCalledWith(expect.stringContaining('恢复'))
    expect(deps.streamingRef.current).toBe(false)
    expect(result.current.streamStat).toBeNull()
    expect(frames.size).toBe(0)
  })

  it.each(['busy', 'read-mode'])('确认期间 %s 已变化时不启动模型，即使没有编辑器实例', async change => {
    const { ask, requests, rerender, deps } = setup()
    const action = await ask()
    rerender(change === 'busy' ? { ...deps, canStart: () => false } : { ...deps, content: '新正文' })
    act(() => action())
    expect(requests).toHaveLength(0)
    expect(deps.setContent).not.toHaveBeenCalled()
    expect(deps.onActionError).toHaveBeenCalledWith(expect.stringContaining('变化'))
  })

  it.each(['done', 'aborted'])('%s 空白回执不替换编辑中的手稿，也不将草稿标为已保存', async terminal => {
    const { start, text, deps, result } = setup('仍在编辑的手稿')
    deps.savedContentRef.current = '原稿'
    deps.dirtyRef.current = true
    const req = await start()
    await act(async () => {
      const payload = { content: ' \n', wordCount: 0, persisted: true, usage: {} }
      if (terminal === 'done') await req.events.onDone?.(payload)
      else await req.events.onAborted?.(payload)
      req.finish()
    })
    expect(text.current).toBe('仍在编辑的手稿')
    expect(deps.savedContentRef.current).toBe('原稿')
    expect(deps.dirtyRef.current).toBe(true)
    expect(deps.onGenerated).not.toHaveBeenCalledWith(expect.stringContaining('生成完成'))
    expect(deps.invalidate).toHaveBeenCalledTimes(1)
    expect(result.current.streaming).toBe(false)
  })

  it('冲突核对失败时恢复原稿，重复终态与尾段无权覆盖', async () => {
    const { start, text, deps, result } = setup()
    const req = await start()
    vi.mocked(novelApi.chapterDetail).mockRejectedValueOnce(Error('内部信息'))
    await act(async () => {
      await req.events.onDone?.({ content: '候选', wordCount: 2, persisted: false, usage: {} })
      req.events.onDelta?.('不应写入')
      req.events.onError?.('迟到错误')
      req.finish()
    })
    expect(text.current).toBe('原稿')
    expect(deps.savedContentRef.current).toBe('原稿')
    expect(deps.onActionError).toHaveBeenLastCalledWith(expect.stringContaining('核对'))
    expect(deps.onGenerated).not.toHaveBeenCalled()
    expect(result.current.streaming).toBe(false)
    expect(frames.size).toBe(0)
  })

  it('取消时无法保留累积结果，优先恢复未保存的人工稿', async () => {
    const { start, text, deps } = setup('未保存的人工稿')
    deps.savedContentRef.current = '旧存档'
    deps.dirtyRef.current = true
    const req = await start()
    vi.mocked(novelApi.createVersion).mockRejectedValueOnce(Error('内部信息'))
    await act(async () => {
      await req.events.onAborted?.({ content: '流中累积', wordCount: 4, localFallback: true })
      req.finish()
    })
    expect(text.current).toBe('未保存的人工稿')
    expect(deps.savedContentRef.current).toBe('旧存档')
    expect(deps.dirtyRef.current).toBe(true)
    expect(deps.onActionError).toHaveBeenLastCalledWith(expect.stringContaining('人工稿'))
    expect(deps.onGenerated).not.toHaveBeenCalled()
  })

  it('刷新失败只说明刷新问题，已保存正文不可恢复成旧稿', async () => {
    const { start, text, deps } = setup()
    const req = await start()
    deps.invalidate.mockRejectedValueOnce(Error('内部信息'))
    await act(async () => {
      await req.events.onDone?.({ content: '已落库', wordCount: 3, usage: {} })
      req.events.onError?.('迟到错误')
      req.finish()
    })
    expect(text.current).toBe('已落库')
    expect(deps.savedContentRef.current).toBe('已落库')
    expect(deps.dirtyRef.current).toBe(false)
    expect(deps.onActionError).toHaveBeenLastCalledWith(expect.stringContaining('刷新'))
    expect(deps.onGenerated).toHaveBeenCalledTimes(1)
  })

  it('一次授权不会再次扣费，取消后可重试，旧事件不影响新流', async () => {
    const { ask, start, requests, text, deps, result } = setup()
    const action = await ask()
    act(() => { action(); action() })
    expect(requests).toHaveLength(1)
    const first = requests[0]
    act(() => result.current.cancelGenerate())
    expect(first.signal.aborted).toBe(true)
    vi.mocked(novelApi.chapterDetail).mockResolvedValue({ chapter: { content: '原稿' } } as never)
    await act(async () => {
      await first.events.onAborted?.({ content: '', wordCount: 0, localFallback: true })
      first.finish()
    })
    expect(deps.onGenerated).toHaveBeenLastCalledWith(expect.not.stringContaining('已保留为待采用版本'))
    expect(deps.onGenerated).toHaveBeenCalledTimes(1)
    expect(novelApi.createVersion).not.toHaveBeenCalled()
    act(() => action())
    expect(requests).toHaveLength(1)
    const second = await start()
    expect(requests).toHaveLength(2)
    act(() => {
      first.events.onDelta?.('旧片段')
      first.events.onError?.('旧请求错误')
      result.current.cancelGenerate()
    })
    expect(second.signal.aborted).toBe(true)
    expect(deps.streamingRef.current).toBe(true)
    expect(deps.onActionError).not.toHaveBeenCalledWith('旧请求错误')
    await act(async () => {
      await second.events.onAborted?.({ content: '新片段', wordCount: 3 })
      second.finish()
    })
    expect(text.current).toBe('新片段')
    expect(deps.streamingRef.current).toBe(false)
  })

  it('旧章在途时切章，旧尾段和迟到的 finally 都不能改写新章或解除新任务', async () => {
    const { deps, text, rerender, result, start } = setup()
    const old = await start()
    act(() => old.events.onDelta?.('旧章尾段'))
    text.current = '新章'
    rerender({ ...deps, selectedChapter: 3, content: '新章' })
    expect(old.signal.aborted).toBe(true)
    expect(frames.size).toBe(0)
    const next = await start()
    expect(next).not.toBe(old)
    await act(async () => { old.events.onError?.('过期错误'); old.finish() })
    expect(text.current).toBe('')
    expect(result.current.streaming).toBe(true)
    expect(deps.streamingRef.current).toBe(true)
    await act(async () => {
      await next.events.onDone?.({ content: '新章正文', wordCount: 4, usage: {} })
      next.finish()
    })
    expect(text.current).toBe('新章正文')
    expect(deps.streamingRef.current).toBe(false)
  })

  it('离开工作台后取消待刷新的尾段，流结束也不再写正文', async () => {
    const { start, unmount, deps } = setup()
    const req = await start()
    act(() => req.events.onDelta?.('尾段'))
    deps.setContent.mockClear()
    unmount()
    await act(async () => { req.finish() })
    expect(req.signal.aborted).toBe(true)
    expect(deps.setContent).not.toHaveBeenCalled()
    expect(frames.size).toBe(0)
  })
})
