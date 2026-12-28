// 生成控制器 hook（重构计划 R7 / spec：SSE 生成流的唯一归属）。
// 契约（R7 验收 + 既有纪律）：
// - SSE 累积：onDelta 经 rAF 合并缓冲（P20 U6）；终端 handler（done/aborted/error）落定后不再 flush（批1-#3 防尾段重复）
// - 中止兜底：每个请求独立持有缓冲和取消信号，切章后旧请求失效；error 恢复生成前内容（P9 A3）
// - 服务端记账（v0.21.0 N1）：onDelta 不本地累计 AI 字数
// - 成本确认：生成前 themed confirm（未保存 + 成本合并一次确认，v0.22.0）
import { useEffect, useRef, useState } from 'react'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { generateChapterSse, novelApi } from '../../../api'
import { useChapterIdentity, type ChapterIdentity } from './useChapterIdentity'
import { estimateCost, estimateTokens, fmtCost } from '../../../utils/costEstimate'

export interface GenerationControllerDeps {
  novelId: number
  selectedChapter: number | null
  editorRef: React.MutableRefObject<ReactCodeMirrorRef | null>
  content: string
  readContent?: () => string
  canStart?: () => boolean
  markConflict?: (message: string) => void
  onStart?: () => void
  onReplaced?: () => void
  // 协调管道（session/loader 持有）
  savedContentRef: React.MutableRefObject<string>
  dirtyRef: React.MutableRefObject<boolean>
  streamingRef: React.MutableRefObject<boolean>
  setContent: React.Dispatch<React.SetStateAction<string>>
  confirmFn: (cfg: {
    title: string
    message: string
    confirmText?: string
    danger?: boolean
    action: () => void
  }) => void
  guidanceDraft: string
  buildInclude: () => string[] | undefined
  invalidate: () => Promise<void>
  onActionError: (msg: string | null) => void
  // onDone/onAborted 的完成提示（页面接 actionMsg）
  onGenerated: (msg: string) => void
}

