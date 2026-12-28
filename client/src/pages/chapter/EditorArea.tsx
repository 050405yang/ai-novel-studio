import { useState } from 'react'
import { Download, Eye, Maximize2, Minimize2, PanelLeft, PanelRight, PenLine, Save } from 'lucide-react'
import CodeMirror from '@uiw/react-codemirror'
import { markdown } from '@codemirror/lang-markdown'
import { autocompletion } from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { useEditorTheme } from '../../editor/theme'
import { makeQuickWordSource } from '../../utils/quickWords'
import { EmptyStateGuide, SuggestionOverlay } from './ChapterPanels'

export type ExportFormat = 'txt' | 'md' | 'epub' | 'docx'
export type ViewMode = 'edit' | 'read'
export interface ChapterToolbarProps {
  title: string
  hanCount: number
  /** D172：篇幅设定（目标/下限/上限）；显示目标进度与偏短/达标/偏长 */
  lengthPolicy?: { target: number; min: number; max: number } | null
  saving: boolean
  dirty: boolean
  hasContent?: boolean
  loadFailed?: boolean
  saveError: string | null
  hasConflict?: boolean
  resolvingConflict?: boolean
  onResolveConflict?: () => void
  streaming: boolean
  contentLoading: boolean
  hasChapter: boolean
  onSave: () => void
  onCheck?: () => void
  viewMode: ViewMode
  onToggleViewMode: () => void
  focusMode: boolean
  onToggleFocus: () => void
  panel?: 'chapters' | 'assistant' | null
  panelPrefix?: string
  onTogglePanel: (panel: 'chapters' | 'assistant') => void
  exportBusy: string | null
  onExport: (format: ExportFormat) => void
  onSaveTitle: (title: string) => Promise<void>
}
export function ChapterToolbar(p: ChapterToolbarProps): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const [titleBusy, setTitleBusy] = useState(false)
  const [titleError, setTitleError] = useState<string | null>(null)
  const canCheck = p.onCheck && p.hasChapter && p.hasContent && !p.saveError && !p.hasConflict && !p.dirty && !p.saving && !p.loadFailed && !p.contentLoading && !p.streaming
  const state = p.saveError || p.loadFailed ? 'error' : p.dirty ? 'dirty' : 'saved'
  const status = !p.hasChapter ? '请选择章节' : p.contentLoading ? '加载中…' : p.loadFailed ? '加载失败' : p.streaming ? '正在生成' : p.saving ? '保存中…' : p.saveError ? '保存失败' : p.dirty ? '未保存' : p.hasContent === false ? '未开始' : '已保存'
  return <header className="chapter-toolbar">
    <div className="chapter-toolbar-title">
      {draft === null ? <button disabled={!p.hasChapter || p.contentLoading} title="修改章节标题" onClick={() => setDraft(p.title)}>{p.title}</button> :
        <form onSubmit={event => {
          event.preventDefault()
          if (titleBusy || !draft.trim()) return
          setTitleBusy(true)
          void p.onSaveTitle(draft.trim()).then(() => { setDraft(null); setTitleError(null) }).catch(error => setTitleError(String(error))).finally(() => setTitleBusy(false))
        }}><input aria-label="章节标题" value={draft} disabled={titleBusy} onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setDraft(null) }} autoFocus />
          <button disabled={titleBusy || !draft.trim()}>确定</button><button type="button" disabled={titleBusy} onClick={() => setDraft(null)}>取消</button></form>}
      {titleError && <span role="alert">{titleError}</span>}
      <div className="chapter-toolbar-meta">
        <span>{p.hanCount.toLocaleString()} 字</span>
        {p.lengthPolicy && (
          <>
            <span className="meta-sep">·</span>
            <span
              data-testid="length-status"
              title={`目标 ${p.lengthPolicy.target} 字（下限 ${p.lengthPolicy.min}，上限 ${p.lengthPolicy.max}）`}
              style={{
                color: p.hanCount === 0 ? 'var(--text-dim)'
                  : p.hanCount < p.lengthPolicy.min || p.hanCount > p.lengthPolicy.max ? 'var(--warn)' : 'var(--ok)'
              }}
            >
              目标 {p.lengthPolicy.target} 字
              {p.hanCount === 0 ? '' : p.hanCount < p.lengthPolicy.min
                ? ` · 低于下限 ${p.lengthPolicy.min}（差 ${p.lengthPolicy.min - p.hanCount}）`
                : p.hanCount > p.lengthPolicy.max
                  ? ` · 超过上限 ${p.lengthPolicy.max}（多 ${p.hanCount - p.lengthPolicy.max}）`
                  : ' · 达标'}
            </span>
          </>
        )}
        <span className="meta-sep">·</span>
        <span role="status" className="chapter-save-status" data-state={state}>
          <span className="save-dot" aria-hidden="true" />
          {status}
        </span>
        {p.saveError && <span role="alert" style={{ color: 'var(--danger)', overflowWrap: 'anywhere' }}>{p.saveError}</span>}
      </div>
    </div>
    <div className="chapter-toolbar-actions">
      {!p.focusMode && <>
        <button className="workspace-mobile-tools" data-open-side="chapters" aria-expanded={p.panel === 'chapters'}
          aria-controls={p.panelPrefix && p.panelPrefix + '-chapters'} onClick={() => p.onTogglePanel('chapters')}>
          <PanelLeft size={13} />章节
        </button>
        <button className="workspace-mobile-tools" data-open-side="assistant" aria-expanded={p.panel === 'assistant'}
          aria-controls={p.panelPrefix && p.panelPrefix + '-assistant'} onClick={() => p.onTogglePanel('assistant')}>
          <PanelRight size={13} />助手
        </button>
      </>}
      <button className={p.dirty || p.saveError ? 'toolbar-primary' : 'ghost'} onClick={p.onSave} disabled={p.saving || p.contentLoading || p.loadFailed || p.streaming || !p.hasChapter || p.hasConflict}>
        <Save size={13} />
        {p.saveError ? '重试保存' : '保存'}
      </button>
      {canCheck && <button className="toolbar-primary" onClick={p.onCheck}>检查正文</button>}
      {p.hasConflict && <button className="toolbar-conflict" disabled={p.resolvingConflict || p.streaming || p.contentLoading} onClick={p.onResolveConflict}>保存草稿副本并载入最新正文</button>}
      <span className="toolbar-sep" aria-hidden="true" />
      <button className="ghost toolbar-icon" disabled={p.streaming || p.contentLoading || p.loadFailed || !p.hasChapter} onClick={p.onToggleViewMode}>
        {p.viewMode === 'read' ? <PenLine size={13} /> : <Eye size={13} />}
        {p.viewMode === 'read' ? '编辑' : '阅读'}
      </button>
      <button className="ghost toolbar-icon" aria-pressed={p.focusMode} onClick={p.onToggleFocus}>
        {p.focusMode ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        {p.focusMode ? '退出专注' : '专注'}
      </button>
      <details className="chapter-export"><summary><Download size={13} />导出</summary><div className="chapter-export-menu">{(['txt', 'md', 'epub', 'docx'] as ExportFormat[]).map(f => <button key={f} disabled={p.exportBusy !== null} onClick={event => { p.onExport(f); event.currentTarget.closest('details')?.removeAttribute('open') }}>{f.toUpperCase()}</button>)}</div></details>
    </div>
  </header>
}

