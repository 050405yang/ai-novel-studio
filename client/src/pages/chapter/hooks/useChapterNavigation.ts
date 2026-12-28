import { useRef } from 'react'
import { useChapterIdentity } from './useChapterIdentity'

export type ChapterNavigationResult = 'selected' | 'streaming' | 'save-failed' | 'superseded' | 'unchanged'

export function useChapterNavigation(options: {
  novelId: number
  selectedChapter: number | null
  streamingRef: React.RefObject<boolean>
  saveContent: (opts?: { silent?: boolean; force?: boolean }) => Promise<void>
  onSelect: (chapterId: number) => void
  onError: (message: string) => void
  onStreaming: () => void
  canLeaveWithoutSave?: () => boolean
  onReload?: () => void
}) {
  const identity = useChapterIdentity(options.novelId, options.selectedChapter)
  const requestSeq = useRef(0)
  const selectChapter = async (chapterId: number): Promise<ChapterNavigationResult> => {
    const seq = ++requestSeq.current
    const origin = identity.capture()
    if (options.streamingRef.current) { options.onStreaming(); return 'streaming' }
    if (chapterId === options.selectedChapter) {
      if (options.canLeaveWithoutSave?.()) options.onReload?.()
      return 'unchanged'
    }
    try {
      if (!options.canLeaveWithoutSave?.()) await options.saveContent({ silent: true })
      if (seq !== requestSeq.current || !identity.isActive(origin)) return 'superseded'
      if (options.streamingRef.current) { options.onStreaming(); return 'streaming' }
      identity.invalidate()
      options.onSelect(chapterId)
      return 'selected'
    } catch {
      if (seq !== requestSeq.current || !identity.isActive(origin)) return 'superseded'
      options.onError('保存失败，已中断切换，请重试')
      return 'save-failed'
    }
  }
  return { selectChapter, navigationSeq: requestSeq }
}
