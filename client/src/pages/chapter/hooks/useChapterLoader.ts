// 章节正文加载 hook（重构计划 R7 / spec：按需详情加载 + 竞态序号丢弃过期响应）。
// 契约（P9 A1 + R7）：
// - 正文仅经独立详情端点按需加载（列表不带 content）
// - 快速切章：序号（detailSeqRef）丢弃过期响应，只有最新一次落定
// - 切章重置：内容/已存快照/脏标记/会话字数/续写建议/版本 diff
import { useEffect, useRef, useState } from 'react'
import { novelApi } from '../../../api'

export interface ChapterLoaderDeps {
  novelId: number
  selectedChapter: number | null
  reloadKey?: number
  setContent: React.Dispatch<React.SetStateAction<string>>
  savedContentRef: React.MutableRefObject<string>
  dirtyRef: React.MutableRefObject<boolean>
  loadedChapterRef: React.MutableRefObject<number | null>
  // 协调管道：session.saveContent 读取；生成期间挂起
  contentLoadingRef: React.MutableRefObject<boolean>
  // 切章时的会话侧重置（字数统计/续写建议/版本 diff——归属各自的 hook/页面）
  resetSessionBits: () => void
  onSwitchError: (msg: string) => void
}

export function useChapterLoader(deps: ChapterLoaderDeps): {
  contentLoading: boolean
  contentError: string | null
  contentLoadingRef: React.MutableRefObject<boolean>
} {
  const {
    novelId,
    selectedChapter,
    reloadKey,
    setContent,
    savedContentRef,
    dirtyRef,
    loadedChapterRef,
    contentLoadingRef,
    resetSessionBits,
    onSwitchError
  } = deps
  const key = [novelId, selectedChapter, reloadKey].join('/')
  const [result, setResult] = useState<{ key: string; error: string | null } | null>(null)
  const detailSeqRef = useRef(0)

  // P9 A1：选中章节变化 → 按需加载正文（竞态序号丢弃过期响应）
  useEffect(() => {
    const seq = ++detailSeqRef.current
    let cancelled = false
    if (!selectedChapter) {
      if (loadedChapterRef.current !== null) {
        setContent('')
        savedContentRef.current = ''
        dirtyRef.current = false
        resetSessionBits()
      }
      loadedChapterRef.current = null
      contentLoadingRef.current = false
      setResult(null)
      return
    }
    contentLoadingRef.current = true
    setResult(null)
    setContent('')
    loadedChapterRef.current = null
    savedContentRef.current = ''
    dirtyRef.current = false
    resetSessionBits()
    void novelApi
      .chapterDetail(novelId, selectedChapter)
      .then((d) => {
        if (cancelled || seq !== detailSeqRef.current) return
        if (d?.chapter?.id !== selectedChapter || typeof d.chapter.content !== 'string') {
          throw Error('章节编号或正文不完整，请重新加载')
        }
        setContent(d.chapter.content)
        savedContentRef.current = d.chapter.content
        loadedChapterRef.current = selectedChapter
        // React 可能在 .finally 前完成渲染，详情就绪与保存许可必须一同生效。
        contentLoadingRef.current = false
        setResult({ key, error: null })
      })
      .catch((err) => {
        if (cancelled || seq !== detailSeqRef.current) return
        const error = err instanceof Error ? err.message : String(err)
        contentLoadingRef.current = false
        setResult({ key, error })
        onSwitchError('正文加载失败：' + error)
      })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novelId, selectedChapter, reloadKey])

  return { contentLoading: selectedChapter !== null && result?.key !== key,
    contentError: result?.key === key ? result.error : null, contentLoadingRef }
}