export interface EditorPaneProps {
  content: string
  onContentChange: (v: string) => void
  onEditorUpdate: (update: unknown) => void
  streaming: boolean
  contentLoading: boolean
  hasChapter: boolean
  summary?: string
  quickWords: Record<string, string>
  suggestion: { text: string; pos: number } | null
  sugBusy: boolean
  onAcceptSuggestion: () => void
  onRegenerateSuggestion: () => void
  onCloseSuggestion: () => void
  onGenerate: () => void
  busy: boolean
  editorRef: React.RefObject<ReactCodeMirrorRef | null>
}

export function EditorPane({
  content,
  onContentChange,
  onEditorUpdate,
  streaming,
  contentLoading,
  hasChapter,
  summary,
  quickWords,
  suggestion,
  sugBusy,
  onAcceptSuggestion,
  onRegenerateSuggestion,
  onCloseSuggestion,
  onGenerate,
  busy,
  editorRef
}: EditorPaneProps): React.JSX.Element {
  const editorTheme = useEditorTheme()
  const [writing, setWriting] = useState(false)
  return (
    <div className="chapter-editor-surface" onFocusCapture={event => {
      if ((event.target as Element).closest('.cm-content')) setWriting(true)
    }}>
      <div className="editor-paper" aria-hidden="true" />
      <CodeMirror
        value={content}
        editable={!streaming && !contentLoading && hasChapter}
        readOnly={!hasChapter}
        onChange={onContentChange}
        onUpdate={(u) => onEditorUpdate(u)}
        height="100%"
        theme={editorTheme}
        // v0.24.4（A2）：快捷词补全（";触发词" → 展开文本，设置页维护词典）
        basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }}
        extensions={[EditorView.lineWrapping, markdown(), autocompletion({ override: [makeQuickWordSource(quickWords)] })]}
        style={{ height: '100%' }}
        ref={editorRef}
      />
      {/* v0.19.0：光标续写建议浮层（Cmd/Ctrl+J 生成 → Tab 插入 / Esc 关闭） */}
      {(suggestion || sugBusy) && !streaming && hasChapter && (
        <SuggestionOverlay
          suggestion={suggestion}
          busy={sugBusy}
          onAccept={onAcceptSuggestion}
          onRegenerate={onRegenerateSuggestion}
          onClose={onCloseSuggestion}
        />
      )}
      {/* P10：空状态引导 */}
      {!writing && !contentLoading && !streaming && !content && hasChapter && (
        <EmptyStateGuide onWrite={() => editorRef.current?.view?.focus()} summary={summary} busy={busy} onGenerate={onGenerate} />
      )}
    </div>
  )
}
