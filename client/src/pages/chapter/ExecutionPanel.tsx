import { useState } from 'react'
import { WorkspaceTabs, type WorkspaceTab } from './WorkspaceTabs'
import { AiDraftsPanel } from './AiDraftsPanel'
import type { useAiDrafts } from './hooks/useAiDrafts'
import { HubChat } from '../../components/HubChat'
import type { ChapterSummary } from '../../types'
import { DebtFixBadge } from './DebtFixBadge'
import {
  BackfillResultPanel,
  ContextPanel,
  PendingPanel,
  ProofreadPanel,
  ResourceDetailPanel
} from './ChapterPanels'
import { MemoryPanel, ReviewResultPanel } from './ReviewPanel'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import { CandidatesPanel } from './CandidatesPanel'
import { ConsistencyIssuesPanel, type ChapterCheckFlow, type ConsistencyIssueItem } from './ConsistencyIssuesPanel'
import { DeslopPanel } from './DeslopPanel'
import { MaterialPanel, type MaterialDrafts } from './MaterialPanel'
import { PrewritePanel } from './PrewritePanel'
import { WritingPracticeCard, type PracticeChoice } from '../../components/WritingPracticeCard'
import { PolishPanel } from './PolishPanel'
import type { ReviewWriteback } from './hooks/useReviewWriteback'
import { PublishKitPanel } from './PublishKitPanel'
import { useChapterActions } from './hooks/useChapterActions'
import { useChapterArtifacts } from './hooks/useChapterArtifacts'
import type { useChapterCandidates } from './hooks/useChapterCandidates'
import { useChapterCheckConfirm } from './hooks/useChapterCheckConfirm'

// v0.26.0（批次 B，审查 P1-3 + D27「每屏一个主行动」）：右栏执行面板重排——
// 主行动卡（生成）强调，质量/查看动作收进分组卡 + 双列网格，次级动作不再与主行动等权平铺

interface ExecutionPanelProps {
  modelBusy?: boolean
  canConfirmModel?: () => boolean
  reviewWriteback?: ReviewWriteback
  tab: WorkspaceTab
  onTab: (tab: WorkspaceTab) => void
  ai: ReturnType<typeof useAiDrafts>
  onSelectChapter: (id: number) => void
  guidance: string
  onGuidanceChange: (text: string) => void
  onPinGuidance: () => void
  onContinue: () => void
  novelId: number
  selectedChapter: number | null
  content: string
  contentLoading: boolean
  loadFailed: boolean
  checkFlow: ChapterCheckFlow
  streaming: boolean
  /** 本章进度矩阵信号（跨渲染 ref 由页面持有） */
  signals: {
    chapter?: ChapterSummary
    fixDoneRef: React.RefObject<boolean>
    backfillDoneRef: React.RefObject<boolean>
    snapshotDoneRef: React.RefObject<boolean>
    savedContentRef: React.RefObject<string>
  }
  confirmFn: (o: { title: string; message: string; confirmText?: string; danger?: boolean; action: () => void }) => void
  onCancelGenerate: () => void
  onGenerate: () => void
  onAdoptAdvice: (advice: string) => void
  onFixConsistencyIssue: (issue: ConsistencyIssueItem) => void
  actions: ReturnType<typeof useChapterActions>
  artifacts: ReturnType<typeof useChapterArtifacts>
  candidates: ReturnType<typeof useChapterCandidates>
  buildInclude: () => string[] | undefined
}

