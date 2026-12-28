// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { EditorView } from '@codemirror/view'
import { aiWrite, useEditorSession } from '../client/src/pages/chapter/hooks/useEditorSession'
import { useReviewWriteback } from '../client/src/pages/chapter/hooks/useReviewWriteback'
import { PolishPanel } from '../client/src/pages/chapter/PolishPanel'
import { DeslopPanel } from '../client/src/pages/chapter/DeslopPanel'

const api = vi.hoisted(() => ({
  preview: vi.fn(), apply: vi.fn(), consistencyDeslop: vi.fn(), deslopProposal: vi.fn(),
  adopt: vi.fn(), chapterPatch: vi.fn()
}))
vi.mock('../client/src/api', () => ({ polishApi: api, reviewProposalApi: api, novelApi: api }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const before = '他缓缓抬头。'
const after = '他抬头。'
const diff = { lines: [{ type: 'del', text: before }, { type: 'add', text: after }], added: 1, removed: 1 }
const changes = [{ batch: 'expression', rule: '缓缓', from: before, to: after }]

function setup() {
  let live = before
  const dispatch = vi.fn(({ changes, annotations }) => {
    expect(annotations.type).toBe(aiWrite)
    live = changes.insert
  })
  const editor = { view: { state: { doc: { toString: () => live, get length() { return live.length } } }, dispatch } }
  const deps = {
    novelId: 2, editorRef: { current: editor as unknown as ReactCodeMirrorRef },
    savedContentRef: { current: before }, dirtyRef: { current: false },
    streamingRef: { current: false }, contentLoadingRef: { current: false }, loadedChapterRef: { current: 4 },
    onActionError: vi.fn(), invalidate: vi.fn().mockResolvedValue(undefined), notify: vi.fn(), toast: vi.fn()
  }
  const hook = renderHook(({ selectedChapter }) => {
    const options = { ...deps, selectedChapter }
    const session = useEditorSession(options)
    const writeback = useReviewWriteback({ ...options, session })
    return { session, writeback }
  }, { initialProps: { selectedChapter: 4 } })
  return { ...deps, ...hook, dispatch, live: () => live, type: (text: string) => { live = text } }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const wait = new Promise<T>((done) => { resolve = done })
  return { wait, resolve }
}

describe('正文章节与审改回写', () => {
  it('真实 CodeMirror 事务回写后反复重选不计入人工输入，下一次保存只上报新写的字', async () => {
    const deps = {
      novelId: 2, selectedChapter: 4, editorRef: { current: {} as ReactCodeMirrorRef },
      savedContentRef: { current: before }, dirtyRef: { current: false },
      streamingRef: { current: false }, contentLoadingRef: { current: false }, loadedChapterRef: { current: 4 },
      onActionError: vi.fn(), invalidate: vi.fn().mockResolvedValue(undefined), notify: vi.fn(), toast: vi.fn()
    }
    const { result } = renderHook(() => {
      const session = useEditorSession(deps)
      return { session, writeback: useReviewWriteback({ ...deps, session }) }
    })
    const view = new EditorView({
      doc: before,
      extensions: [EditorView.updateListener.of(update => {
        const { session } = result.current
        if (update.docChanged) {
          deps.dirtyRef.current = true
          session.setContent(update.state.doc.toString())
        }
        session.updateSelectionInfo()
        session.trackHumanWords({ docChanged: update.docChanged, transactions: [...update.transactions], changes: update.changes })
      })]
    })
    deps.editorRef.current.view = view
    try {
      act(() => view.dispatch({ selection: { anchor: 0, head: before.length } }))
      await act(async () => {
        expect((await result.current.writeback.write(before, async () => ({ content: after }))).state).toBe('synced')
      })
      act(() => {
        view.dispatch({ selection: { anchor: 0, head: after.length } })
        view.dispatch({ selection: { anchor: 1 } })
        view.dispatch({ selection: { anchor: 0, head: after.length } })
      })
      expect(view.state.doc.toString()).toBe(after)
      expect(result.current.session.selectionInfo.text).toBe(after)
      expect(result.current.session.wordStats).toEqual({ ai: 0, human: 0 })
      expect(result.current.session.hasPendingDraft()).toBe(false)
      await act(() => result.current.session.saveContent())
      expect(api.chapterPatch).not.toHaveBeenCalled()
      act(() => view.dispatch({ changes: { from: after.length, insert: '天晴。' } }))
      expect(result.current.session.wordStats).toEqual({ ai: 0, human: 2 })
      await act(() => result.current.session.saveContent())
      expect(api.chapterPatch).toHaveBeenCalledOnce()
      const body = api.chapterPatch.mock.calls[0][2]
      expect(body).toMatchObject({ content: after + '天晴。', expectedContent: after, humanWordsDelta: 2 })
      expect(body).not.toHaveProperty('aiWordsDelta')
      expect(result.current.session.wordStats).toEqual({ ai: 0, human: 0 })
      expect(result.current.session.hasPendingDraft()).toBe(false)
    } finally { view.destroy() }
  })

  it('润色切换批次作废预览，重新预览后同步 CodeMirror、正文状态及保存底稿', async () => {
    const d = setup()
    api.preview.mockResolvedValue({ before, after, changed: true, changes, diff })
    api.apply.mockResolvedValue({ changed: true, content: after, wordCount: 3 })
    render(<PolishPanel novelId={2} chapterId={4} writeback={d.result.current.writeback} />)
    fireEvent.click(screen.getByText('打开润色'))
    fireEvent.click(screen.getByText('预览润色 diff'))
    await screen.findByText(/应用润色（/)
    fireEvent.click(screen.getAllByRole('checkbox')[1])
    expect(screen.queryByText(/应用润色（/)).toBeNull()
    fireEvent.click(screen.getByText('预览润色 diff'))
    fireEvent.click(await screen.findByText(/应用润色（/))
    await screen.findByText(/已应用并写入正文/)
    expect(api.apply).toHaveBeenCalledWith(2, 4, { batches: ['expression', 'platform'], expectedContent: before, expectedAfter: after })
    expect(d.dispatch).toHaveBeenCalledOnce()
    expect(d.live()).toBe(after)
    expect(d.result.current.session.content).toBe(after)
    expect(d.savedContentRef.current).toBe(after)
    expect(d.result.current.session.hasPendingDraft()).toBe(false)
    await act(() => d.result.current.session.saveContent())
    expect(api.chapterPatch).not.toHaveBeenCalled()
    expect(d.invalidate).toHaveBeenCalledOnce()
  })

  it('去套话只启用唯一定位的本章原文，采纳后同步并清除旧提案', async () => {
    const d = setup()
    const ins = { chapterId: 4, evidence: '摘要', fix: '收紧', example: '范例', label: '套话' }
    const proposal = { id: 8, status: 'open', chapterId: 4, novelId: 2, quote: before, beforeText: before, afterText: after }
    api.consistencyDeslop.mockResolvedValue({
      instructions: [ins], protect: [], passes: [], level: { label: '中', maxDelete: 25 },
      currentInstructions: [ins, { ...ins, quote: '其他原文' }, { ...ins, chapterId: 3, quote: before }, { ...ins, quote: before }]
    })
    api.deslopProposal.mockResolvedValue({ proposal, diff })
    api.adopt.mockResolvedValue({ content: after, proposal: { ...proposal, status: 'adopted' } })
    render(<DeslopPanel novelId={2} chapterId={4} writeback={d.result.current.writeback} />)
    fireEvent.click(screen.getByText('扫描 AI 味'))
    fireEvent.click(await screen.findByText('生成修句提案（diff）'))
    expect(api.consistencyDeslop).toHaveBeenCalledWith(2, 'medium', 4)
    expect(api.deslopProposal).toHaveBeenCalledWith(2, 4, { quote: before, hint: '收紧', expectedContent: before })
    fireEvent.click(await screen.findByText('采纳提案'))
    await screen.findByText(/已采纳并写入正文/)
    expect(api.adopt).toHaveBeenCalledWith(2, 8, { chapterId: 4, expectedContent: before })
    expect(d.result.current.session.content).toBe(after)
    expect(d.savedContentRef.current).toBe(after)
    expect(d.live()).toBe(after)
    expect(screen.queryByText('采纳提案')).toBeNull()
    expect(screen.queryByText('生成修句提案（diff）')).toBeNull()
  })

  it('拒绝未加载、生成中、保存中、未保存的实时输入及过期底稿', async () => {
    const d = setup()
    const { write, readBase } = d.result.current.writeback
    const submit = vi.fn()
    d.loadedChapterRef.current = 3
    expect(readBase).toThrow(/加载/)
    d.loadedChapterRef.current = 4
    d.streamingRef.current = true
    expect(readBase).toThrow(/生成/)
    d.streamingRef.current = false
    await expect(write('过期内容', submit)).rejects.toThrow(/正文已变/)
    d.type('补写')
    await expect(write(before, submit)).rejects.toThrow(/请先保存/)
    const save = deferred<{ currentContent: string }>()
    api.chapterPatch.mockReturnValue(save.wait)
    await act(async () => {
      const saving = d.result.current.session.saveContent()
      d.type(before)
      await expect(write(before, submit)).rejects.toThrow(/请先保存/)
      save.resolve({ currentContent: '补写' })
      await saving
    })
    expect(submit).not.toHaveBeenCalled()
  })

  it('两个面板不能同时写入，等待期间作者补写则保留原基线与实时输入', async () => {
    const d = setup()
    const { write } = d.result.current.writeback
    const request = deferred<{ content: string }>()
    const second = vi.fn()
    await act(async () => {
      const writing = write(before, () => request.wait)
      await expect(write(before, second)).rejects.toThrow(/正在写入/)
      d.type('作者新稿')
      request.resolve({ content: after })
      expect((await writing).state).toBe('preserved')
    })
    expect(second).not.toHaveBeenCalled()
    expect(d.live()).toBe('作者新稿')
    expect(d.savedContentRef.current).toBe(before)
    expect(d.dirtyRef.current).toBe(true)
    expect(d.onActionError).toHaveBeenCalledWith(expect.stringContaining('保留本地正文'))
    expect(d.result.current.writeback.busy).toBe(false)
  })

  it('即使切章后又切回，旧请求也不能覆盖新会话', async () => {
    const d = setup()
    const request = deferred<{ content: string }>()
    const { write } = d.result.current.writeback
    let writing!: ReturnType<typeof write>
    act(() => { writing = write(before, () => request.wait) })
    d.rerender({ selectedChapter: 5 })
    d.rerender({ selectedChapter: 4 })
    await act(async () => {
      request.resolve({ content: after })
      expect((await writing).state).toBe('detached')
    })
    expect(d.live()).toBe(before)
    expect(d.dispatch).not.toHaveBeenCalled()
    expect(d.onActionError).not.toHaveBeenCalled()
  })

  it('刷新失败仅提示列表状态，不让作者重发已完成的写入', async () => {
    const d = setup()
    const submit = vi.fn().mockResolvedValue({ content: after })
    d.invalidate.mockRejectedValue(new Error('列表暂时不可用'))
    await act(async () => {
      const { state } = await d.result.current.writeback.write(before, submit)
      expect(state).toBe('synced')
    })
    await waitFor(() => expect(d.onActionError).toHaveBeenCalledWith(expect.stringContaining('列表刷新失败')))
    expect(submit).toHaveBeenCalledOnce()
    expect(d.live()).toBe(after)
    expect(d.savedContentRef.current).toBe(after)
  })
})
