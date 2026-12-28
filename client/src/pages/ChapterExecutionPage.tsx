import './chapter/workspace.css'
import './chapter/author-flow.css'
import './chapter/candidates-panel.css'
import './chapter/version-history.css'
import { WorkspaceSide } from './chapter/WorkspaceDrawers'
import { useWorkspaceDrawers } from './chapter/hooks/useWorkspaceDrawers'
import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { bookCoreApi, novelApi } from '../api'
import { SelectionToolbar } from '../editor/SelectionToolbar'
import { ChapterToolbar, EditorPane, type ExportFormat } from './chapter/EditorArea'
import { ReadingView } from './chapter/ReadingView'
import { chapterWordSources } from './wordSources'
import { ExportPreviewModal } from './chapter/ExportPreviewModal'
import { ResourcePanel } from './chapter/ResourcePanel'
import { ExecutionPanel } from './chapter/ExecutionPanel'
import { EmptyChapterGuide } from './chapter/EmptyChapterGuide'
import { MissingChapterNotice } from './chapter/MissingChapterNotice'
import { useIssueEditor } from './chapter/hooks/useIssueEditor'
import { useChapterWorkspace } from './chapter/hooks/useChapterWorkspace'

export function ChapterExecutionPage(): React.JSX.Element {
  const { novelId } = useParams()
  return <ChapterWorkspace key={novelId} />
}

