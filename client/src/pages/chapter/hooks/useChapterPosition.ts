import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { ChapterSummary } from '../../../types'

interface PositionOptions {
  novelId: number
  list: ChapterSummary[]
  settled: boolean
  selectedChapter: number | null
  selectedChapterRef: React.RefObject<number | null>
  onSelect: (id: number) => void
  onFollowLink: (id: number) => void
  canRemember: () => boolean
}

function lastOpened(key: string): string | null {
  try { return localStorage.getItem(key) } catch { return null }
}

export function useChapterPosition(options: PositionOptions): void {
  const { novelId, list, settled, selectedChapter, selectedChapterRef, onSelect, onFollowLink, canRemember } = options
  const location = useLocation()
  const navigate = useNavigate()
  const handledLink = useRef<string | null>(null)
  const remembered = useRef<number | null>(null)

  useEffect(() => {
    // 首次刷新可能补回缓存中没有的深链目标，失败时也不能用旧缓存决定去向。
    if (!settled || !list.length || selectedChapterRef.current !== selectedChapter) return
    if (!Number.isSafeInteger(novelId) || novelId <= 0) return
    const key = 'ans-last-chapter:' + novelId
    const params = new URLSearchParams(location.search)
    const requested = params.get('chapter')
    const byId = (value: string | null) => list.find(c => String(c.id) === value)
    const target = byId(requested)
    if (selectedChapter === null) {
      handledLink.current = requested
      const first = target ?? byId(lastOpened(key)) ?? list.find(c => c.status === 'planned') ?? list[0]
      onSelect(first.id)
      return
    }
    // 同页收到另一条明确深链时，也走正常切章的保存保护。
    if (handledLink.current !== requested) {
      handledLink.current = requested
      if (target && target.id !== selectedChapter) {
        onFollowLink(target.id)
        return
      }
    }
    if (!Number.isSafeInteger(selectedChapter) || selectedChapter <= 0 ||
      !list.some(c => c.id === selectedChapter) || !canRemember()) return

    // 仅在正文成功打开后按书存数字编号。禁用本地存储时继续正常编辑。
    const value = String(selectedChapter)
    if (remembered.current !== selectedChapter) {
      remembered.current = selectedChapter
      try { localStorage.setItem(key, value) } catch { /* 偏好不可写时跳过 */ }
    }
    if (requested !== null && requested !== value) {
      params.set('chapter', value)
      handledLink.current = value
      void navigate({ search: params.toString(), hash: location.hash }, { replace: true, state: location.state })
    }
  }, [novelId, list, settled, selectedChapter, selectedChapterRef, onSelect, onFollowLink, canRemember, location, navigate])
}