export function ExecutionPanel({
  reviewWriteback,
  tab, onTab, ai, onSelectChapter, guidance, onGuidanceChange, onPinGuidance, onContinue,
  novelId,
  selectedChapter,
  content,
  contentLoading, loadFailed, checkFlow,
  streaming, modelBusy: workspaceBusy, canConfirmModel,
  signals,
  confirmFn,
  onCancelGenerate,
  onGenerate,
  onAdoptAdvice,
  onFixConsistencyIssue,
  actions,
  artifacts,
  candidates,
  buildInclude
}: ExecutionPanelProps): React.JSX.Element {
  // 切章时正文加载会暂时卸载助手内容。练习选择留在本书工作区，离开本书即释放。
  const practice = useState<PracticeChoice>()
  const materialDrafts = useState<MaterialDrafts>({})
  const { actionBusy, actionError } = actions
  const busy = actionBusy !== null
  const hasContent = content.trim().length > 0
  const modelBusy = !!workspaceBusy || busy || streaming || !!ai.running || !!candidates.candidatesBusy
  const generationBlocked = modelBusy || !selectedChapter || contentLoading || loadFailed
  const checkDisabled = generationBlocked || !hasContent
  const confirmCheck = useChapterCheckConfirm({
    novelId, selectedChapter, content, blocked: generationBlocked, confirmFn, onError: actions.setActionError,
    canRun: canConfirmModel, solutionId: actions.solutionId
  })

  return (
    <aside className="workspace-assistant" aria-label="写作助手">
      {contentLoading || loadFailed ? (
        <p className="workspace-section muted" style={{ flex: 1 }}>{loadFailed ? '请先重新加载正文。' : '正在加载正文…'}</p>
      ) : (
      <WorkspaceTabs value={tab} onChange={onTab}>
      <div hidden={tab !== 'write'}>
        <PrewritePanel novelId={novelId} chapterId={selectedChapter} />
        <WritingPracticeCard key={novelId} novelId={novelId} initialStage="写章" selection={practice} />
        <section className="workspace-section">
          <h3>本章任务</h3>
          <p>
            {signals.chapter?.summary ||
              (selectedChapter
                ? '本章还没有任务单：可直接在下方写作要求里写，或生成时自动补。'
                : '请先在左侧选择章节，查看任务并开始写作。')}
          </p>
          <label htmlFor="chapter-guidance">本次写作要求</label>
          <textarea id="chapter-guidance" value={guidance} onChange={e => onGuidanceChange(e.target.value)} disabled={streaming} placeholder="补充情节、节奏或人物要求…" />
          <button className="sm" disabled={streaming || !guidance.trim()} onClick={onPinGuidance}>固定为书级约束</button>
        </section>
      <div
        className="workspace-section"
        style={{ paddingBlock: 12, marginBottom: 12 }}
      >
        <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 8 }}>AI 辅助写作</div>
        {streaming ? (
          <button className="danger" style={{ width: '100%', padding: '10px 14px', fontSize: 14 }} onClick={onCancelGenerate}>
            取消生成
          </button>
        ) : (
          <button
            className="sm"
            style={{ width: '100%', padding: '10px 14px', fontSize: 14 }}
            onClick={hasContent ? onContinue : onGenerate}
            disabled={generationBlocked}
          >
            {contentLoading ? '正文加载中…' : hasContent ? '从光标续写' : '生成正文'}
          </button>
        )}
        <div className="muted" style={{ fontSize: 11, marginTop: 8, lineHeight: 1.6 }}>
          {streaming
            ? '取消后会核对正文，已生成部分可能保存在版本历史，请留意保存提示'
            : selectedChapter
              ? hasContent ? '续写结果先预览，采用后才写入正文' : '根据本章任务与写作要求生成正文'
              : '请先在左侧选择章节'}
        </div>
        {/* v1.0 后续（A1 多候选分支生成）：串行生成 2 份候选并排对比，选定为正文 */}
        {!streaming && selectedChapter && (
          <button
            className="sm"
            style={{ width: '100%', marginTop: 8, color: 'var(--accent-bright)', borderColor: 'var(--accent)' }}
            disabled={generationBlocked}
            onClick={() => confirmCheck('candidates', () => {
              onTab('versions')
              void candidates.generateCandidates(2, buildInclude())
            })}
          >
            {candidates.candidatesBusy ? '候选生成中…' : '多候选分支生成'}
          </button>
        )}
      </div>

        {hasContent && <button className="sm" disabled={generationBlocked} onClick={onGenerate}>重新生成整章…</button>}
        {/* P21-3：跑创作方案 + P30：以方案生产正文 */}
        <div className="col gap-2" style={{ marginTop: 10 }}>
          <div className="row gap-2">
            <select
              style={{ flex: 1, fontSize: 12, minWidth: 0 }}
              value={actions.solutionId ?? ''}
              disabled={generationBlocked}
              onChange={(e) => actions.setSolutionId(Number(e.target.value) || null)}
            >
              <option value="">方案流水线（可选）…</option>
              {actions.solutions.map((s) => (
                <option key={Number(s.id)} value={Number(s.id)}>
                  {String(s.name)}（{Array.isArray(s.steps) ? (s.steps as unknown[]).length : 0} 步）
                </option>
              ))}
            </select>
          </div>
          <div className="row gap-2">
            <button
              className="sm"
              style={{ flex: 1 }}
              disabled={checkDisabled || !actions.solutionId}
              onClick={() => confirmCheck('solution', () => void actions.withBusy('solution-run', actions.runSolutionOnChapter))}
            >
              {actionBusy === 'solution-run' ? '运行中…' : '跑方案'}
            </button>
            <button
              className="sm"
              style={{ flex: 1, color: 'var(--accent-bright)', borderColor: 'var(--accent)' }}
              disabled={generationBlocked || content !== '' || !actions.solutionId}
              title="用方案的章节生产步骤接力生成正文（需空章节）"
              onClick={() => confirmCheck('produce', () => void actions.withBusy('solution-produce', actions.produceWithSolution))}
            >
              {actionBusy === 'solution-produce' ? '流水线生产中…' : '以方案生产'}
            </button>
          </div>
          {/* v0.10.0（批B/I2）：质量债自动修复徽标 */}
          <DebtFixBadge novelId={novelId} />
          {actions.solutionRunSummary && (
            <div
              className="muted"
              style={{
                fontSize: 11,
                whiteSpace: 'pre-wrap',
                maxHeight: 120,
                overflowY: 'auto',
                background: 'var(--bg-panel)',
                borderRadius: 6,
                padding: 6
              }}
            >
              {actions.solutionRunSummary}
            </div>
          )}
        </div>
      </div>
      <div hidden={tab !== 'check'}>
      <ConsistencyIssuesPanel novelId={novelId} chapterId={selectedChapter} modelBusy={checkDisabled}
        onFix={issue => confirmCheck('quote', () => onFixConsistencyIssue(issue))}
        onJumpToChapter={onSelectChapter} flow={checkFlow} />
      <div className="workspace-section" style={{ background: 'var(--bg-card)', padding: 10 }}>
        <div className="muted t-small" style={{ marginBottom: 8 }}>
          深入检查 · {modelBusy ? '请等待当前任务完成' : '调用模型前会确认，可能产生费用'}
        </div>
        <div className="action-grid">
          <button
            className="sm"
            onClick={() => confirmCheck('review', () => void actions.withBusy('review', actions.runReview))}
            disabled={checkDisabled}
          >
            {actionBusy === 'review' ? '审核中…' : 'AI 审核'}
          </button>
          <button
            className="sm"
            onClick={() => confirmCheck('proofread', () => void actions.withBusy('proofread', actions.runProofread))}
            disabled={checkDisabled}
          >
            {actionBusy === 'proofread' ? '校对中…' : '辅助校对'}
          </button>
          <button
            className="sm"
            onClick={() => confirmCheck('fix', () => void actions.withBusy('fix', actions.fix))}
            disabled={checkDisabled}
          >
            {actionBusy === 'fix' ? '修复中…' : '修复 + 重审'}
          </button>
          <button
            className="sm"
            onClick={() => confirmCheck('backfill', () => void actions.withBusy('backfill', artifacts.backfill))}
            disabled={checkDisabled}
          >
            {actionBusy === 'backfill' ? '回灌中…' : '状态回灌'}
          </button>
        </div>
        {actions.proofreadIssues !== null && (
          <div style={{ marginTop: 8 }}>
            <ProofreadPanel issues={actions.proofreadIssues} onClose={() => actions.setProofreadIssues(null)} />
          </div>
        )}

      </div>

        {/* P6-UI：去 AI 味工作台（只读诊断 + 改写 brief） */}
        <DeslopPanel novelId={novelId} chapterId={selectedChapter} writeback={reviewWriteback} />

        {/* 战役三（D169）：润色三批（确定性规则 + diff 预览） */}
        <PolishPanel novelId={novelId} chapterId={selectedChapter} writeback={reviewWriteback} />
        {/* 战役五（D174）：发布资料与平台适配（选平台/生成建议/检查/一键修复） */}
        <PublishKitPanel novelId={novelId} />

      </div>
      <div hidden={tab !== 'versions'}>
        <AiDraftsPanel ai={ai} chapterId={selectedChapter} onSelect={onSelectChapter} />
        {/* v1.0 后续（A1 多候选分支生成）：候选并排对比面板 */}
        {candidates.openCandidatesPanel && candidates.candidates && candidates.candidates.length > 0 && (
          <div style={{ marginTop: 8 }}>
            <CandidatesPanel
              candidates={candidates.candidates}
              busy={generationBlocked}
              onAdopt={(c) => void candidates.adoptCandidate(c)}
              onClose={candidates.closeCandidates}
            />
          </div>
        )}

      {/* 分组：查看与记录（渐进披露——查看类动作弱化为双列小按钮） */}
      <div className="workspace-section" style={{ background: 'var(--bg-card)', padding: 10 }}>
        <div style={{ fontSize: 12, color: 'var(--text-faint)', marginBottom: 8 }}>查看与记录</div>
        <div className="action-grid">
          <button className="sm" onClick={() => void artifacts.loadPending()} disabled={busy}>
            {actionBusy === 'pending' ? '加载中…' : '待确认区'}
          </button>
          <button className="sm" onClick={() => void artifacts.loadMemory()} disabled={busy || artifacts.memoryBusy}>
            {artifacts.memoryBusy ? '加载中…' : '记忆面'}
          </button>
          <button
            className="sm"
            onClick={() => void actions.withBusy('versions', () => artifacts.loadVersions())}
            disabled={busy || !selectedChapter}
          >
            {actionBusy === 'versions' ? '加载中…' : '版本历史'}
          </button>
          <button
            className="sm"
            onClick={() => void actions.withBusy('snapshot', () => artifacts.snapshotNow())}
            disabled={busy || !selectedChapter || !hasContent}
          >
            {actionBusy === 'snapshot' ? '快照中…' : '存快照'}
          </button>
          <button
            className="sm"
            onClick={() => void actions.withBusy('context', () => artifacts.loadContextPreview())}
            disabled={busy || !selectedChapter}
          >
            {actionBusy === 'context' ? '加载中…' : '写作上下文'}
          </button>
        </div>
      </div>

      </div>
      {actionError && (
        <div className="error-msg" style={{ fontSize: 12 }}>
          {actionError}
        </div>
      )}

      {actions.reviewResult && (
        <ReviewResultPanel
          review={actions.reviewResult}
          streaming={streaming}
          busy={busy}
          onAdopt={onAdoptAdvice}
        />
      )}

      {artifacts.backfillResult && (
        <BackfillResultPanel result={artifacts.backfillResult} busy={busy} onConfirm={() => void artifacts.confirmStates()} />
      )}

      {artifacts.showPending && <PendingPanel pending={artifacts.pending} onClose={() => artifacts.setShowPending(false)} />}

      {artifacts.showMemory && (
        <MemoryPanel
          memory={artifacts.memory}
          patchBusy={artifacts.memoryPatchBusy}
          onPatchCharState={(name, state, remove) => void artifacts.patchCharState(name, state, remove)}
          onPatchFactionState={(name, state) => void artifacts.patchFactionState(name, state)}
          onClose={() => artifacts.setShowMemory(false)}
        />
      )}

      {artifacts.showVersions && (
        <VersionHistoryPanel
          scopeKey={selectedChapter}
          versions={artifacts.versions}
          versionDiff={artifacts.versionDiff}
          busy={busy}
          streaming={streaming}
          actions={artifacts.versionActions}
          onClose={() => artifacts.setShowVersions(false)}
        />
      )}

      {artifacts.ctxSections && artifacts.ctxToggles && (
        <ContextPanel
          sections={artifacts.ctxSections}
          toggles={artifacts.ctxToggles}
          onToggle={(key) => artifacts.setCtxToggles((prev) => ({ ...(prev ?? {}), [key]: !(prev?.[key] ?? true) }))}
          onClose={artifacts.closeContextPanel}
        />
      )}

      {artifacts.resourceDetail && (
        <ResourceDetailPanel detail={artifacts.resourceDetail} onClose={() => artifacts.setResourceDetail(null)} />
      )}

      <MaterialPanel novelId={novelId} chapterId={selectedChapter} content={content} draftState={materialDrafts}
        modelBusy={modelBusy} withBusy={actions.withBusy} onBackfill={artifacts.backfill} confirmFn={confirmFn} />

      </WorkspaceTabs>
      )}
      {/* 书级对话独立于章节加载与页签，保留未发送文字。 */}
      <details className="workspace-chat">
        <summary>AI 对话</summary>
        <div className="workspace-chat-body"><HubChat novelId={novelId} /></div>
      </details>
    </aside>
  )
}
