import { useState } from 'react'
import { polishApi, type FidelityReportData } from '../../api'
import { useToast } from '../../components/toastGlobal'
import type { ReviewWriteback } from './hooks/useReviewWriteback'

const BATCHES: Array<{ key: string; label: string }> = [
  { key: 'expression', label: '表达清理（套话/AI腔词）' },
  { key: 'rhythm', label: '节奏重塑（长句/标点规范）' },
  { key: 'platform', label: '平台格式（全角标点/段落/引号）' }
]

// 战役三（D169）：润色三批 + 确定性窄规则（先跑确定性，预览 diff 再应用写正文与版本）
type Props = { novelId: number; chapterId: number | null; writeback?: ReviewWriteback }

export function PolishPanel(props: Props): React.JSX.Element | null {
  return <ChapterPolish key={`${props.novelId}/${props.chapterId}`} {...props} />
}

function ChapterPolish({ novelId, chapterId, writeback }: Props): React.JSX.Element | null {
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>(['expression', 'rhythm', 'platform'])
  const [pending, setBusy] = useState(false)
  const busy = pending || !!writeback?.busy
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<{
    before: string; after: string; changed: boolean
    changes: Array<{ batch: string; rule: string; from: string; to: string }>
    diff: { lines: Array<{ type: string; text: string }>; added: number; removed: number }
    fidelity?: FidelityReportData
    platform?: { key: string; name: string; status: string; note: string; ruleNotice: string }
  } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  if (chapterId == null) return null

  const toggle = (key: string): void => {
    setPreview(null); setMsg(null); setError(null)
    setSelected((s) => (s.includes(key) ? s.filter((x) => x !== key) : [...s, key]))
  }
  const runPreview = async (): Promise<void> => {
    if (busy || selected.length === 0) return
    setBusy(true); setError(null); setMsg(null); setPreview(null)
    try {
      const before = writeback?.readBase()
      const r = await polishApi.preview(novelId, chapterId, selected)
      if (writeback && (before !== r.before || writeback.readBase() !== before)) {
        throw Error('预览与当前正文不符，请核对已保存的版本后再预览')
      }
      setPreview(r)
      setMsg(r.changed ? `预览完成：${r.changes.length} 处改动（+${r.diff.added}/-${r.diff.removed}）` : '没有可应用的确定性改动')
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const apply = async (): Promise<void> => {
    if (busy || !preview?.changed) return
    setBusy(true); setError(null)
    try {
      const applyPreview = () => polishApi.apply(novelId, chapterId, {
        batches: selected, expectedContent: preview.before, expectedAfter: preview.after
      })
      const { result: r, state } = writeback
        ? await writeback.write(preview.before, applyPreview)
        : { result: await applyPreview(), state: 'standalone' }
      setPreview(null)
      if (state === 'detached') return
      if (state === 'preserved') {
        setMsg(null)
        setError('修订已写入，编辑器保留了本地正文，请核对两个版本。')
        return
      }
      if (r.changed) {
        toast('ok', `润色已应用（${r.wordCount} 字），已生成润色前快照版本`)
        setMsg(`已应用并写入正文（${r.wordCount} 字），已保留润色前版本`)
      } else {
        setMsg('正文没有变化，无需应用')
      }
    } catch (err) {
      setMsg(null); setPreview(null)
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  return (
    <div className="panel" style={{ marginTop: 10, background: 'var(--bg-card)' }}>
      <div className="row justify-between">
        <strong>润色三批（确定性窄规则 + diff 预览）</strong>
        <button className="sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '打开润色'}</button>
      </div>
      {open && (
        <div style={{ marginTop: 8 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            {BATCHES.map((b) => (
              <label key={b.key} className="t-small row" style={{ gap: 4, alignItems: 'center' }}>
                <input type="checkbox" disabled={busy} checked={selected.includes(b.key)} onChange={() => toggle(b.key)} />
                {b.label}
              </label>
            ))}
            <button className="sm primary" disabled={busy || selected.length === 0} onClick={() => void runPreview()}>{busy ? '处理中…' : '预览润色 diff'}</button>
          </div>
          <p className="muted t-small" style={{ margin: '6px 0 0' }}>
            平台格式批按「发布资料」中选定的目标平台执行（当前：{preview?.platform?.name ?? '未选平台/通用规则'}）；规则为参考值，发布前请按平台后台核对。
          </p>
          {error && <p role="alert" className="t-small" style={{ color: 'var(--danger)' }}>{error}</p>}
          {msg && <p className="t-small" style={{ color: 'var(--ok)' }}>{msg}</p>}
          {preview && preview.changed && (
            <div style={{ marginTop: 8 }}>
              {preview.fidelity && (
                <p className="t-small" style={{ marginTop: 4, color: preview.fidelity.ok ? 'var(--ok)' : 'var(--warn)' }}>
                  保真核对：{preview.fidelity.ok
                    ? `通过（专名 ${preview.fidelity.checkedNames} 个、引号/数字均未改）`
                    : `有风险：丢失专名 ${preview.fidelity.missingNames.join('、') || '无'}；引号缺失 ${preview.fidelity.missingQuotes.length}；数字变化 ${preview.fidelity.changedNumbers.length}`}
                </p>
              )}
              {preview.platform && (
                <p className="t-small" data-testid="polish-platform-note" style={{ marginTop: 4 }}>
                  平台差异项：<span className="badge plain">{preview.platform.name}</span>{' '}
                  {preview.changes.filter((c) => c.batch === 'platform').length} 处格式改动（引号/省略号/段间距/禁用字符）；{preview.platform.ruleNotice}
                </p>
              )}
              <div className="row justify-between" style={{ alignItems: 'center' }}>
                <span className="t-small muted">改动 {preview.changes.length} 处（示例前 8 条）</span>
                <button className="sm primary" disabled={busy} onClick={() => void apply()}>应用润色（写正文 + 建版本）</button>
              </div>
              <div className="col" style={{ gap: 2, marginTop: 4 }}>
                {preview.changes.slice(0, 8).map((c, i) => (
                  <div key={i} className="t-small">
                    <span className="badge plain">{c.rule}</span> <span style={{ color: 'var(--danger)' }}>{c.from.slice(0, 24)}</span> → <span style={{ color: 'var(--ok)' }}>{c.to.slice(0, 24) || '（删除）'}</span>
                  </div>
                ))}
              </div>
              <div className="t-small" style={{ marginTop: 6, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap', background: 'var(--bg-panel)', padding: 6, borderRadius: 6 }}>
                {preview.diff.lines.slice(0, 160).map((l, i) => (
                  <div key={i} style={{ color: l.type === 'add' ? 'var(--ok)' : l.type === 'del' ? 'var(--danger)' : 'var(--text-dim)' }}>
                    {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}{l.text.length > 1000 ? l.text.slice(0, 1000) + '…' : l.text}
                  </div>
                ))}
                {preview.diff.lines.length > 160 && <p>仅显示前 160 行，请核对改动总数。</p>}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
