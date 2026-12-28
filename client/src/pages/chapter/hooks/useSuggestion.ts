import { useEffect, useRef, useState } from 'react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { novelApi } from '../../../api'

// 光标续写建议只接受当前章节、当前请求的返回值。
export interface SuggestionState {
  text: string
  pos: number
}

export function useSuggestion(options: {
  novelId: number
  editorRef: React.RefObject<ReactCodeMirrorRef | null>
  selectedChapterRef: React.RefObject<number | null>
  selectedChapter: number | null
  streaming: boolean
  canStart?: () => boolean
  insertAi: (text: string, pos: number) => void
  onActionError: (msg: string | null) => void
}): {
  suggestion: SuggestionState | null
  sugBusy: boolean
  isBusy: () => boolean
  suggestContinue: () => Promise<void>
  acceptSuggestion: () => void
  resetSuggestion: () => void
  hasSuggestion: () => boolean
} {
  const { novelId, editorRef, selectedChapterRef, selectedChapter, streaming, insertAi, onActionError } = options
  const [suggestion, setSuggestion] = useState<SuggestionState | null>(null)
  const [sugBusy, setSugBusy] = useState(false)
  const sugAbortRef = useRef<AbortController | null>(null)
  const latest = useRef(options)
  latest.current = options
  useEffect(() => () => {
    const active = sugAbortRef.current
    sugAbortRef.current = null
    active?.abort()
  }, [])

  const suggestContinue = async (): Promise<void> => {
    const view = editorRef.current?.view
    if (!view || !selectedChapter || selectedChapterRef.current !== selectedChapter || sugAbortRef.current ||
      streaming || latest.current.streaming || latest.current.canStart?.() === false) return
    const ctrl = new AbortController()
    sugAbortRef.current = ctrl
    const capturedChapter = selectedChapter
    const pos = view.state.selection.main.head
    setSuggestion(null)
    setSugBusy(true)
    onActionError(null)
    try {
      const r = await novelApi.aiAction(novelId, capturedChapter, { action: 'continue', cursorPosition: pos }, ctrl.signal)
      if (sugAbortRef.current !== ctrl || selectedChapterRef.current !== capturedChapter) return
      setSuggestion({ text: r.content, pos: r.appliedAt ?? pos })
    } catch (err) {
      if (sugAbortRef.current !== ctrl || selectedChapterRef.current !== capturedChapter) return
      onActionError(err instanceof Error ? err.message : String(err))
    } finally {
      if (sugAbortRef.current === ctrl) {
        sugAbortRef.current = null
        setSugBusy(false)
      }
    }
  }

  const acceptSuggestion = (): void => {
    if (!suggestion || sugAbortRef.current || selectedChapterRef.current !== selectedChapter ||
      latest.current.streaming || latest.current.canStart?.() === false) return
    insertAi(suggestion.text, suggestion.pos)
    setSuggestion(null)
  }

  // 先释放请求所有权，无需等待模型确实响应中止，也不让旧回调清除下一次请求。
  const resetSuggestion = (): void => {
    const active = sugAbortRef.current
    sugAbortRef.current = null
    active?.abort()
    setSugBusy(false)
    setSuggestion(null)
  }

  const hasSuggestion = (): boolean => suggestion !== null

  return { suggestion, sugBusy, isBusy: () => !!sugAbortRef.current, suggestContinue, acceptSuggestion, resetSuggestion, hasSuggestion }
}
