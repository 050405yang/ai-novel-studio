import { useCallback, useEffect, useRef, useState } from 'react'
import { novelApi } from '../../../api'
import { useChapterIdentity, type ChapterIdentity } from './useChapterIdentity'
import { restoreChapterText } from './chapterWriteback'
import type { CandidateDraft } from '../types'

interface CandidateBatch {
  token: ChapterIdentity
  original: string
  items: CandidateDraft[]
}

// v1.0 后续（A1 多候选分支生成）：候选生成与"选定为正文"的动作编排（AGENTS #38 先抽 hook）。
// 契约：`generate` 串行生成 N 份候选并打开对比面板；`adopt` 复用版本恢复流程把选定候选落为正文
// （restore 已处理"当前内容先存版本 + 覆盖计数"），其余候选留在版本历史。
export function useChapterCandidates(options: {
  novelId: number
  selectedChapter: number | null
  setContent: (v: string) => void
  savedContentRef: React.MutableRefObject<string>
  dirtyRef: React.MutableRefObject<boolean>
  invalidate: () => Promise<void>
  notify: (msg: string) => void
  onActionError: (msg: string | null) => void
  saveContent: () => Promise<void>
  markConflict: (message: string) => void
  readContent: () => string
  canStart?: () => boolean
}): {
  candidates: CandidateDraft[] | null
  candidatesBusy: boolean
  isBusy: () => boolean
  openCandidatesPanel: boolean
  generateCandidates: (count: number, include?: string[]) => Promise<void>
  adoptCandidate: (candidate: { versionId: number }) => Promise<void>
  closeCandidates: () => void
} {
  const { novelId, selectedChapter, notify, onActionError } = options
  const id = novelId
  const identity = useChapterIdentity(novelId, selectedChapter)
  const busy = useRef(false)
  const latest = useRef(options)
  latest.current = options

  const [batch, setBatch] = useState<CandidateBatch | null>(null)
  // 同步作废旧面板上的回调，即使作者刚切回同一章或下一批复用了编号。
  const activeBatch = useRef<CandidateBatch | null>(null)
  const [candidatesBusy, setCandidatesBusy] = useState(false)
  const clearBatch = useCallback((): void => {
    activeBatch.current = null
    setBatch(null)
  }, [])
  useEffect(clearBatch, [clearBatch, novelId, selectedChapter])

  const checkOriginal = (original: string, text: string): boolean => {
    if (text === original) return true
    clearBatch()
    onActionError('正文已修改，未采用旧候选。可在版本历史查看候选，或按新稿重新生成。')
    return false
  }

  const generateCandidates = async (count: number, include?: string[]): Promise<void> => {
    if (!selectedChapter) return
    if (busy.current || latest.current.canStart?.() === false) return
    const token = identity.capture()
    if (token.novelId !== novelId || token.chapterId !== selectedChapter) return
    const original = latest.current.readContent()
    clearBatch()
    busy.current = true
    setCandidatesBusy(true)
    onActionError(null)
    notify(`正在串行生成 ${count} 份候选（稍候）…`)
    try {
      const r = await novelApi.generateCandidates(id, selectedChapter, count, include)
      if (!identity.isActive(token) || !checkOriginal(original, latest.current.readContent())) return
      if (!r.candidates.length) {
        onActionError('这次没有生成候选，正文未变。')
        return
      }
      activeBatch.current = { token, original, items: r.candidates }
      setBatch(activeBatch.current)
      notify(`已生成 ${r.candidates.length} 份候选，可在面板对比选择`)
    } catch (err) {
      if (identity.isActive(token)) onActionError(err instanceof Error ? err.message : String(err))
    } finally {
      busy.current = false
      setCandidatesBusy(false)
    }
  }

  const adoptCandidate = async (candidate: { versionId: number }): Promise<void> => {
    if (!selectedChapter || busy.current || latest.current.canStart?.() === false) return
    if (!batch || activeBatch.current !== batch || !identity.isActive(batch.token)) return
    const item = batch.items.find(row => row.versionId === candidate.versionId)
    if (!item?.content?.trim() || !checkOriginal(batch.original, latest.current.readContent())) return
    busy.current = true
    setCandidatesBusy(true)
    try {
      await restoreChapterText(latest, () => identity.isActive(batch.token), id, selectedChapter, candidate.versionId, '采用', wordCount => {
        clearBatch()
        notify(`已采用候选 #${candidate.versionId}（${wordCount} 字），其余候选保留在版本历史`)
      }, text => activeBatch.current === batch && checkOriginal(batch.original, text))
    } finally {
      busy.current = false
      setCandidatesBusy(false)
    }
  }

  const closeCandidates = (): void => {
    if (batch && activeBatch.current === batch) clearBatch()
  }

  const candidates = batch && identity.isActive(batch.token) ? batch.items : null
  return { candidates, candidatesBusy, isBusy: () => busy.current, openCandidatesPanel: !!candidates, generateCandidates, adoptCandidate, closeCandidates }
}
