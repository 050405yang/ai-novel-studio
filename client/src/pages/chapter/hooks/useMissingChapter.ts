import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { ChapterSummary } from '../../../types'

interface Options {
  selectedChapter: number | null
  selectedChapterRef: React.RefObject<number | null>
  missingRef: React.RefObject<boolean>
  chapterMissing: boolean
  list: ChapterSummary[]
  blocked: boolean
  hasPendingDraft: () => boolean
  readContent: () => string
  resetSuggestion: () => void
  onSelect: (id: number | null) => void
  notify: (message: string) => void
}

function fallback(d: Options) {
  return (d.list.find(chapter => chapter.status === 'planned') ?? d.list[0])?.id ?? null
}

// 只在原章确实缺失且本地没有工作需要保护时自动转到另一章。
// 留在原处的草稿由作者自行核对副本，再明确离开。列表恢复会使旧确认失效。
export function useMissingChapter(options: Options) {
  const revision = useMemo(() => ({ missing: options.chapterMissing, chapter: options.selectedChapter }),
    [options.chapterMissing, options.selectedChapter])
  const latest = useRef({ options, revision })
  useLayoutEffect(() => {
    latest.current = { options, revision }
    if (options.missingRef.current === options.chapterMissing) return
    options.missingRef.current = options.chapterMissing
    if (options.chapterMissing) options.resetSuggestion()
  })

  useEffect(() => {
    const d = options
    if (!d.chapterMissing || d.blocked || d.selectedChapter !== d.selectedChapterRef.current || d.hasPendingDraft()) return
    const next = fallback(d)
    d.onSelect(next)
    d.notify(next === null ? '原章节已不在列表中，当前书还没有其他章节' : '原章节已不在列表中，已为你切换到其他章节')
  }, [options])

  const closeCopiedDraft = (text: string) => {
    const d = latest.current.options
    if (revision !== latest.current.revision || !d.chapterMissing || d.blocked ||
      d.selectedChapterRef.current !== d.selectedChapter || d.readContent() !== text) {
      d.notify('章节或草稿已变化，请重新核对副本')
      return
    }
    d.onSelect(fallback(d))
  }
  return closeCopiedDraft
}
