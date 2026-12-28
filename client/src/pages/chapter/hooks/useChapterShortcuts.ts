import { useEffect } from 'react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { hasUnsavedChapterDraft } from '../../../services/chapterDraftGuard'
import { getStoredShortcuts, onShortcut } from '../../../utils/shortcuts'

// v0.26.0（批次 B）：章节页全局键盘/自动保存编排从页面拆出（AGENTS #38 先抽 hook）
// 覆盖：P27 快捷键（保存/生成/审核/回灌/专注模式）、v0.19.0 Cmd+J 续写 + Tab 接受、
// P9 C6 beforeunload 保护、P9 D16 Esc 关浮层、A2 失焦自动保存、P20 U3 30s 定时保存

/** 快捷键与自动保存依赖的动作集合（页面每渲染经 bindActions 注入最新闭包） */
export interface ChapterActionRef {
  notify?: (message: string) => void
  saveContent: (o?: { silent?: boolean }) => Promise<void>
  generate: () => Promise<void>
  runReview: () => void
  backfill: () => void
  suggestContinue: () => Promise<void>
  acceptSuggestion: () => void
  hasSuggestion: () => boolean
}

export function useChapterShortcuts(deps: {
  /** v0.17.0（审查 A5）：快捷键闭包缓存——effect 固定注册，回调经此恒取最新版函数 */
  latestActionsRef: React.RefObject<ChapterActionRef | null>
  editorRef: React.RefObject<ReactCodeMirrorRef | null>
  /** 每渲染调用，返回最新动作集合（由页面组装 hooks 返回值） */
  bindActions: () => ChapterActionRef
  setFocusMode: React.Dispatch<React.SetStateAction<boolean>>
  closeAllPanels: () => void
  resetSuggestion: () => void
  selectedChapter: number | null
  dirtyRef: React.RefObject<boolean>
  streamingRef: React.RefObject<boolean>
  contentLoadingRef: React.RefObject<boolean>
}): void {
  const { latestActionsRef, editorRef, bindActions, setFocusMode, closeAllPanels, resetSuggestion, selectedChapter, dirtyRef, streamingRef, contentLoadingRef } = deps
  const saveContent = (o?: { silent?: boolean }): Promise<void> => latestActionsRef.current?.saveContent(o) ?? Promise.resolve()

  // v0.17.0（审查 A5）：每渲染刷新快捷键闭包缓存（effect 固定注册仍取最新实现）
  useEffect(() => {
    latestActionsRef.current = bindActions()
  })

  // P9 C6：关闭/刷新前若有未保存内容则提示
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent): void => {
      if (hasUnsavedChapterDraft()) {
        e.preventDefault()
        e.returnValue = '正文尚未保存'
        if (e.isTrusted) latestActionsRef.current?.notify?.('正文尚未保存，已留在当前页。请先保存再离开。')
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [latestActionsRef])

  // P9 D16：Esc 关闭浮动面板（版本历史/待确认/上下文/资源详情）+ 专注模式 + 续写建议
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      closeAllPanels()
      // v0.17.0（审查 A3）：提示文案写了「Esc 退出」，此前 Esc 并不退出专注模式
      setFocusMode(false)
      // v0.19.0：Esc 关闭续写建议
      resetSuggestion()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 续写会发送正文，Tab 会插入建议。两者都只响应当前章节可编辑的正文，搜索框和对话框保留原按键。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.repeat || e.altKey || e.shiftKey) return
      const suggest = e.ctrlKey !== e.metaKey && e.key.toLowerCase() === 'j'
      const accept = e.key === 'Tab' && !e.ctrlKey && !e.metaKey
      if (!suggest && !accept) return
      const view = editorRef.current?.view
      if (!view || e.target !== view.contentDOM || document.activeElement !== view.contentDOM) return
      if (streamingRef.current || contentLoadingRef.current || view.state.readOnly || view.contentDOM.getAttribute('contenteditable') === 'false') return
      const dialogs = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')
      if (Array.from(dialogs).some(dialog => !dialog.closest('[hidden], [aria-hidden="true"]'))) return
      if (suggest) {
        // 设置中的自定义快捷键优先，避免一个组合键同时启动两个动作。
        if (Object.values(getStoredShortcuts()).includes('ctrl+j')) return
        e.preventDefault()
        void latestActionsRef.current?.suggestContinue()
      } else if (latestActionsRef.current?.hasSuggestion()) {
        e.preventDefault()
        latestActionsRef.current.acceptSuggestion()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [contentLoadingRef, editorRef, latestActionsRef, streamingRef])

  // A2：Ctrl+S 保存（CodeMirror keymap）+ P22-C4 快捷键（生成/审核/回灌）
  useEffect(() => {
    const l = latestActionsRef
    const unsubs = [
      onShortcut('save', () => void l.current?.saveContent().catch(() => undefined)),
      onShortcut('generate', () => void l.current?.generate()),
      onShortcut('review', () => l.current?.runReview()),
      onShortcut('backfill', () => l.current?.backfill()),
      onShortcut('focus-mode', () => setFocusMode((v) => !v))
    ]
    return () => unsubs.forEach((u) => u())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A2：失焦自动保存（P9 A6：生成/正文加载中挂起，避免与流式竞态）
  useEffect(() => {
    // CodeMirror 真正聚焦的是内部可编辑元素。异步加载后才挂载，需从文档捕获离开事件。
    const onBlur = (event: FocusEvent): void => {
      const editor = editorRef.current?.editor ?? editorRef.current?.view?.dom
      if (!editor || !(event.target instanceof Node) || !editor.contains(event.target)) return
      if (event.relatedTarget instanceof Node && editor.contains(event.relatedTarget)) return
      if (streamingRef.current || contentLoadingRef.current || !hasUnsavedChapterDraft()) return
      void saveContent({ silent: true }).catch(() => undefined)
    }
    document.addEventListener('focusout', onBlur, true)
    return () => document.removeEventListener('focusout', onBlur, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorRef])

  // P20（U3）：定时自动保存（30s 防抖；生成/加载中挂起；cleanup 时清定时器）
  useEffect(() => {
    const timer = setInterval(() => {
      if (dirtyRef.current && !streamingRef.current && !contentLoadingRef.current) {
        void saveContent({ silent: true }).catch(() => undefined)
      }
    }, 30_000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChapter])
}