export function useGenerationController(deps: GenerationControllerDeps): {
  streaming: boolean
  streamStat: string | null
  generate: () => Promise<void>
  cancelGenerate: () => void
} {
  const { novelId, selectedChapter } = deps
  const latest = useRef(deps)
  latest.current = deps
  const identity = useChapterIdentity(novelId, selectedChapter)
  const [streamOwner, setStreamOwner] = useState<ChapterIdentity | null>(null)
  const streaming = !!streamOwner && identity.isActive(streamOwner)
  const [streamStat, setStreamStat] = useState<string | null>(null)
  const request = useRef<{ controller: AbortController; dispose: () => void } | null>(null)
  const confirmation = useRef(0)

  useEffect(() => () => {
    // 先撤销回写资格，再取消网络和帧。旧请求的 finally 不得解除下一章的任务。
    const previous = request.current
    request.current = null
    previous?.dispose()
  }, [novelId, selectedChapter])

  const read = () => {
    const d = latest.current
    return d.readContent?.() ?? d.editorRef.current?.view?.state.doc.toString() ?? d.content
  }

  const generate = async (): Promise<void> => {
    const d = latest.current
    if (!selectedChapter || request.current || d.canStart?.() === false) return
    const owner = identity.capture()
    if (owner.novelId !== novelId || owner.chapterId !== selectedChapter) return
    const current = read()
    const ticket = ++confirmation.current
    const est = estimateCost(current, 4096)
    const unsaved = current !== d.savedContentRef.current
    d.confirmFn({
      title: '生成正文',
      message: (unsaved ? '当前章节有未保存内容，重新生成将丢弃它。\n\n' : '') + `将生成正文（输出预算约 4096 tokens）。输入上下文估算 ${est.tokens.toLocaleString()} tokens，预计${fmtCost(est.cost)}。`,
      confirmText: '生成',
      action: () => {
        if (confirmation.current !== ticket || !identity.isActive(owner)) return
        confirmation.current++
        if (request.current || latest.current.canStart?.() === false) {
          latest.current.onActionError('确认期间任务状态已变化，请稍后重新发起生成')
          return
        }
        if (read() !== current) {
          latest.current.onActionError('确认期间正文已变化，请重新发起生成')
          return
        }
        void generateContinue(current, owner)
      }
    })
  }

  const generateContinue = async (prevContent: string, owner: ChapterIdentity): Promise<void> => {
    if (!selectedChapter || request.current) return
    const { savedContentRef, dirtyRef, streamingRef, setContent, onActionError, onGenerated, invalidate,
      buildInclude, guidanceDraft } = latest.current
    const prevSaved = savedContentRef.current
    const prevDirty = dirtyRef.current
    const controller = new AbortController()
    let pending = ''
    let frame: number | null = null
    let settled = false
    let generated = ''
    const active = () => request.current?.controller === controller && identity.isActive(owner)
    const clearBuffer = () => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      pending = ''
    }
    const settle = () => {
      if (!active() || settled) return false
      settled = true
      clearBuffer()
      setStreamStat(null)
      return true
    }
    const restore = () => {
      setContent(prevContent)
      savedContentRef.current = prevSaved
      dirtyRef.current = prevDirty
    }
    const requireCheck = (message: string) => {
      latest.current.markConflict?.(message + '。请保留草稿副本后载入最新正文。')
    }
    const refresh = async () => {
      try { await invalidate() } catch {
        if (active()) onActionError('章节列表刷新失败，请稍后重试')
      }
    }
    const retainConflict = async (message: string) => {
      if (!active()) return
      try {
        const detail = await novelApi.chapterDetail(novelId, selectedChapter)
        if (!active()) return
        const serverText = detail.chapter.content ?? ''
        const text = prevContent !== prevSaved ? prevContent : serverText
        setContent(text)
        // 保留原保存基线，绝不能把刚读到的另一份稿子当成本地稿的保存授权。
        const divergent = text !== serverText && prevSaved !== serverText
        savedContentRef.current = divergent ? prevSaved : serverText
        dirtyRef.current = text !== serverText
        if (divergent) requireCheck('本地修改和服务器正文均已变化，已暂停自动保存')
        else if (text === serverText && text !== prevSaved) latest.current.onReplaced?.()
        onGenerated(message)
        await refresh()
      } catch {
        if (!active()) return
        restore()
        requireCheck('无法核对服务器正文，已暂停自动保存')
        onActionError('未能核对最新正文，已恢复生成前正文，请先核对版本历史')
      }
    }
    const finish = async (payload: { persisted?: boolean; candidateVersionId?: number; content: string }, message: string, aborted: boolean) => {
      if (payload.persisted === false) {
        await retainConflict(payload.candidateVersionId
          ? '正文已变化，AI 结果保留在版本历史，人工稿未覆盖'
          : '正文已变化，人工稿未覆盖')
        return
      }
      // 服务端对空白结果只更新状态，不替换原稿，也不写版本。
      if (!payload.content.trim()) {
        restore()
        if (aborted) onGenerated('已取消，已恢复生成前正文')
        else onActionError('没有生成有效内容，已恢复生成前正文，请调整后重试')
      } else {
        setContent(payload.content)
        savedContentRef.current = payload.content
        dirtyRef.current = false
        latest.current.onReplaced?.()
        onGenerated(message)
      }
      await refresh()
    }

    request.current = { controller, dispose: () => {
      clearBuffer()
      streamingRef.current = false
      controller.abort()
    } }
    streamingRef.current = true
    latest.current.onStart?.()
    setStreamOwner(owner)
    setStreamStat(null)
    onActionError(null)
    setContent('')
    try {
      await generateChapterSse(
        novelId,
        selectedChapter,
        {
          onDelta: (text) => {
            if (!active() || settled || controller.signal.aborted) return
            pending += text
            if (frame !== null) return
            frame = requestAnimationFrame(() => {
              frame = null
              if (!active() || settled || controller.signal.aborted) return
              generated += pending
              pending = ''
              setContent(generated)
              // AI 字数由服务端统一记账，编辑器仅显示本次实际累积的估算。
              const t = estimateTokens(generated)
              setStreamStat(`已生成 ${generated.length.toLocaleString()} 字 · 约 ${t.toLocaleString()} tokens · ${fmtCost(estimateCost('', t).cost)}`)
            })
          },
          onDone: async (payload) => {
            if (!settle()) return
            await finish(payload, `生成完成：${payload.wordCount} 字，缓存命中 ${payload.usage.cacheHit ?? 0}`, false)
          },
          onAborted: async (payload) => {
            if (!settle()) return
            if (!payload.localFallback) {
              await finish(payload, `已中止，保留已生成 ${payload.wordCount} 字`, true)
              return
            }
            // 本地取消没有服务端落库回执，先保留流中累积的版本再核对正文。
            if (payload.content.trim()) {
              try {
                await novelApi.createVersion(novelId, selectedChapter, 'AI 待采用：本地取消时的累积内容', payload.content)
              } catch {
                if (!active()) return
                if (prevContent !== prevSaved) {
                  restore()
                  requireCheck('取消后的保存状态未确认，已保留手写稿')
                  onActionError('未能确认累积结果已保存，已恢复未保存的人工稿，请先核对版本历史')
                  return
                }
                setContent(payload.content)
                savedContentRef.current = prevSaved
                dirtyRef.current = true
                requireCheck('取消后的保存状态未确认，已暂停自动保存累积内容')
                onActionError('取消后的保存状态未确认，累积内容保留在编辑器，请先复制备份并核对版本')
                return
              }
              await retainConflict('已取消；累积结果已保留为待采用版本，正文以服务端核对结果为准')
            } else {
              await retainConflict('已取消，已核对正文')
            }
          },
          onError: (message) => {
            if (!settle()) return
            restore()
            if (prevContent !== prevSaved || prevDirty) requireCheck('生成中断，手写稿保留在编辑器，已暂停自动保存')
            onActionError(message)
          },
          onContext: (payload) => {
            if (!active() || settled || controller.signal.aborted) return
            const p = payload as { budgetUsed?: number; budgetLimit?: number; frozenHash?: string }
            setStreamStat(
              `上下文 ${((p.budgetUsed ?? 0) / 1000).toFixed(1)}k / ${((p.budgetLimit ?? 0) / 1000).toFixed(1)}k tokens · 冻结 ${String(p.frozenHash ?? '').slice(0, 8)}`
            )
          }
        },
        controller.signal,
        buildInclude(),
        guidanceDraft.trim() || undefined
      )
    } catch {
      // 无回执时和提前断流走同一恢复路径，不显示底层异常。
    } finally {
      clearBuffer()
      if (active()) {
        if (settle()) {
          restore()
          if (prevContent !== prevSaved || prevDirty) requireCheck('生成回执不完整，手写稿保留在编辑器，已暂停自动保存')
          onActionError('未收到完整结果，已恢复生成前正文，请核对版本后重试')
        }
        request.current = null
        streamingRef.current = false
        setStreamOwner(null)
      }
    }
  }

  const cancelGenerate = (): void => {
    request.current?.controller.abort()
  }

  return { streaming, streamStat: streaming ? streamStat : null, generate, cancelGenerate }
}
