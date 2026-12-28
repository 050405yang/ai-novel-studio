import { useAiDrafts } from './useAiDrafts'
import type { WorkspaceTab } from '../WorkspaceTabs'
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams } from 'react-router-dom'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { usePrompt } from '../../../components/PromptDialog'
import { useToast } from '../../../components/toastGlobal'
import { useConfirm } from '../../../components/useConfirm'
// v0.25.0（审查 S1）：UI 面板全部分拆至 ./chapter/——
// 本文件只保留章节生产链路的状态与动作编排（生成/审核/修复/回灌/版本/方案）
// R7：编辑会话/正文加载/生成控制三块异步编排抽至 ./chapter/hooks/
// v0.26.0（批次 B，AGENTS #38）：动作/产物/续写/快捷键/文件操作五 hook + 右栏 ExecutionPanel 拆分，
// 本页降至装配层（<400 行 / 4 useState）
import { useActionFeedback } from './useActionFeedback'
import { useEditorSession } from './useEditorSession'
import { useReviewWriteback } from './useReviewWriteback'
import { useChapterLoader } from './useChapterLoader'
import { useGenerationController } from './useGenerationController'
import { useChapterActions } from './useChapterActions'
import { useChapterArtifacts } from './useChapterArtifacts'
import { useChapterCandidates } from './useChapterCandidates'
import { useSuggestion } from './useSuggestion'
import { useChapterShortcuts, type ChapterActionRef } from './useChapterShortcuts'
import { useChapterList } from './useChapterList'
import { useMissingChapter } from './useMissingChapter'
import { useChapterDraftGuard } from './useChapterDraftGuard'
import { useChapterFileOps } from './useChapterFileOps'
import { useCreateChapter } from './useCreateChapter'
import { useChapterNavigation } from './useChapterNavigation'
import { useChapterCheckConfirm } from './useChapterCheckConfirm'

const modelActions = new Set(['ai-draft', 'review', 'proofread', 'fix', 'backfill', 'refine', 'solution-run', 'solution-produce'])

