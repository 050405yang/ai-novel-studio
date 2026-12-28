import { useEffect, useRef } from 'react'
import { assetsApi } from '../../../api'
import { useChapterIdentity, type ChapterIdentity } from './useChapterIdentity'
import type { ChapterNavigationResult } from './useChapterNavigation'
import type { ActionFeedback } from './useActionFeedback'

interface CreateChapterOptions {
  novelId: number
  selectedChapter: number | null
  chapterCount: number
  blocked: boolean
  askChapterTitle: (options: { title: string; defaultValue: string }) => Promise<string | null>
  feedback: ActionFeedback
  saveContent: (options: { silent: boolean }) => Promise<void>
  selectChapter: (chapterId: number) => Promise<ChapterNavigationResult>
  navigationSeq: React.RefObject<number>
  refreshChapters: (chapterId: number) => Promise<boolean>
  openState: 'loading' | 'failed' | 'ready'
}

interface CreateIntent {
  origin: ChapterIdentity
  title: string
  operationId: string
  chapterId?: number
}

function rejected(error: unknown): boolean {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : null
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408
}

/** 只在当前书、原章的同一次操作内重试。切章后仍刷新原书列表，不抢走焦点。 */
export function useCreateChapter(options: CreateChapterOptions): (defaultTitle?: string) => void {
  const { novelId, selectedChapter, chapterCount, blocked, askChapterTitle, feedback, saveContent,
    selectChapter, navigationSeq, refreshChapters, openState } = options
  const identity = useChapterIdentity(novelId, selectedChapter)
  const pending = useRef<CreateIntent | null>(null)
  const opening = useRef<ChapterIdentity | null>(null)

  // 导航发出后详情仍可能失败、过期或被另一章替代。只确认紧接着的一次目标章加载。
  useEffect(() => {
    const target = opening.current
    if (!target) return
    if (!identity.isActive(target)) { opening.current = null; return }
    if (openState === 'loading') return
    opening.current = null
    if (openState === 'ready') feedback.notify('已创建并打开新章')
    else feedback.setActionError('章节已创建，正文尚未打开，请重新加载正文。')
  })

  return defaultTitle => {
    if (blocked) return
    const origin = identity.capture()
    const seq = navigationSeq.current
    const canContinue = () => identity.isActive(origin) && navigationSeq.current === seq
    void feedback.withBusy('chapter-create', async () => {
      let step = '新建章节失败'
      try {
        const prior = pending.current && identity.isActive(pending.current.origin) ? pending.current : null
        const fallback = chapterCount === 0 ? '第一章' : '第' + (chapterCount + 1) + '章'
        const prompt = prior?.chapterId ? '章节已创建，保留标题重新打开，改题另建'
          : prior ? '上次新建未确认，保留标题重试，改题另建' : '新章节标题（留空自动编号）'
        const input = await askChapterTitle({ title: prompt, defaultValue: prior?.title ?? defaultTitle ?? fallback })
        if (input === null || !canContinue()) return
        const title = input.trim() || fallback
        feedback.setActionError(null)
        if (selectedChapter !== null) {
          step = '保存失败，未新建章节'
          await saveContent({ silent: true })
          if (!canContinue()) return
        }

        step = '新建章节失败'
        const intent: CreateIntent = prior?.title === title ? prior : { origin, title, operationId: crypto.randomUUID() }
        pending.current = intent
        if (intent.chapterId === undefined) {
          try {
            const created = await assetsApi.chapterCreate(novelId, { title, operationId: intent.operationId })
            if (!Number.isSafeInteger(created?.id) || created.id <= 0) throw Error('未收到有效的章节编号')
            intent.chapterId = created.id
          } catch (error) {
            if (rejected(error)) pending.current = null
            else step = '新建结果未确认，请再次点新建并保留标题重试'
            throw error
          }
        }
        const chapterId = intent.chapterId
        step = '章节已创建，列表刷新失败，请重新加载列表，避免重复创建'
        if (!await refreshChapters(chapterId)) throw Error('列表中暂未找到新章')
        pending.current = null
        const target = { novelId, chapterId, epoch: origin.epoch + 1 }
        if (!canContinue()) {
          // 空书刷新可能已经自动选中第一章。
          if (selectedChapter === null && identity.isActive(target) && navigationSeq.current === seq) opening.current = target
          return
        }

        // 导航前再检查保存，保护创建请求期间的输入。
        step = '章节已创建，请从章节列表打开'
        const result = await selectChapter(chapterId)
        if (result === 'selected') opening.current = target
        if ((result === 'streaming' || result === 'save-failed') && identity.isActive(origin)) {
          const reason = result === 'streaming' ? '请等待生成结束' : '请先保存补写的内容'
          feedback.setActionError('章节已创建，当前仍在原章。' + reason + '，再从章节列表打开新章。')
        }
      } catch (error) {
        if (canContinue()) feedback.setActionError(step + '：' + (error instanceof Error ? error.message : String(error)))
      }
    })
  }
}
