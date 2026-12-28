// @vitest-environment jsdom
// FC-1506 回归：候选采用在切章、改稿、重复触发与晚到响应下的写回边界（仅合成数据）。
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { novelApi } from '../client/src/api'
import { useChapterCandidates } from '../client/src/pages/chapter/hooks/useChapterCandidates'

vi.mock('../client/src/api', () => ({ novelApi: {
  chapterPatch: vi.fn(), chapterVersionRestore: vi.fn(), generateCandidates: vi.fn(),
  createVersion: vi.fn(), chapterDetail: vi.fn()
} }))
beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

type RestoreReply = { content: string; currentContent?: string; wordCount: number }
type FakeChapter = { text: string; saved: string; dirty: boolean }

function setup() {
  const chapters = new Map<number, FakeChapter>([
    [10, { text: '第十章人工原稿', saved: '第十章人工原稿', dirty: false }],
    [11, { text: '第十一章人工原稿', saved: '第十一章人工原稿', dirty: false }],
  ])
  let current = 10
  const savedContentRef = { current: '第十章人工原稿' }
  const dirtyRef = { current: false }
  const saveContent = vi.fn().mockResolvedValue(undefined)
  const invalidate = vi.fn().mockResolvedValue(undefined)
  const notify = vi.fn()
  const onActionError = vi.fn()
  const markConflict = vi.fn()
  const setContent = vi.fn((value: string) => { chapters.get(current)!.text = value })

  let answerRestore!: (value: RestoreReply) => void
  vi.mocked(novelApi.chapterVersionRestore).mockImplementation(() => new Promise(resolve => {
    answerRestore = resolve
  }))
  let answerGenerate!: (value: { candidates: Array<{ index: number; note: string; content: string; wordCount: number; versionId: number }> }) => void
  vi.mocked(novelApi.generateCandidates).mockImplementation(() => new Promise(resolve => { answerGenerate = resolve as never }))

  const { result, rerender } = renderHook(({ chapterId }: { chapterId: number }) => useChapterCandidates({
    novelId: 1, selectedChapter: chapterId, setContent,
    savedContentRef, dirtyRef, invalidate, notify, onActionError, saveContent, markConflict,
    readContent: () => chapters.get(chapterId)!.text,
  }), { initialProps: { chapterId: 10 } })

  const switchTo = async (next: number) => {
    const from = chapters.get(current)!
    from.saved = savedContentRef.current
    from.dirty = dirtyRef.current
    current = next
    const to = chapters.get(next)!
    savedContentRef.current = to.saved
    dirtyRef.current = to.dirty
    await act(async () => { rerender({ chapterId: next }) })
  }
  const beginGenerate = async (chapterId: number) => {
    let pending!: Promise<void>
    await act(async () => { pending = result.current.generateCandidates(1) })
    return { pending, chapterId }
  }
  const finishGenerate = async (job: { pending: Promise<void>; chapterId: number }, ids: number[]) => {
    const candidates = ids.map((versionId, index) => ({ index, note: '合成候选' + index, content: '合成候选正文' + versionId, wordCount: 6, versionId }))
    await act(async () => { answerGenerate({ candidates }); await job.pending })
  }
  const generate = async (ids: number[]) => finishGenerate(await beginGenerate(current), ids)
  const beginAdopt = async (versionId: number) => {
    let pending!: Promise<void>
    await act(async () => { pending = result.current.adoptCandidate({ versionId }) })
    return { pending }
  }
  const finishAdopt = async (pending: Promise<void>, reply?: RestoreReply) => {
    await act(async () => { answerRestore(reply ?? { content: '合成候选正文9', wordCount: 6 }); await pending })
  }
  const type = (value: string) => {
    chapters.get(current)!.text = value
    dirtyRef.current = true
  }
  return {
    result, chapters, savedContentRef, dirtyRef, saveContent, invalidate, notify, onActionError, markConflict, setContent,
    switchTo, beginGenerate, finishGenerate, generate, beginAdopt, finishAdopt, type,
  }
}

