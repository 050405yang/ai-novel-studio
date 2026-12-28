// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../client/src/components/ConfirmDialog'
import { useChapterShortcuts, type ChapterActionRef } from '../client/src/pages/chapter/hooks/useChapterShortcuts'
import { initShortcuts, resetShortcuts, saveShortcut } from '../client/src/utils/shortcuts'

const dispose: Array<() => void> = []
afterEach(() => {
  cleanup()
  for (const release of dispose.splice(0)) release()
  document.body.replaceChildren()
  resetShortcuts()
})

function mount({ readOnly = false, hasSuggestion = true } = {}) {
  const view = new EditorView({ parent: document.body, doc: '她叩响了门。', extensions: [EditorState.readOnly.of(readOnly)] })
  dispose.push(() => view.destroy())
  const actions = {
    suggestContinue: vi.fn(async () => {}), acceptSuggestion: vi.fn(), hasSuggestion: () => hasSuggestion,
    saveContent: vi.fn(async () => {}), generate: vi.fn(async () => {}), runReview: vi.fn(), backfill: vi.fn()
  }
  const resetSuggestion = vi.fn()
  const latestActionsRef: { current: ChapterActionRef | null } = { current: null }
  const editorRef = { current: { view } }
  const loading = { current: false }
  const streaming = { current: false }
  renderHook(() => useChapterShortcuts({
    latestActionsRef, editorRef, bindActions: () => actions,
    selectedChapter: 4, dirtyRef: { current: false }, contentLoadingRef: loading, streamingRef: streaming,
    setFocusMode: vi.fn(), closeAllPanels: vi.fn(), resetSuggestion
  }))
  view.focus()
  return { ...actions, view, text: view.contentDOM, loading, streaming, resetSuggestion }
}

function suggest(target: Element, extra: KeyboardEventInit = {}): boolean {
  return fireEvent.keyDown(target, { key: 'j', ctrlKey: true, ...extra })
}

describe('光标续写只归当前正文编辑区', () => {
  it.each(['input', 'textarea', 'select', 'button', 'chat', 'search', 'other-editor'])('%s 不发送正文，也不抢按键', name => {
    const app = mount()
    const node = document.createElement(name === 'chat' ? 'textarea' : name === 'other-editor' ? 'div' : name === 'search' ? 'input' : name)
    if (name === 'chat') node.className = 'workspace-chat-body'
    if (name === 'other-editor') {
      node.className = 'cm-content'
      node.setAttribute('contenteditable', 'true')
    }
    const parent = name === 'search' ? app.view.dom : document.body
    parent.append(node)
    node.focus()
    expect(document.activeElement).toBe(node)
    const sent = suggest(node)
    const tab = fireEvent.keyDown(node, { key: 'Tab' })
    expect(app.suggestContinue).not.toHaveBeenCalled()
    expect(app.acceptSuggestion).not.toHaveBeenCalled()
    expect([sent, tab]).toEqual([true, true])
  })

  it('确认弹窗获得焦点不触发续写，恢复到正文后按键可用', () => {
    const app = mount()
    const dialog = render(<ConfirmDialog options={{ title: '请核对', message: '提交吗？' }} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(document.activeElement?.tagName).toBe('BUTTON')
    expect(suggest(document.activeElement!)).toBe(true)
    expect(app.suggestContinue).not.toHaveBeenCalled()
    dialog.unmount()
    app.view.focus()
    expect(suggest(app.text)).toBe(false)
    expect(app.suggestContinue).toHaveBeenCalledOnce()
  })

  it('弹窗未关闭时即使焦点回到正文也不续写、不插入，关闭后恢复', () => {
    const app = mount()
    const dialog = render(<ConfirmDialog options={{ title: '请核对', message: '提交吗？' }} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    app.view.focus()
    expect(document.activeElement).toBe(app.text)
    expect(suggest(app.text)).toBe(true)
    expect(fireEvent.keyDown(app.text, { key: 'Tab' })).toBe(true)
    expect(app.suggestContinue).not.toHaveBeenCalled()
    expect(app.acceptSuggestion).not.toHaveBeenCalled()
    dialog.unmount()
    expect(suggest(app.text)).toBe(false)
    expect(app.suggestContinue).toHaveBeenCalledOnce()
  })

  it('真正的 CodeMirror 正文支持 Ctrl / Cmd + J、Tab 接受、Esc 关闭', () => {
    const app = mount()
    expect(suggest(app.text)).toBe(false)
    expect(suggest(app.text, { ctrlKey: false, metaKey: true, key: 'J' })).toBe(false)
    expect(app.suggestContinue).toHaveBeenCalledTimes(2)
    expect(fireEvent.keyDown(app.text, { key: 'Tab' })).toBe(false)
    expect(app.acceptSuggestion).toHaveBeenCalledOnce()
    fireEvent.keyDown(app.text, { key: 'Escape' })
    expect(app.resetSuggestion).toHaveBeenCalledOnce()
  })

  it('长按、输入法组字、其他组合键、已处理按键和加载或生成中的正文均不触发', () => {
    const app = mount()
    for (const extra of [{ repeat: true }, { isComposing: true }, { altKey: true }, { shiftKey: true }, { metaKey: true }]) {
      suggest(app.text, extra)
    }
    app.text.addEventListener('keydown', event => event.preventDefault(), { once: true })
    suggest(app.text)
    fireEvent.keyDown(app.text, { key: 'Tab', shiftKey: true })
    app.loading.current = true
    suggest(app.text)
    app.loading.current = false
    app.streaming.current = true
    suggest(app.text)
    expect(app.suggestContinue).not.toHaveBeenCalled()
    expect(app.acceptSuggestion).not.toHaveBeenCalled()
  })

  it('只读正文不请求续写，也不插入建议', () => {
    const app = mount({ readOnly: true })
    expect(document.activeElement).toBe(app.text)
    expect(suggest(app.text)).toBe(true)
    expect(fireEvent.keyDown(app.text, { key: 'Tab' })).toBe(true)
    expect(app.suggestContinue).not.toHaveBeenCalled()
    expect(app.acceptSuggestion).not.toHaveBeenCalled()
  })

  it('未显示的弹窗不拦续写，暂无建议时保留 Tab 原有行为', () => {
    const app = mount({ hasSuggestion: false })
    const hidden = document.createElement('div')
    hidden.hidden = true
    hidden.setAttribute('role', 'dialog')
    document.body.append(hidden)
    expect(suggest(app.text)).toBe(false)
    expect(app.suggestContinue).toHaveBeenCalledOnce()
    expect(fireEvent.keyDown(app.text, { key: 'Tab' })).toBe(true)
    expect(app.acceptSuggestion).not.toHaveBeenCalled()
  })

  it('快捷键设置优先，保存、生成、审核和回灌事件仍各触发一次', () => {
    const app = mount()
    dispose.push(initShortcuts({}))
    saveShortcut('save', 'ctrl+j')
    suggest(app.text)
    fireEvent.keyDown(app.text, { key: 'Enter', ctrlKey: true })
    fireEvent.keyDown(app.text, { key: 'r', ctrlKey: true, shiftKey: true })
    fireEvent.keyDown(app.text, { key: 'b', ctrlKey: true, shiftKey: true })
    expect(app.suggestContinue).not.toHaveBeenCalled()
    for (const action of [app.saveContent, app.generate, app.runReview, app.backfill]) expect(action).toHaveBeenCalledOnce()
  })
})