export function useChapterWorkspace() {
  const { novelId } = useParams()
  const { toast } = useToast()
  const navigate = useNavigate()
  const id = Number(novelId)
  const queryClient = useQueryClient()
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  // v0.22.0（审查 ALOW）：themed confirm 统一
  const [confirmFn, confirmDialog] = useConfirm()
  // v0.21.0（审查 N2）：当前章节 ref（续写响应校验用——防切章后旧章建议串入）
  const selectedChapterRef = useRef<number | null>(null)
  const editorRef = useRef<ReactCodeMirrorRef>(null)
  // R7：加载器/生成器/会话三方的协调管道（页面创建，ref 语义跨渲染稳定）
  const contentLoadingRef = useRef(false)
  const loadedChapterRef = useRef<number | null>(null)
  const missingRef = useRef(false)
  const savedContentRef = useRef('')
  const dirtyRef = useRef(false)
  const streamingRef = useRef(false)
  // P12 A3：章节进度矩阵信号（跨渲染记录，不新增请求）
  const fixDoneRef = useRef(false)
  const backfillDoneRef = useRef(false)
  const snapshotDoneRef = useRef(false)
  // P27 1-6：正文自动保存节流
  const [focusMode, setFocusMode] = useState(false)
  // v0.24.2（F1）：阅读/复盘视图模式
  const [viewMode, setViewMode] = useState<'edit' | 'read'>('edit')
  // P19 ④：单次生成引导输入（生成后保留，供参考）
  const [assistantTab, setAssistantTab] = useState<WorkspaceTab>('write')
  const [mobilePanel, setMobilePanel] = useState<'chapters' | 'assistant' | null>(null)
  const [guidanceDraft, setGuidanceDraft] = useState('')
  // v0.17.0（审查 A5）：快捷键闭包缓存——注册在 useChapterShortcuts，每渲染经 bindActions 注入最新闭包
  const latestActionsRef = useRef<ChapterActionRef | null>(null)
  // P27 0b：应用内输入对话框（替代 window.prompt）
  const { prompt: askChapterTitle, element: chapterPromptElement } = usePrompt()

  const invalidate = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['chapters', id] }),
      queryClient.invalidateQueries({ queryKey: ['prewrite', id, selectedChapter] }),
      queryClient.invalidateQueries({ queryKey: ['novel-stats', id], exact: true })
    ])
  }

  // 批次 B：动作反馈原语（busy/提示/错误）——session 与 actions 的公共底层，先于二者声明
  const feedback = useActionFeedback(key =>
    (!modelActions.has(key) && !key.startsWith('vrestore-')) || canStartModel())

  // R7：编辑会话（正文状态/保存/空内容保护/字数分离/选区与 AI 插入）
  const session = useEditorSession({
    novelId: id,
    selectedChapter,
    isChapterMissing: () => {
      if (missingRef.current) return true
      // 刷新列表的 Promise 可能比 React 渲染先完成，回执必须核对刚取得的列表。
      const cached = queryClient.getQueryData<{ chapters: { id: number }[] }>(['chapters', id])
      return selectedChapter !== null && !!cached && !cached.chapters.some(chapter => chapter.id === selectedChapter)
    },
    editorRef,
    streamingRef,
    contentLoadingRef,
    loadedChapterRef,
    savedContentRef,
    dirtyRef,
    invalidate,
    toast,
    notify: feedback.notify,
    saveErrorDisplay: 'inline',
    onActionError: feedback.setActionError
  })
  const { content, setContent, saving, wordStats, setWordStats, aiDeltaRef, humanDeltaRef, selectionInfo, updateSelectionInfo, applySelection, insertAt, insertAi, trackHumanWords, saveContent, hanCount } = session

  const reviewWriteback = useReviewWriteback({
    novelId: id, selectedChapter, editorRef, streamingRef, contentLoadingRef, loadedChapterRef,
    savedContentRef, dirtyRef, invalidate, session, onActionError: feedback.setActionError
  })

  // 批次 B：动作编排（busy/提示/错误 + 审核/校对/修复 + 方案）
  const actions = useChapterActions({
    novelId: id,
    selectedChapter,
    content,
    feedback,
    invalidate,
    setContent,
    savedContentRef,
    dirtyRef,
    fixDoneRef,
    saveContent, readContent: session.readContent
  })

  // 批次 B：产物面板（待确认/记忆/版本/上下文/回灌产物）
  const artifacts = useChapterArtifacts({
    markConflict: session.markConflict,
    novelId: id,
    selectedChapter,
    notify: feedback.notify,
    withBusy: feedback.withBusy,
    confirmFn,
    invalidate,
    setContent: session.replaceFromServer,
    savedContentRef,
    dirtyRef,
    onActionError: feedback.setActionError,
    saveContent, readContent: session.readContent
  })

  // R7：正文加载（详情端点按需 + 竞态序号丢弃过期响应）
  const { contentLoading, contentError } = useChapterLoader({
    novelId: id,
    selectedChapter,
    reloadKey,
    setContent,
    savedContentRef,
    dirtyRef,
    loadedChapterRef,
    contentLoadingRef,
    resetSessionBits: () => {
      // v0.19.0：切换章节重置会话字数统计与续写建议；v0.24.2（F3）：版本 diff
      aiDeltaRef.current = 0
      humanDeltaRef.current = 0
      setWordStats({ ai: 0, human: 0 })
      suggestion.resetSuggestion()
      artifacts.setVersionDiff(null)
    },
    onSwitchError: feedback.setActionError
  })

  // R7：生成控制（SSE 累积/中止兜底/成本确认）
  const { streaming, streamStat, generate: generateBody, cancelGenerate } = useGenerationController({
    novelId: id,
    selectedChapter,
    editorRef,
    content,
    readContent: session.readContent,
    canStart: () => canStartModel(),
    markConflict: session.markConflict,
    onStart: () => suggestion.resetSuggestion(),
    onReplaced: () => {
      aiDeltaRef.current = 0
      humanDeltaRef.current = 0
      setWordStats({ ai: 0, human: 0 })
    },
    savedContentRef,
    dirtyRef,
    streamingRef,
    setContent,
    confirmFn,
    guidanceDraft,
    buildInclude,
    invalidate,
    onActionError: feedback.setActionError,
    onGenerated: actions.notify
  })

  const ready = () => !missingRef.current && selectedChapter !== null && loadedChapterRef.current === selectedChapter && !contentLoadingRef.current

  // B1：生成时带 include（勾选过滤；生成 hook 依赖此闭包）
  function buildInclude(): string[] | undefined {
    const toggles = artifacts.ctxToggles
    if (!toggles) return undefined
    const enabled = Object.entries(toggles)
      .filter(([, v]) => v)
      .map(([k]) => k)
    return enabled.length > 0 ? enabled : undefined
  }

  // v0.19.0：光标续写（Cmd/Ctrl+J 触发 / Tab 接受）
  const suggestion = useSuggestion({
    novelId: id,
    canStart: () => canStartModel(),
    editorRef,
    selectedChapterRef,
    selectedChapter,
    streaming,
    insertAi,
    onActionError: actions.setActionError
  })

  // 批次 B：章节列表数据采集（查询/派生统计/初始选中收拢 hook）
  const { list, chapter, chapterMissing, refreshing, chapterIdx, chapterStats, statsShow, quickWords, isLoading: chaptersLoading, error: chaptersError } = useChapterList({
    novelId: id,
    selectedChapter,
    selectedChapterRef,
    onSelect: (cid) => {
      setSelectedChapter(cid)
      selectedChapterRef.current = cid
    },
    wordStats,
    onFollowLink: cid => { void selectChapter(cid) },
    canRemember: () => ready() && !contentLoading && !contentError && !session.hasPendingDraft()
  })

  // 批次 B：全局键盘/自动保存编排（快捷键/Cmd+J/Tab/beforeunload/Esc/失焦与定时保存）
  useChapterShortcuts({
    latestActionsRef,
    editorRef,
    bindActions: () => ({
      notify: feedback.notify,
      saveContent: async opts => { if (ready()) await saveContent(opts) },
      generate,
      runReview: () => confirmCheck('review', () => void feedback.withBusy('review', actions.runReview)),
      backfill: () => confirmCheck('backfill', () => void feedback.withBusy('backfill', artifacts.backfill)),
      suggestContinue: async () => { if (ready()) await suggestion.suggestContinue() },
      acceptSuggestion: () => { if (!missingRef.current) suggestion.acceptSuggestion() },
      hasSuggestion: () => !missingRef.current && suggestion.hasSuggestion()
    }),
    setFocusMode,
    closeAllPanels: artifacts.closeAllPanels,
    resetSuggestion: suggestion.resetSuggestion,
    selectedChapter,
    dirtyRef,
    streamingRef,
    contentLoadingRef
  })

  // 批次 B：文件/元信息操作（导出/标题/引导句固定约束）
  const { prepareExport, openingStats } = useChapterDraftGuard({
    novelId: id, selectedChapter, selectedChapterRef, streamingRef, ready, saveContent,
    emptyBook: !chaptersLoading && !chaptersError && list.length === 0 && selectedChapter === null,
    loadFailed: chapterMissing || !!chaptersError || contentError !== null,
    hasPendingDraft: session.hasPendingDraft, readContent: session.readContent,
    // 具体保存错误由编辑器管理，留页消息不应覆盖其他操作的错误。
    onError: message => toast('info', message)
  })
  const fileOps = useChapterFileOps({
    prepareExport,
    novelId: id,
    selectedChapter,
    chapterTitle: chapter?.title,
    notify: actions.notify,
    invalidate,
    toast
  })

  // v1.0 后续（A1 多候选分支生成）：串行生成 N 份候选 → 面板对比 → 采用为正文
  const candidates = useChapterCandidates({
    canStart: () => canStartModel(),
    markConflict: session.markConflict,
    novelId: id,
    selectedChapter,
    setContent: session.replaceFromServer,
    savedContentRef,
    dirtyRef,
    invalidate,
    notify: actions.notify,
    onActionError: feedback.setActionError,
    saveContent, readContent: session.readContent
  })

  const ai = useAiDrafts({ novelId: id, selectedChapter, chapterTitle: chapter?.title, editorRef,
    saveContent, applySelection, insertAt, onError: feedback.setActionError, notify: feedback.notify })
  const chapterTaskRunning = streaming || !!ai.running || !!candidates.candidatesBusy || !!suggestion.sugBusy ||
    actions.actionBusy !== null || !!saving || !!session.resolvingConflict
  const modelBusy = chapterTaskRunning || !!session.hasConflict || !!session.saveError
  // 事件可以在同一次渲染内先后到达。确认、快捷键和按钮都要重读请求所有权。
  const canStartModel = (): boolean => ready() && !contentError && selectedChapterRef.current === selectedChapter &&
    !streamingRef.current && !streaming && !ai.running && !session.isSaveBlocked?.() &&
    !(feedback.isBusy?.() ?? actions.actionBusy !== null) &&
    !(candidates.isBusy?.() ?? candidates.candidatesBusy) && !(suggestion.isBusy?.() ?? suggestion.sugBusy)
  const canConfirmModel = () => canStartModel() && session.readContent() === content
  const confirmCheck = useChapterCheckConfirm({
    novelId: id, selectedChapter, content, blocked: chapterMissing || modelBusy || contentLoading || !!contentError,
    confirmFn, onError: feedback.setActionError, canRun: canConfirmModel
  })
  const generate = async () => { if (canStartModel()) await generateBody() }
  const requestAi = async (action: string, instruction?: string, selectionOverride?: string): Promise<void> => {
    if (!canStartModel()) return
    await feedback.withBusy('ai-draft', async () => {
      setAssistantTab('versions')
      setMobilePanel('assistant')
      await ai.request(action, instruction, selectionOverride)
    })
  }
  const switchChapter = (chapterId: number | null) => {
    setSelectedChapter(chapterId)
    selectedChapterRef.current = chapterId
    suggestion.resetSuggestion()
    setMobilePanel(null)
    setAssistantTab('write')
    actions.setReviewResult(null)
    actions.setProofreadIssues(null)
    artifacts.setBackfillResult(null)
    feedback.setActionError(null)
  }
  // 保存错误和冲突仍阻止模型与自动切章，作者核对副本后可以主动离开已移除的章节。
  const leaveBlocked = refreshing || !!chaptersError || chapterTaskRunning
  const closeCopiedDraft = useMissingChapter({
    selectedChapter, selectedChapterRef, missingRef, chapterMissing, list, blocked: leaveBlocked,
    hasPendingDraft: session.hasPendingDraft, readContent: session.readContent, resetSuggestion: suggestion.resetSuggestion,
    onSelect: switchChapter, notify: message => toast('info', message)
  })
  const { selectChapter, navigationSeq } = useChapterNavigation({
    novelId: id, selectedChapter, streamingRef, saveContent,
    canLeaveWithoutSave: () => !missingRef.current && loadedChapterRef.current === null && !dirtyRef.current && !session.readContent().trim(),
    onReload: () => { feedback.setActionError(null); setReloadKey(value => value + 1) },
    onStreaming: () => toast('info', '生成中，请先取消生成再切换章节'),
    onError: message => toast('info', message),
    onSelect: switchChapter
  })

  const createBlocked = chapterMissing || chaptersLoading || !!chaptersError || contentLoading || contentError !== null || streaming || saving || session.hasConflict || actions.actionBusy !== null
  const openNewChapter = useCreateChapter({ novelId: id, selectedChapter, chapterCount: list.length, blocked: createBlocked,
    askChapterTitle, feedback, saveContent, navigationSeq,
    openState: contentLoading ? 'loading' : contentError === null && chapter && ready() ? 'ready' : 'failed',
    selectChapter: async cid => {
      const result = await selectChapter(cid)
      if (result === 'selected') setViewMode('edit')
      return result
    },
    refreshChapters: async cid => {
      const queryKey = ['chapters', id]
      await queryClient.invalidateQueries({ queryKey, exact: true }, { throwOnError: true })
      const cached = queryClient.getQueryData<{ chapters: { id: number }[] }>(queryKey)
      return cached?.chapters.some(chapter => chapter.id === cid) ?? false
    } })

  const retryChapters = (): void => {
    void queryClient.refetchQueries({ queryKey: ['chapters', id], exact: true }, { cancelRefetch: false })
  }
  return { openingStats, modelBusy, canConfirmModel, chapterMissing, refreshing, leaveBlocked, closeCopiedDraft, retryChapters, createBlocked, openNewChapter, contentError, ai, requestAi, assistantTab, setAssistantTab, mobilePanel, setMobilePanel, chapterPromptElement, confirmDialog, fileOps, focusMode, setFocusMode, id, list, chaptersLoading, chaptersError, selectedChapter, selectChapter, artifacts, askChapterTitle, feedback, actions, invalidate, navigate, chapter, hanCount, statsShow, chapterStats, saving, streaming, contentLoading, guidanceDraft, setGuidanceDraft, saveContent, generate, viewMode, setViewMode, selectionInfo, content, applySelection, insertAt, chapterIdx, dirtyRef, setContent, updateSelectionInfo, trackHumanWords, quickWords, suggestion, editorRef, streamStat, fixDoneRef, backfillDoneRef, snapshotDoneRef, savedContentRef, cancelGenerate, confirmFn, candidates, buildInclude, session, reviewWriteback }
}
