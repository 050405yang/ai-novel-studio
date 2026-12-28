import { useRef, useState } from 'react'
import type { EditorSessionDeps, useEditorSession } from './useEditorSession'
import { useChapterIdentity } from './useChapterIdentity'
import { isChapterConflict } from './chapterWriteback'

type Deps = Pick<EditorSessionDeps, 'novelId' | 'selectedChapter' | 'editorRef' | 'streamingRef' |
  'contentLoadingRef' | 'loadedChapterRef' | 'savedContentRef' | 'dirtyRef' | 'invalidate' | 'onActionError'> & {
  session: Pick<ReturnType<typeof useEditorSession>, 'readContent' | 'hasPendingDraft' | 'replaceFromServer' | 'markConflict'>
}

export type ReviewWriteback = ReturnType<typeof useReviewWriteback>

// 两个面板共用一把写锁。请求提交后，作者的实时输入始终优先于服务器回执。
export function useReviewWriteback(deps: Deps) {
  const current = useRef(deps)
  current.current = deps
  const identity = useChapterIdentity(deps.novelId, deps.selectedChapter)
  const owner = identity.capture()
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)

  function readBase(): string {
    const d = current.current
    if (!identity.isActive(owner) || !owner.chapterId || d.contentLoadingRef.current ||
        d.loadedChapterRef.current !== owner.chapterId) throw Error('请先等本章正文加载完成')
    if (locked.current) throw Error('正在写入正文，请稍候')
    if (d.streamingRef.current) throw Error('正文生成中，请完成后重试')
    const text = d.session.readContent()
    if (d.session.hasPendingDraft() || text !== d.savedContentRef.current) {
      throw Error('请先保存本章正文并解决保存冲突，再重新预览')
    }
    if (!text.trim()) throw Error('本章还没有正文')
    return text
  }

  async function write<T extends { content: string }>(before: string, request: () => Promise<T>) {
    if (readBase() !== before) throw Error('正文已变，请重新预览')
    locked.current = true
    setBusy(true)
    const invalidate = current.current.invalidate
    try {
      let result: T
      try {
        result = await request()
      } catch (err) {
        if (identity.isActive(owner) && isChapterConflict(err)) {
          current.current.session.markConflict('服务器正文已变化。请保存草稿副本并载入最新正文，再重新预览。')
        }
        throw err
      }
      // 刷新失败不应诱导作者再次提交已落盘的改动。
      void Promise.resolve().then(invalidate).catch(() => {
        if (identity.isActive(owner)) current.current.onActionError('正文已写入，章节列表刷新失败，请稍后刷新')
      })
      const d = current.current
      if (!identity.isActive(owner) || d.contentLoadingRef.current || d.loadedChapterRef.current !== owner.chapterId) {
        return { result, state: 'detached' as const }
      }
      if (result.content === before) return { result, state: 'unchanged' as const }
      const preserve = () => {
        d.session.markConflict('服务器已写入修订，编辑器已保留本地正文。请保存草稿副本并载入最新正文。')
        return { result, state: 'preserved' as const }
      }
      if (d.streamingRef.current || d.session.hasPendingDraft() || d.session.readContent() !== before ||
          d.savedContentRef.current !== before || !result.content?.trim()) return preserve()
      try { d.session.replaceFromServer(result.content) } catch { return preserve() }
      d.savedContentRef.current = result.content
      d.dirtyRef.current = false
      return { result, state: 'synced' as const }
    } finally {
      locked.current = false
      setBusy(false)
    }
  }
  return { readBase, write, busy }
}