function ChapterWorkspace(): React.JSX.Element {
  const { openingStats, modelBusy, canConfirmModel, ai, requestAi, assistantTab, setAssistantTab, mobilePanel, setMobilePanel, chapterPromptElement, confirmDialog, fileOps, focusMode, setFocusMode, id, list, chaptersLoading, chaptersError, retryChapters, selectedChapter, selectChapter, artifacts, contentError, openNewChapter, createBlocked, feedback, actions, navigate, chapter, hanCount, statsShow, saving, streaming, contentLoading, guidanceDraft, setGuidanceDraft, saveContent, generate, viewMode, setViewMode, selectionInfo, content, chapterIdx, dirtyRef, setContent, updateSelectionInfo, trackHumanWords, quickWords, suggestion, editorRef, streamStat, fixDoneRef, backfillDoneRef, snapshotDoneRef, savedContentRef, cancelGenerate, confirmFn, candidates, buildInclude, session, reviewWriteback, chapterMissing, refreshing, leaveBlocked, closeCopiedDraft } = useChapterWorkspace()
  const volumes = useQuery({ queryKey: ['volumes', id], queryFn: () => novelApi.volumes(id) })
  const lengthPolicy = useQuery({ queryKey: ['length-policy', id], queryFn: () => bookCoreApi.lengthPolicy(id) })
  const hasVolumes = (volumes.data?.volumes?.length ?? 0) > 0

  const dirty = dirtyRef.current || content !== savedContentRef.current
  const nextChapter = chapterIdx < 0 ? undefined : list[chapterIdx + 1]
  const editIssue = useIssueEditor({ chapterId: selectedChapter, editorRef, notify: feedback.notify,
    openEditor: () => { setMobilePanel(null); setViewMode('edit') } })
  const drawerHidden = focusMode || chapterMissing
  const drawer = useWorkspaceDrawers(mobilePanel, setMobilePanel, drawerHidden)
  const checkBlocked = session.hasConflict ? '请先处理正文保存冲突。' : session.saveError ? '保存失败，请先重试保存。'
    : streaming ? '生成完成后再检查。' : saving ? '正在保存，稍后即可检查。' : dirty ? '正文有改动，请先保存再扫描。'
      : createBlocked ? '请等待当前操作完成。' : null

  return (
    <>
      {chapterPromptElement}
      {confirmDialog}
      {fileOps.exportPreviewFormat && (
        <ExportPreviewModal
          novelId={id}
          format={fileOps.exportPreviewFormat}
          onClose={fileOps.closeExportPreview}
          onDownload={(f, opts) => void fileOps.downloadExport(f, opts?.confirmWarnings)}
          downloadBusy={fileOps.exportBusy}
          onToggleFormat={fileOps.toggleExportFormat}
        />
      )}
      {focusMode && (
        <div className="focus-chip muted">
          专注模式 · Ctrl+Shift+F 退出 · Esc 退出
        </div>
      )}
      <div ref={drawer.root} className="chapter-workspace" data-panel={drawer.panel}>
        <div className="workspace-backdrop" aria-hidden="true" onClick={drawer.close} />
        {/* 左：资源树（v0.25.0：拆至 ResourcePanel，其加载状态不再触发整页重渲染） */}
        <WorkspaceSide drawer={drawer} side="chapters"><ResourcePanel
          novelId={id}
          hidden={focusMode}
          chapters={list}
          pendingChapterIds={ai.drafts.map(draft => draft.chapterId)}
          loading={chaptersLoading}
          error={chaptersError}
          onRetry={retryChapters}
          selectedChapter={selectedChapter}
          onSelectChapter={(cid) => void selectChapter(cid)}
          onShowDetail={artifacts.setResourceDetail}
          onNewChapter={openNewChapter} createBlocked={createBlocked}
          onOpenWorkspace={() => navigate(`/novels/${id}`)}
        /></WorkspaceSide>

        {/* 中：编辑器 */}
        <div className="chapter-editor-column" inert={!!drawer.panel}>
          {chapterMissing && selectedChapter !== null ? (
            <MissingChapterNotice key={'missing-' + selectedChapter} chapterId={selectedChapter} readContent={session.readContent}
              busy={leaveBlocked} refreshing={refreshing} failed={!!chaptersError} streaming={streaming}
              onRetry={retryChapters} onCancel={cancelGenerate} onConfirmLeave={closeCopiedDraft} />
          ) : <ChapterToolbar
            key={'toolbar-' + selectedChapter}
            title={chapter?.title ?? '选择章节'}
            hanCount={hanCount}
            lengthPolicy={lengthPolicy.data?.policy ?? null}
            saving={saving}
            dirty={dirty}
            hasContent={!!content.trim()}
            loadFailed={contentError !== null}
            saveError={session.saveError}
            hasConflict={session.hasConflict}
            resolvingConflict={session.resolvingConflict}
            onResolveConflict={() => void session.resolveConflict().catch(() => undefined)}
            focusMode={focusMode}
            onToggleFocus={() => setFocusMode(value => !value)}
            panel={drawer.panel} panelPrefix={drawer.prefix}
            onTogglePanel={panel => setMobilePanel(value => value === panel ? null : panel)}
            streaming={streaming}
            contentLoading={contentLoading}
            hasChapter={selectedChapter !== null}
            onCheck={() => { setFocusMode(false); setAssistantTab('check'); setMobilePanel('assistant') }}
            onSave={() => void saveContent().catch(() => undefined)}
            viewMode={viewMode}
            onToggleViewMode={() => setViewMode((m) => (m === 'edit' ? 'read' : 'edit'))}
            exportBusy={fileOps.exportBusy}
            onExport={(f: ExportFormat) => void fileOps.openExportPreview(f)}
            onSaveTitle={fileOps.saveTitle}
          />}
          <SelectionToolbar hasSelection={selectionInfo.text.length > 0} busy={ai.running !== null}
            disabled={chapterMissing || modelBusy || contentLoading || contentError !== null || viewMode === 'read'} onRequest={requestAi} />
          {chaptersLoading || contentLoading ? (
            <div className="chapter-editor-surface" role="status">{chaptersLoading ? '正在加载章节列表…' : '正在加载正文…'}</div>
          ) : contentError !== null && selectedChapter !== null ? (
            <div className="chapter-editor-surface"><div className="panel" role="alert">
              <p>正文加载失败，暂时无法编辑。{contentError}</p>
              <button className="primary" onClick={() => void selectChapter(selectedChapter)}>重新加载正文</button>
            </div></div>
          ) : !!chaptersError && selectedChapter === null ? (
            <div className="chapter-editor-surface"><div className="panel" role="alert">
              <p>章节列表加载失败，暂时无法新建章节。</p>
              <button className="primary" disabled={refreshing} onClick={retryChapters}>{refreshing ? '正在重试…' : '重新加载章节列表'}</button>
            </div></div>
          ) : selectedChapter === null ? (
            <EmptyChapterGuide
              hasChapters={list.length > 0}
              hasVolumes={hasVolumes}
              busy={createBlocked}
              onNewChapter={() => openNewChapter(list.length === 0 ? '第一章' : `第${list.length + 1}章`)}
              onGenerateFromVolumes={() => navigate(`/novels/${id}?tab=volumes`)}
            />
          ) : viewMode === 'read' ? (
            <ReadingView
              title={chapter?.title ?? '未命名章节'}
              content={content}
              hanCount={hanCount}
              aiWords={statsShow.ai}
              humanWords={statsShow.human}
              canPrev={chapterIdx > 0}
              canNext={chapterIdx >= 0 && chapterIdx < list.length - 1}
              onPrev={() => {
                const p = list[chapterIdx - 1]
                if (p) void selectChapter(p.id)
              }}
              onNext={() => {
                const n = list[chapterIdx + 1]
                if (n) void selectChapter(n.id)
              }}
              onBackToEdit={() => setViewMode('edit')}
            />
          ) : (
            <EditorPane key={'editor-' + selectedChapter}
              content={content}
              onContentChange={(v) => {
                dirtyRef.current = true
                setContent(v)
              }}
              onEditorUpdate={(u) => {
                updateSelectionInfo()
                // v0.19.0：人工输入统计（AI 来源已在 dispatch 侧累计）
                trackHumanWords(u as never)
              }}
              streaming={streaming}
              contentLoading={contentLoading}
              hasChapter={selectedChapter !== null && !chapterMissing}
              summary={chapter?.summary}
              quickWords={quickWords}
              suggestion={suggestion.suggestion}
              sugBusy={suggestion.sugBusy}
              onAcceptSuggestion={suggestion.acceptSuggestion}
              onRegenerateSuggestion={() => void suggestion.suggestContinue()}
              onCloseSuggestion={suggestion.resetSuggestion}
              onGenerate={() => void generate()}
              busy={modelBusy}
              editorRef={editorRef}
            />
          )}
          <div className="statusbar">
            <span>{chapterWordSources(content, hanCount, statsShow.ai, statsShow.human)}</span>
            {openingStats && saving && <span role="status">正文保存后将打开写作统计</span>}
            {ai.running && <span role="status">正在处理：{ai.running.title}</span>}
            {streamStat && <span style={{ color: 'var(--accent-bright)' }}>{streamStat}</span>}
            {feedback.actionMsg && <span style={{ color: 'var(--ok)', marginLeft: 8 }}>{feedback.actionMsg}</span>}
            {feedback.actionError && (
              <span role="alert" style={{ color: 'var(--danger)', whiteSpace: 'normal', overflowWrap: 'anywhere', minWidth: 0 }}>
                {feedback.actionError}
              </span>
            )}
          </div>
        </div>

        {/* 右：执行面板（批次 B 重排：主行动强调 + 分组卡，拆至 ExecutionPanel） */}
        {!drawerHidden && <WorkspaceSide drawer={drawer} side="assistant">
          <ExecutionPanel
            modelBusy={modelBusy} canConfirmModel={canConfirmModel}
            reviewWriteback={reviewWriteback}
            tab={assistantTab} onTab={setAssistantTab} ai={ai} onSelectChapter={cid => void selectChapter(cid)}
            guidance={guidanceDraft} onGuidanceChange={setGuidanceDraft}
            onPinGuidance={() => fileOps.pinGuidance(guidanceDraft, () => setGuidanceDraft(''))}
            onContinue={() => void requestAi('continue')}
            novelId={id}
            selectedChapter={selectedChapter}
            content={content}
            loadFailed={contentError !== null}
            checkFlow={{ content, blocked: checkBlocked, onEdit: editIssue,
              nextLabel: nextChapter ? '打开下一章' : '新建下一章',
              onNext: () => { if (nextChapter) { setViewMode('edit'); void selectChapter(nextChapter.id) } else openNewChapter() } }}
            contentLoading={contentLoading}
            streaming={streaming}
            signals={{
              chapter,
              fixDoneRef,
              backfillDoneRef,
              snapshotDoneRef,
              savedContentRef
            }}
            confirmFn={confirmFn}
            onCancelGenerate={cancelGenerate}
            onGenerate={() => void generate()}
            onAdoptAdvice={(advice) => {
              confirmFn({
                title: '采纳建议重写',
                message: `将按以下建议重新生成本章（当前内容会被替换）：\n\n${advice.slice(0, 300)}`,
                confirmText: '重写',
                danger: true,
                action: () => {
                  setGuidanceDraft(advice)
                  void generate()
                }
              })
            }}
            onFixConsistencyIssue={(issue) => {
              const instruction = `${issue.message}（${issue.fixHint}）`
              void requestAi('polish', instruction, issue.quote)
            }}
            actions={actions}
            artifacts={artifacts}
            candidates={candidates}
            buildInclude={buildInclude}
          />
        </WorkspaceSide>}
      </div>
    </>
  )
}
