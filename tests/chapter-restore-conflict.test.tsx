// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { novelApi } from '../client/src/api'
import { useChapterArtifacts } from '../client/src/pages/chapter/hooks/useChapterArtifacts'
import { useChapterCandidates } from '../client/src/pages/chapter/hooks/useChapterCandidates'
import { useChapterSave } from '../client/src/pages/chapter/hooks/useChapterSave'

vi.mock('../client/src/api', () => ({ novelApi: {
  chapterPatch: vi.fn(), chapterVersionRestore: vi.fn(), generateCandidates: vi.fn(),
  createVersion: vi.fn(), chapterDetail: vi.fn()
} }))
beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

function setup() {
  let text = '人工原文'
  let answer!: (value: { content: string; currentContent?: string; wordCount: number }) => void
  let fail!: (error: Error) => void
  vi.mocked(novelApi.chapterVersionRestore).mockImplementation(() => new Promise((resolve, reject) => { answer = resolve; fail = reject }))
  vi.mocked(novelApi.generateCandidates).mockResolvedValue({ candidates: [{ versionId: 9, content: '候选', index: 0, wordCount: 2, note: '候选一' }] })
  vi.mocked(novelApi.chapterDetail).mockResolvedValue({ chapter: { content: '服务器新稿' } } as never)
  let pending!: Promise<void>
  const common = {
    novelId: 1, selectedChapter: 10, editorRef: { current: null },
    content: text, readContent: () => text, setContent: vi.fn((v: string) => { text = v }),
    contentLoadingRef: { current: false }, loadedChapterRef: { current: 10 },
    streamingRef: { current: false }, savedContentRef: { current: text }, dirtyRef: { current: false },
    aiDeltaRef: { current: 0 }, humanDeltaRef: { current: 0 }, invalidate: vi.fn().mockResolvedValue(undefined),
    toast: vi.fn(), notify: vi.fn(), onActionError: vi.fn(),
    withBusy: (_key: string, fn: () => Promise<void> | void) => { pending = Promise.resolve().then(fn); return pending },
    confirmFn: (input: { action: () => void }) => input.action()
  }
  const { result } = renderHook(() => {
    const save = useChapterSave(common)
    const opts = { ...common, saveContent: save.saveContent, markConflict: save.markConflict }
    return { save, versions: useChapterArtifacts(opts), candidates: useChapterCandidates(opts) }
  })
  return {
    common, result,
    start: async (mode: '恢复' | '采用') => {
      if (mode === '采用') {
        await act(async () => { await result.current.candidates.generateCandidates(1) })
        await act(async () => { pending = result.current.candidates.adoptCandidate({ versionId: 9 }) })
      } else {
        await act(async () => {
          result.current.versions.versionActions.restore({ id: 9, note: '', createdAt: '', preview: '', wordCount: 5 })
        })
      }
      expect(novelApi.chapterVersionRestore).toHaveBeenCalledOnce()
    },
    finish: async (currentContent?: string) => {
      await act(async () => { answer({ content: '服务器新稿', currentContent, wordCount: 5 }); await pending })
    },
    reject: async (code: string) => {
      await act(async () => { fail(Object.assign(new Error('服务器拒绝'), { code })); await pending })
    },
    type: (v: string) => { text = v; common.dirtyRef.current = true; common.humanDeltaRef.current++ }
  }
}

it.each(['恢复', '采用'] as const)('%s回执到达前继续输入，保存和强制保存均不得覆盖服务器，处理后两稿可取', async mode => {
  const f = setup()
  await f.start(mode)
  f.type('人工原文和新增对白')
  await f.finish()
  expect(f.result.current.save.hasConflict).toBe(true)
  expect(f.result.current.save.hasPendingDraft()).toBe(true)
  expect(f.common.savedContentRef.current).toBe('人工原文')
  expect(f.common.readContent()).toBe('人工原文和新增对白')
  expect(f.common.notify).not.toHaveBeenCalledWith(expect.stringMatching(/已恢复版本|版本已恢复|已采用候选/))
  await act(async () => {
    await expect(f.result.current.save.saveContent()).rejects.toThrow(/草稿/)
    await expect(f.result.current.save.saveContent({ force: true })).rejects.toThrow(/草稿/)
  })
  expect(novelApi.chapterPatch).not.toHaveBeenCalled()
  f.type('接着再写两句')
  await act(async () => { await f.result.current.save.resolveConflict() })
  expect(novelApi.createVersion).toHaveBeenCalledWith(1, 10, expect.any(String), '接着再写两句')
  expect(f.common.readContent()).toBe('服务器新稿')
  expect(f.result.current.save.hasConflict).toBe(false)
  expect(f.result.current.save.hasPendingDraft()).toBe(false)
  expect(novelApi.chapterPatch).not.toHaveBeenCalled()
})

it.each(['恢复', '采用'] as const)('%s回执显示服务器又修改了正文，即使本地未改也不得走无改动保存', async mode => {
  const f = setup()
  await f.start(mode)
  await f.finish('第二次修改')
  expect(f.result.current.save.hasConflict).toBe(true)
  expect(f.common.readContent()).toBe('人工原文')
  await act(async () => { await expect(f.result.current.save.saveContent()).rejects.toThrow(/草稿/) })
  expect(novelApi.chapterPatch).not.toHaveBeenCalled()
})

it.each(['恢复', '采用'] as const)('%s无并发修改时直接载入目标正文', async mode => {
  const f = setup()
  await f.start(mode)
  await f.finish()
  expect(f.common.readContent()).toBe('服务器新稿')
  expect(f.common.savedContentRef.current).toBe('服务器新稿')
  expect(f.result.current.save.hasPendingDraft()).toBe(false)
  expect(f.result.current.save.hasConflict).toBe(false)
})

it.each(['恢复', '采用'] as const)('%s请求被服务器拒绝，正文冲突应立即锁住普通和强制保存', async mode => {
  const f = setup()
  await f.start(mode)
  await f.reject('CHAPTER_CONTENT_CONFLICT')
  expect(f.result.current.save.hasConflict).toBe(true)
  expect(f.common.dirtyRef.current).toBe(true)
  expect(f.common.setContent).not.toHaveBeenCalled()
  await act(async () => {
    await expect(f.result.current.save.saveContent()).rejects.toThrow(/草稿/)
    await expect(f.result.current.save.saveContent({ force: true })).rejects.toThrow(/草稿/)
  })
  expect(novelApi.chapterPatch).not.toHaveBeenCalled()
})

it.each(['恢复', '采用'] as const)('%s目标不存在时不误报正文冲突', async mode => {
  const f = setup()
  await f.start(mode)
  await f.reject('VERSION_NOT_FOUND')
  expect(f.result.current.save.hasConflict).toBe(false)
  expect(f.common.onActionError).toHaveBeenCalledWith('服务器拒绝')
  expect(f.common.readContent()).toBe('人工原文')
})

it.each(['恢复', '采用'] as const)('%s时编辑器拒绝替换，不能将未载入的回执当作底稿', async mode => {
  const f = setup()
  await f.start(mode)
  f.common.setContent.mockImplementationOnce(() => { throw Error('编辑器更新失败') })
  await f.finish()
  expect(f.result.current.save.hasConflict).toBe(true)
  expect(f.common.savedContentRef.current).toBe('人工原文')
  expect(f.common.readContent()).toBe('人工原文')
})
