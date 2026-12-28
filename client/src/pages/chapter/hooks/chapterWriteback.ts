import { novelApi } from '../../../api'

export function isChapterConflict(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error &&
    (error.code === 'CHAPTER_CONTENT_CONFLICT' || error.code === 'OPERATION_ID_REUSED')
}

interface RestoreTarget {
  saveContent: () => Promise<void>
  readContent: () => string
  setContent: (text: string) => void
  savedContentRef: React.RefObject<string>
  dirtyRef: React.RefObject<boolean>
  markConflict: (message: string) => void
  invalidate: () => Promise<void>
  onActionError: (message: string | null) => void
}

// 版本恢复与候选采用共享同一写回契约。回执重放只说明旧请求成功过，
// 返回值可能已是别人的后续修订，不能据此声称当前版本已恢复。
export async function restoreChapterText(
  latest: React.RefObject<RestoreTarget>, active: () => boolean,
  novelId: number, chapterId: number, versionId: number, action: '恢复' | '采用',
  synced: (wordCount: number) => void,
  canWrite?: (savedText: string) => boolean
) {
  const invalidate = latest.current.invalidate
  const preserve = (reason: string) => latest.current.markConflict(
    reason + '已保留当前输入，请保存草稿副本并载入最新正文。'
  )
  try {
    await latest.current.saveContent()
    if (!active()) return
    const original = latest.current.readContent()
    if (canWrite && !canWrite(original)) return
    if (latest.current.dirtyRef.current || latest.current.savedContentRef.current !== original) {
      throw Error('正文仍有未保存修改，请保存后再' + action)
    }
    const r = await novelApi.chapterVersionRestore(novelId, chapterId, versionId, {
      expectedContent: original, operationId: crypto.randomUUID()
    })
    if (active()) {
      const d = latest.current
      const text = r.currentContent ?? r.content
      if (r.replayed || text !== r.content || d.readContent() !== original ||
          d.savedContentRef.current !== original || d.dirtyRef.current) {
        preserve(r.replayed ? '这次操作已处理过，正文可能有后续修订。' : action + '期间正文有变动。')
      } else {
        try {
          d.setContent(text)
          if (d.readContent() !== text) throw Error('编辑器未载入正文')
          d.savedContentRef.current = text
          d.dirtyRef.current = false
          synced(r.wordCount)
        } catch {
          preserve('服务器已更新，编辑器未能同步。')
        }
      }
    }
    try { await invalidate() } catch {
      if (active()) latest.current.onActionError('正文已更新，章节列表刷新失败，请稍后刷新')
    }
  } catch (err) {
    if (!active()) return
    if (isChapterConflict(err)) preserve('服务器正文或保存请求已变化。')
    else latest.current.onActionError(err instanceof Error ? err.message : String(err))
  }
}