it('切章后旧候选立即失效：新章与切回原章都不能采用旧 versionId', async () => {
  const f = setup()
  await f.generate([9])
  expect(f.result.current.candidates?.map(c => c.versionId)).toEqual([9])
  const oldAdopt = f.result.current.adoptCandidate
  await f.switchTo(11)
  expect(f.result.current.candidates).toBeNull()
  expect(f.result.current.openCandidatesPanel).toBe(false)
  await (await f.beginAdopt(9)).pending
  expect(novelApi.chapterVersionRestore).not.toHaveBeenCalled()
  expect(f.saveContent).not.toHaveBeenCalled()
  expect(f.markConflict).not.toHaveBeenCalled()
  expect(f.notify).not.toHaveBeenCalledWith(expect.stringMatching(/已采用候选/))
  await f.switchTo(10)
  expect(f.result.current.candidates).toBeNull()
  expect(f.result.current.openCandidatesPanel).toBe(false)
  await (await f.beginAdopt(9)).pending
  expect(novelApi.chapterVersionRestore).not.toHaveBeenCalled()
  await act(async () => { void oldAdopt({ versionId: 9 }) })
  expect(novelApi.chapterVersionRestore).not.toHaveBeenCalled()
  expect(f.chapters.get(10)?.text).toBe('第十章人工原稿')
})

it('旧章候选生成晚到：丢弃回执，不把旧候选挂到新章，也不误报成功', async () => {
  const f = setup()
  const stale = await f.beginGenerate(10)
  expect(novelApi.generateCandidates).toHaveBeenLastCalledWith(1, 10, 1, undefined)
  await f.switchTo(11)
  await f.finishGenerate(stale, [9])
  expect(f.result.current.candidates).toBeNull()
  expect(f.result.current.openCandidatesPanel).toBe(false)
  expect(f.result.current.candidatesBusy).toBe(false)
  expect(f.notify).not.toHaveBeenCalledWith(expect.stringMatching(/已生成/))
  expect(f.onActionError.mock.calls.filter(([message]) => message !== null)).toEqual([])
  await f.generate([12])
  expect(novelApi.generateCandidates).toHaveBeenLastCalledWith(1, 11, 1, undefined)
  expect(f.result.current.candidates?.map(c => c.versionId)).toEqual([12])
  expect(f.result.current.openCandidatesPanel).toBe(true)
})

it('采用在途时切到另一章并继续输入：晚到成功回执不得写入新章、不锁新章、不碰旧章正文', async () => {
  const f = setup()
  await f.generate([9])
  const { pending } = await f.beginAdopt(9)
  expect(novelApi.chapterVersionRestore).toHaveBeenCalledWith(1, 10, 9, expect.objectContaining({ expectedContent: '第十章人工原稿' }))
  await f.switchTo(11)
  f.type('第十一章新增草稿')
  await f.finishAdopt(pending)
  expect(f.chapters.get(11)?.text).toBe('第十一章新增草稿')
  expect(f.savedContentRef.current).toBe('第十一章人工原稿')
  expect(f.dirtyRef.current).toBe(true)
  expect(f.setContent).not.toHaveBeenCalled()
  expect(f.markConflict).not.toHaveBeenCalled()
  expect(f.onActionError.mock.calls.filter(([message]) => message !== null)).toEqual([])
  expect(f.notify).not.toHaveBeenCalledWith(expect.stringMatching(/已采用候选/))
  expect(f.result.current.openCandidatesPanel).toBe(false)
  expect(novelApi.chapterPatch).not.toHaveBeenCalled()
  await f.switchTo(10)
  expect(f.chapters.get(10)?.text).toBe('第十章人工原稿')
  expect(f.savedContentRef.current).toBe('第十章人工原稿')
})

it('采用在途时切走再切回同一章（epoch 已变）：晚到回执不得覆盖切回后的新输入', async () => {
  const f = setup()
  await f.generate([9])
  const { pending } = await f.beginAdopt(9)
  await f.switchTo(11)
  await f.switchTo(10)
  f.type('切回第十章后新写的段落')
  await f.finishAdopt(pending)
  expect(f.chapters.get(10)?.text).toBe('切回第十章后新写的段落')
  expect(f.dirtyRef.current).toBe(true)
  expect(f.markConflict).not.toHaveBeenCalled()
  expect(f.onActionError.mock.calls.filter(([message]) => message !== null)).toEqual([])
  expect(f.notify).not.toHaveBeenCalledWith(expect.stringMatching(/已采用候选/))
  expect(novelApi.chapterPatch).not.toHaveBeenCalled()
})

