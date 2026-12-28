// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { useAiDrafts } from '../client/src/pages/chapter/hooks/useAiDrafts'
import { useEditorSession } from '../client/src/pages/chapter/hooks/useEditorSession'

const api = vi.hoisted(() => ({ aiAction: vi.fn(), chapterPatch: vi.fn(), createVersion: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: api }))
const before = '夜色里，灯火\n将熄。'
const liveViews: EditorView[] = []
afterEach(() => {
  cleanup()
  for (const view of liveViews.splice(0)) view.destroy()
  vi.resetAllMocks()
})

function editor(replacement: string, anchor = 4, head = 9) {
  api.aiAction.mockResolvedValue({ content: replacement })
  api.createVersion.mockResolvedValue({ versionId: 7 })
  const opts = {
    novelId: 2, selectedChapter: 4, editorRef: { current: {} as ReactCodeMirrorRef },
    savedContentRef: { current: before }, dirtyRef: { current: false },
    streamingRef: { current: false }, contentLoadingRef: { current: false }, loadedChapterRef: { current: 4 },
    onActionError: vi.fn(), onError: vi.fn(), invalidate: vi.fn().mockResolvedValue(undefined), notify: vi.fn(), toast: vi.fn()
  }
  const { result } = renderHook(() => {
    const session = useEditorSession(opts)
    const drafts = useAiDrafts({ ...opts, saveContent: session.saveContent, applySelection: session.applySelection, insertAt: session.insertAt })
    return { session, drafts }
  })
  const view = new EditorView({
    doc: before,
    extensions: [EditorView.updateListener.of(update => {
      const { session } = result.current
      if (update.docChanged) {
        opts.dirtyRef.current = true
        session.setContent(update.state.doc.toString())
      }
      session.updateSelectionInfo()
      session.trackHumanWords({ docChanged: update.docChanged, transactions: [...update.transactions], changes: update.changes })
    })]
  })
  liveViews.push(view)
  opts.editorRef.current.view = view
  act(() => view.dispatch({ selection: { anchor, head } }))
  const untouched = () => {
    expect(view.state.doc.toString()).toBe(before)
    expect(view.state.selection.main).toMatchObject({ anchor, head })
    expect(opts.dirtyRef.current).toBe(false)
    expect(result.current.session.wordStats).toEqual({ ai: 0, human: 0 })
    expect(api.chapterPatch).not.toHaveBeenCalled()
  }
  return { result, opts, view, untouched }
}

it.each(['', '　\t\n ', '\u200b\u2060', '灯火\n将熄', '灯火\r\n将熄'])('过滤空白或同文 %j，不写版本、不改字数', async text => {
  const { result, opts, untouched } = editor(text)
  await act(() => result.current.drafts.request('polish'))
  expect(result.current.drafts.drafts).toHaveLength(0)
  expect(api.createVersion).not.toHaveBeenCalled()
  expect(opts.onError).toHaveBeenLastCalledWith(expect.stringMatching(/空白|相同/))
  untouched()
})

it('采纳时也拒绝空白或同文的旧草稿，不移动当前选区', async () => {
  const { result, untouched } = editor('雨停')
  await act(() => result.current.drafts.request('polish'))
  const draft = result.current.drafts.drafts[0]
  for (const text of ['  ', '灯火\n将熄']) {
    const invalid = { ...draft, text }
    expect(result.current.drafts.canAdopt(invalid)).toBe(false)
    await act(() => result.current.drafts.adopt(invalid))
    untouched()
  }
})

it('没有可改写的选区时，拒绝润色，仍可续写', async () => {
  const { result, untouched } = editor('雨停', 4, 4)
  await act(() => result.current.drafts.request('polish'))
  expect(api.aiAction).not.toHaveBeenCalled()
  untouched()
  await act(() => result.current.drafts.request('continue'))
  expect(result.current.drafts.drafts).toHaveLength(1)
})

it.each(['continue', 'dialogue', 'description', 'hook'])('光标处仍可通过 %s 插入非空文本', async action => {
  const { result, view } = editor('雨停', 4, 4)
  await act(() => result.current.drafts.request(action))
  expect(api.aiAction).toHaveBeenCalledWith(2, 4, { action, cursorPosition: 4 })
  await act(() => result.current.drafts.adopt(result.current.drafts.drafts[0]))
  expect(view.state.doc.toString()).toBe('夜色里，雨停灯火\n将熄。')
  expect(api.chapterPatch.mock.calls[0][2]).toMatchObject({ aiWordsDelta: 2, expectedContent: before })
})

it('正常改写保留段首缩进，版本与编辑器使用相同换行，字数只记一次', async () => {
  const { result, view, untouched } = editor('　雨\r\n停了')
  await act(() => result.current.drafts.request('polish'))
  const expected = '夜色里，　雨\n停了。'
  expect(api.createVersion).toHaveBeenCalledWith(2, 4, expect.any(String), expected)
  untouched()
  await act(() => result.current.drafts.adopt(result.current.drafts.drafts[0]))
  expect(view.state.doc.toString()).toBe(expected)
  expect(view.state.selection.main.head).toBe(expected.length - 1)
  expect(api.chapterPatch).toHaveBeenCalledOnce()
  expect(api.chapterPatch.mock.calls[0][2]).toMatchObject({ content: expected, aiWordsDelta: 3, expectedContent: before })
})
