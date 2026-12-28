import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'
import { novelApi, publishApi } from '../../api'
import type { ExportPreview } from '../../types'
import type { ExportFormat } from './EditorArea'
import { Loading } from '../../components/Loading'

// v1.0 后续（A5 导出预览）：整本书导出前的排版预览——复用 .prose 排印类（CJK 悬垂标点 + --prose-* token），
// 让用户在下载 TXT/MD/EPUB/DOCX 前先确认整本书的版面效果，避免导出后才发现格式问题。
// 数据源与 /export 共用同一份"已写章节"查询，保证预览与真实导出一致。

interface ExportPreviewModalProps {
  novelId: number
  format: ExportFormat
  onClose: () => void
  onDownload: (format: ExportFormat, opts?: { confirmWarnings?: boolean }) => void
  downloadBusy: string | null
  onToggleFormat: (format: ExportFormat) => void
}

/** 简单渲染：空行分组 + 行级段落；`# `/`## `/`### ` 前缀渲染为标题（与 ReadingView 一致） */
function renderLine(line: string, idx: number): React.JSX.Element {
  const text = line.trim()
  if (text.startsWith('### ')) return <h3 key={idx}>{text.slice(4)}</h3>
  if (text.startsWith('## ') || text.startsWith('# ')) return <h2 key={idx}>{text.replace(/^#{1,2}\s+/, '')}</h2>
  return <p key={idx}>{text}</p>
}

const FORMAT_HINT: Record<ExportFormat, string> = {
  txt: '纯文本（TXT）· 含 UTF-8 BOM，兼容旧版 Windows 记事本',
  md: 'Markdown · 保留标题层级，适合二次编辑',
  epub: '电子书（EPUB）· 适合阅读器 / 手机排版',
  docx: 'Word 文档（DOCX）· 投稿平台事实标准'
}

export function ExportPreviewModal({
  novelId,
  format,
  onClose,
  onDownload,
  downloadBusy,
  onToggleFormat
}: ExportPreviewModalProps): React.JSX.Element {
  const [preview, setPreview] = useState<ExportPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmWarn, setConfirmWarn] = useState(false)
  const [fixBusy, setFixBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  const loadPreview = async (): Promise<void> => {
    setError(null)
    setConfirmWarn(false)
    try {
      const data = await novelApi.exportPreview(novelId)
      setPreview(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    let cancelled = false
    setPreview(null)
    setError(null)
    setPreview(null)
    novelApi.exportPreview(novelId).then((data) => { if (!cancelled) { setConfirmWarn(false); setError(null); setPreview(data) } })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)) })
    return () => {
      cancelled = true
    }
  }, [novelId])

  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const totalWords = preview ? preview.chapters.reduce((sum, c) => sum + c.content.length, 0) : 0
  const check = preview?.publishCheck
  const fail = check?.summary.fail ?? 0
  const warn = check?.summary.warn ?? 0
  const issues = check ? check.results.filter((r) => r.level !== 'pass') : []
  const fixAndRecheck = async (): Promise<void> => {
    if (fixBusy || !check) return
    setFixBusy(true); setMsg(null); setError(null)
    try {
      const r = await publishApi.polish(novelId, { platform: check.platform })
      await loadPreview()
      const applied = r.perChapter.filter((x) => x.applied).length
      setMsg(`已修复 ${r.changes.length} 处格式（写入 ${applied} 章）；字段类失败请到「检查」页签的发布资料面板修改后再导出。`)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setFixBusy(false) }
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'var(--overlay)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 'var(--z-modal)',
        padding: 24
      }}
      onClick={onClose}
    >
      <div
        className="panel"
        style={{ width: 'min(920px, 100%)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-elevated)', padding: 0, overflow: 'hidden' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="导出预览"
      >
        {/* 顶栏 */}
        <div className="row" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div className="row" style={{ gap: 8 }}>
            <h2 style={{ fontSize: 15, margin: 0 }}>导出预览 · {preview?.title ?? '加载中'}</h2>
            {preview && (
              <span className="muted t-small">
                {preview.chapters.length} 章 · {totalWords.toLocaleString()} 字
              </span>
            )}
          </div>
          <button className="sm" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        </div>

        {/* 格式切换 + 提示 */}
        <div className="row flex-wrap" style={{ padding: '10px 16px', gap: 8, borderBottom: '1px solid var(--border)' }}>
          {(['txt', 'md', 'epub', 'docx'] as ExportFormat[]).map((f) => (
            <button
              key={f}
              className="sm"
              style={f === format ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent-bright)' } : undefined}
              onClick={() => onToggleFormat(f)}
            >
              {f.toUpperCase()}
            </button>
          ))}
          <span className="muted t-small" style={{ alignSelf: 'center' }}>{FORMAT_HINT[format]}</span>
        </div>

        {/* 战役五（D174）：平台发布格式检查——fail 阻断、warn 需确认、可一键修复正文格式 */}
        {check && (
          <div data-testid="export-check-panel" style={{ padding: '8px 16px', borderBottom: '1px solid var(--border)' }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <strong className="t-small">发布格式检查 · {check.platformName ?? check.platform}</strong>
              <span className="badge" style={{ color: fail > 0 ? 'var(--danger)' : 'var(--text-dim)' }}>失败 {fail}</span>
              <span className="badge" style={{ color: warn > 0 ? 'var(--warn)' : 'var(--text-dim)' }}>提醒 {warn}</span>
              <span className="badge" style={{ color: 'var(--ok)' }}>通过 {check.summary.pass}</span>
              <span className="muted" style={{ fontSize: 11 }}>{check.ruleNotice}</span>
            </div>
            {issues.length > 0 && (
              <div data-testid="export-check-list" className="col" style={{ gap: 2, marginTop: 6, maxHeight: 108, overflowY: 'auto' }}>
                {issues.slice(0, 20).map((r, i) => (
                  <div key={i} className="t-small" data-level={r.level}>
                    <span className="badge plain" style={{ color: r.level === 'fail' ? 'var(--danger)' : 'var(--warn)' }}>{r.level === 'fail' ? '失败' : '提醒'}</span>
                    {' '}{r.message}
                  </div>
                ))}
              </div>
            )}
            {fail > 0 && (
              <div data-testid="export-check-blocked" className="t-small" style={{ color: 'var(--danger)', marginTop: 6, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                存在 {fail} 项失败，修复后才能下载（正文格式可一键修复；书名/简介/标签等字段请到「检查」页签的发布资料面板修改）。
                <button className="sm" data-testid="export-fix-btn" disabled={fixBusy} onClick={() => void fixAndRecheck()}>{fixBusy ? '修复中…' : '一键修复并重新检查'}</button>
              </div>
            )}
            {fail === 0 && warn > 0 && (
              <label className="t-small row" style={{ gap: 6, marginTop: 6, alignItems: 'center' }}>
                <input type="checkbox" data-testid="export-warn-confirm" checked={confirmWarn} onChange={(e) => setConfirmWarn(e.target.checked)} />
                我已核对以上 {warn} 项提醒，仍要导出
              </label>
            )}
            {fail === 0 && warn === 0 && <p className="t-small" style={{ color: 'var(--ok)', margin: '6px 0 0' }}>发布格式检查通过。</p>}
            {msg && <p className="t-small" style={{ color: 'var(--ok)', margin: '6px 0 0' }}>{msg}</p>}
            {error && <p className="t-small" style={{ color: 'var(--danger)', margin: '6px 0 0' }}>{error}</p>}
          </div>
        )}

        {/* 正文预览 */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '20px 24px 56px' }}>
          {error && !check ? (
            <div className="error-msg">{error}</div>
          ) : !preview ? (
            <div className="col" style={{ alignItems: 'center', gap: 12, paddingTop: 60 }}>
              <Loading label="正在组装导出预览…" />
            </div>
          ) : (
            <div className="prose">
              <h1 style={{ fontSize: 'var(--fs-24)', fontWeight: 600, lineHeight: 1.4, margin: '0 0 var(--sp-4)' }}>
                {preview.title}
              </h1>
              {preview.inspiration && (
                <p className="muted" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 'var(--sp-4)', marginBottom: 'var(--sp-4)' }}>
                  灵感：{preview.inspiration}
                </p>
              )}
              {preview.chapters.length === 0 ? (
                <p className="muted">本书还没有已写正文（需状态为「已写 / 已审 / 已完成」的章节才能导出）。</p>
              ) : (
                preview.chapters.map((c) => (
                  <div key={c.title} style={{ marginBottom: 'var(--sp-5)' }}>
                    <h2 style={{ fontSize: 'var(--fs-18)', fontWeight: 600, margin: '0 0 var(--sp-3)' }}>
                      {c.title || '（未命名章节）'}
                    </h2>
                    {c.content.split(/\n/).filter((l) => l.trim().length > 0).map(renderLine)}
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* 底栏：下载 */}
        <div className="row" style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', justifyContent: 'flex-end', gap: 8 }}>
          <button className="sm" onClick={onClose}>取消</button>
          <button
            className="primary"
            disabled={downloadBusy !== null || !preview || preview.chapters.length === 0 || fail > 0 || (warn > 0 && !confirmWarn)}
            onClick={() => onDownload(format, { confirmWarnings: warn > 0 && confirmWarn })}
          >
            {downloadBusy === format ? '导出中…' : (
              <>
                <Download size={14} className="icon-gap" />下载 {format.toUpperCase()}
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
