import { useEffect, useRef } from 'react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'

export const QUOTE_LOOKUP_HINT = '原句已变化或出现多次，请在正文中按 Ctrl+F 查找并手动选中。'
export const EDITOR_PENDING_HINT = '编辑器尚未就绪，请稍后重试。'

/** 证据可能已被截短或重复，只选中能在当前编辑器中唯一定位的原文。 */
export function findUniqueQuote(content: string, quote: string): { anchor: number; head: number } | null {
  if (!quote.trim()) return null
  const start = content.indexOf(quote)
  if (start === -1 || start !== content.lastIndexOf(quote)) return null
  return { anchor: start, head: start + quote.length }
}

export function useIssueEditor(options: {
  chapterId: number | null
  editorRef: React.RefObject<ReactCodeMirrorRef | null>
  openEditor: () => void
  notify: (message: string) => void
}): (quote?: string) => void {
  const { chapterId, editorRef, openEditor, notify } = options
  const frame = useRef<number | null>(null)
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current)
  }, [chapterId])
  return quote => {
    openEditor()
    if (frame.current !== null) cancelAnimationFrame(frame.current)
    // 窄屏切换到正文时编辑器可能稍后挂载。只保留最后一次请求，避免持续抢焦点。
    let remaining = 24
    const locate = (): void => {
      frame.current = null
      const view = editorRef.current?.view
      if (!view) {
        if (--remaining > 0) frame.current = requestAnimationFrame(locate)
        else notify(EDITOR_PENDING_HINT)
        return
      }
      view.focus()
      if (!quote) return
      const selection = findUniqueQuote(view.state.doc.toString(), quote)
      if (selection) view.dispatch({ selection, scrollIntoView: true })
      else notify(QUOTE_LOOKUP_HINT)
    }
    frame.current = requestAnimationFrame(locate)
  }
}
