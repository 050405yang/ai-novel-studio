import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useBlocker } from 'react-router-dom'
import { registerChapterDraftCheck } from '../../../services/chapterDraftGuard'

interface DraftGuardOptions {
  novelId: number
  selectedChapter: number | null
  selectedChapterRef: React.RefObject<number | null>
  streamingRef: React.RefObject<boolean>
  ready: () => boolean
  emptyBook: boolean
  loadFailed: boolean
  saveContent: (opts: { silent: boolean }) => Promise<void>
  hasPendingDraft: () => boolean
  readContent: () => string
  onError: (message: string) => void
}

function ensureReady(d: DraftGuardOptions): void {
  if (d.streamingRef.current) throw Error('正在生成，请先停止生成或等它完成')
  if (d.loadFailed) throw Error('章节加载失败，请先重新加载')
  if (d.selectedChapterRef.current !== d.selectedChapter || (!d.ready() && !d.emptyBook)) {
    throw Error('章节加载中，请稍后再试')
  }
}

// 保存请求会等在途请求并追存等待期间的输入。只由最后一次导航决定去向。
export function useChapterDraftGuard(options: DraftGuardOptions) {
  const latest = useRef(options)
  useLayoutEffect(() => { latest.current = options })
  const hasDraft = useCallback(() => latest.current.hasPendingDraft(), [])
  useLayoutEffect(() => registerChapterDraftCheck(hasDraft), [hasDraft])
  const blocker = useBlocker(hasDraft)

  useEffect(() => {
    if (blocker.state !== 'blocked') return
    let cancelled = false
    const source = latest.current
    const current = () => !cancelled && latest.current.novelId === source.novelId &&
      latest.current.selectedChapterRef.current === source.selectedChapter
    const leave = async () => {
      try {
        if (source.streamingRef.current) throw Error('正在生成，请先停止生成或等它完成')
        if (!source.ready()) throw Error('正文尚未加载完成，草稿仍在当前页')
        await source.saveContent({ silent: true })
        if (cancelled) return
        if (!current()) { blocker.reset(); return }
        if (hasDraft()) throw Error('还有未保存的内容，请稍后重试')
        blocker.proceed()
      } catch (error) {
        if (cancelled) return
        blocker.reset()
        if (current()) source.onError('已留在当前页。' + (error instanceof Error ? error.message : String(error)))
      }
    }
    void leave()
    return () => { cancelled = true }
  }, [blocker, hasDraft])

  // 预览和下载分别检查。下载响应到达后也要验证等待期间正文没有再变。
  const prepareExport = async (): Promise<() => boolean> => {
    const source = latest.current
    ensureReady(source)
    if (source.selectedChapter !== null) await source.saveContent({ silent: true })
    const text = source.readContent()
    return () => {
      const d = latest.current
      return d.novelId === source.novelId && d.selectedChapter === source.selectedChapter &&
        d.selectedChapterRef.current === d.selectedChapter && !d.loadFailed && (d.ready() || d.emptyBook) &&
        !hasDraft() && d.readContent() === text
    }
  }
  // 跟随路由的最新目的地，取消、失败或连续点击其他入口时自动撤下提示。
  const openingStats = blocker.state === 'blocked' && /^\/novels\/\d+\/stats\/?$/.test(blocker.location.pathname)
  return { prepareExport, openingStats }
}