it('同一候选在途时连点两次采用：busy 锁只放行一次恢复请求和一次成功通知', async () => {
  const f = setup()
  await f.generate([9])
  const first = await f.beginAdopt(9)
  const second = await f.beginAdopt(9)
  await second.pending
  expect(f.result.current.isBusy()).toBe(true)
  expect(novelApi.chapterVersionRestore).toHaveBeenCalledOnce()
  await f.finishAdopt(first.pending)
  expect(novelApi.chapterVersionRestore).toHaveBeenCalledOnce()
  expect(f.saveContent).toHaveBeenCalledOnce()
  expect(f.setContent).toHaveBeenCalledOnce()
  expect(f.setContent).toHaveBeenCalledWith('合成候选正文9')
  expect(f.notify).toHaveBeenCalledWith(expect.stringMatching(/已采用候选 #9/))
  expect(f.result.current.openCandidatesPanel).toBe(false)
  expect(f.result.current.isBusy()).toBe(false)
  expect(f.chapters.get(10)?.text).toBe('合成候选正文9')
  expect(f.savedContentRef.current).toBe('合成候选正文9')
})

it('采用成功后不允许当前或先前保留的回调再次采用', async () => {
  const f = setup()
  await f.generate([9])
  const oldAdopt = f.result.current.adoptCandidate
  const first = await f.beginAdopt(9)
  await f.finishAdopt(first.pending)
  expect(f.result.current.candidates).toBeNull()
  await act(async () => {
    void oldAdopt({ versionId: 9 })
    void f.result.current.adoptCandidate({ versionId: 9 })
  })
  expect(novelApi.chapterVersionRestore).toHaveBeenCalledOnce()
  expect(f.saveContent).toHaveBeenCalledOnce()
})

it.each(['关闭', '换批次'])('%s后即使版本编号相同，旧面板也不可采用', async mode => {
  const f = setup()
  await f.generate([9])
  const oldAdopt = f.result.current.adoptCandidate
  if (mode === '关闭') act(() => f.result.current.closeCandidates())
  else await f.generate([9])
  await act(async () => { void oldAdopt({ versionId: 9 }) })
  expect(f.saveContent).not.toHaveBeenCalled()
  expect(novelApi.chapterVersionRestore).not.toHaveBeenCalled()
})

it.each(['生成途中', '对比时', '保存时'])('%s变更过正文，不能用旧候选覆盖新稿', async time => {
  const f = setup()
  const job = await f.beginGenerate(10)
  const revise = () => {
    f.type('作者又补了一句')
    f.savedContentRef.current = '作者又补了一句'
    f.dirtyRef.current = false
  }
  if (time === '生成途中') revise()
  await f.finishGenerate(job, [9])
  if (time === '对比时') revise()
  if (time === '保存时') f.saveContent.mockImplementationOnce(async () => revise())
  await act(async () => { void f.result.current.adoptCandidate({ versionId: 9 }) })
  expect(novelApi.chapterVersionRestore).not.toHaveBeenCalled()
  expect(f.chapters.get(10)?.text).toBe('作者又补了一句')
  expect(f.result.current.candidates).toBeNull()
  expect(f.onActionError).toHaveBeenCalledWith(expect.stringContaining('正文'))
})

it('空白候选不可采用', async () => {
  const f = setup()
  vi.mocked(novelApi.generateCandidates).mockResolvedValueOnce({
    candidates: [{ versionId: 5, note: '', content: '   ', index: 0, wordCount: 0 }]
  })
  await act(async () => { await f.result.current.generateCandidates(1) })
  await act(async () => { void f.result.current.adoptCandidate({ versionId: 5 }) })
  expect(f.saveContent).not.toHaveBeenCalled()
  expect(novelApi.chapterVersionRestore).not.toHaveBeenCalled()
})
