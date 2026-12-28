import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { campaign7Api } from '../api'
import { ErrorMsg } from './ErrorMsg'

interface BriefField { key: string; label: string; value: string; status: string; confirmed: boolean }
interface BriefData { fields: BriefField[]; readiness: { authorLocked: number; aiSuggested: number; blank: number; total: number; pct: number; ready: boolean } }
interface PromiseRow { id: number; chapterNo: number; content: string; status: string; evidenceQuote: string; milestone: number | null }
interface PromiseData { promises: PromiseRow[] }
const STATUS_LABEL: Record<string, string> = { author_locked: '作者已确认', ai_suggested: 'AI 建议·待确认', blank: '未填写', planned: '计划', fulfilled: '已兑现', missed: '未兑现' }

export function BookBriefPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const qc = useQueryClient()
  const brief = useQuery({ queryKey: ['brief', novelId], queryFn: () => campaign7Api.brief(novelId), enabled: novelId > 0 })
  const promises = useQuery({ queryKey: ['first30-promises', novelId], queryFn: () => campaign7Api.promises(novelId), enabled: novelId > 0 })
  const data = brief.data as unknown as BriefData | undefined
  const pdata = promises.data as unknown as PromiseData | undefined
  const [values, setValues] = useState<Record<string, string>>({})
  const [rows, setRows] = useState<Array<{ chapterNo: number; content: string; status: string; evidenceQuote: string }>>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    if (!data) return
    const next: Record<string, string> = {}
    for (const f of data.fields) next[f.key] = f.value
    setValues(next)
  }, [data])
  useEffect(() => {
    if (!pdata) return
    setRows(pdata.promises.map((p) => ({ chapterNo: p.chapterNo, content: p.content, status: p.status, evidenceQuote: p.evidenceQuote })))
  }, [pdata])
  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: ['brief', novelId] })
    await qc.invalidateQueries({ queryKey: ['first30-promises', novelId] })
  }
  const saveBrief = async (): Promise<void> => {
    if (busy || !data) return
    setBusy(true); setErr(null)
    try {
      const fields = data.fields.map((f) => ({ key: f.key, value: values[f.key] ?? '' })).filter((f) => f.value.trim() !== f.value || f.value !== (data.fields.find((x) => x.key === f.key)?.value ?? ''))
      await campaign7Api.saveBrief(novelId, { source: 'author', fields: fields.length ? fields : data.fields.map((f) => ({ key: f.key, value: values[f.key] ?? '' })) })
      await refresh()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const confirm = async (key: string): Promise<void> => {
    if (busy) return
    setBusy(true); setErr(null)
    try {
      if ((values[key] ?? '').trim() !== (data?.fields.find((f) => f.key === key)?.value ?? '')) {
        await campaign7Api.saveBrief(novelId, { source: 'author', fields: [{ key, value: values[key] ?? '' }] })
      }
      await campaign7Api.confirmBrief(novelId, key)
      await refresh()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const addPromise = (): void => {
    const nextNo = [3, 10, 30].find((n) => !rows.some((r) => r.chapterNo === n)) ?? (rows.length ? Math.max(...rows.map((r) => r.chapterNo)) + 1 : 3)
    if (nextNo > 30) return
    setRows([...rows, { chapterNo: nextNo, content: '', status: 'planned', evidenceQuote: '' }])
  }
  const savePromises = async (): Promise<void> => {
    if (busy) return
    setBusy(true); setErr(null)
    try {
      await campaign7Api.savePromises(novelId, { promises: rows.filter((r) => r.content.trim()) })
      await refresh()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="book-brief-panel">
      <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <strong className="t3">开书 brief（作者确认 / AI 建议）</strong>
        {data && <span className="badge">已确认 {data.readiness.authorLocked}/{data.readiness.total} · AI 建议 {data.readiness.aiSuggested} · 空 {data.readiness.blank}</span>}
      </div>
      {err && <ErrorMsg error={err} />}
      {data && (
        <>
          <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            {data.fields.map((f) => (
              <span key={f.key} className="badge" style={{ color: f.status === 'author_locked' ? 'var(--ok)' : f.status === 'ai_suggested' ? 'var(--warn)' : 'var(--text-dim)' }}>
                {f.label}：{STATUS_LABEL[f.status] ?? f.status}
              </span>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 8, marginTop: 8 }}>
            {data.fields.map((f) => (
              <label key={f.key} className="t-small" style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span>{f.label} <span className="muted">（{STATUS_LABEL[f.status] ?? f.status}）</span></span>
                <textarea aria-label={`brief-${f.key}`} data-testid={`brief-${f.key}`} rows={f.key === 'ai_assumptions' || f.key === 'first30_promise' ? 2 : 1} value={values[f.key] ?? ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                {f.status === 'ai_suggested' && (
                  <button className="sm" disabled={busy} onClick={() => void confirm(f.key)}>确认采用</button>
                )}
              </label>
            ))}
          </div>
          <div className="row" style={{ gap: 6, marginTop: 8 }}>
            <button className="sm primary" disabled={busy} data-testid="brief-save" onClick={() => void saveBrief()}>{busy ? '保存中…' : '保存 brief（标作者确认）'}</button>
          </div>
        </>
      )}

      <div style={{ marginTop: 14 }} data-testid="first30-promises">
        <div className="row justify-between" style={{ gap: 8 }}>
          <strong className="t-small">第 3 / 10 / 30 章兑现契约</strong>
          <div className="row" style={{ gap: 6 }}>
            <button className="sm" onClick={addPromise}>加一条承诺</button>
            <button className="sm primary" disabled={busy} onClick={() => void savePromises()}>保存承诺</button>
          </div>
        </div>
        {rows.length === 0 && <p className="muted t-small">还没有承诺——可先定第 3/10/30 章要兑现的可验证事件。</p>}
        {rows.map((r, i) => (
          <div key={`${r.chapterNo}-${i}`} className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
            <input aria-label="承诺章节" type="number" min={1} max={30} value={r.chapterNo} style={{ width: 72 }} onChange={(e) => { const next = [...rows]; next[i] = { ...r, chapterNo: Number(e.target.value) }; setRows(next) }} />
            {r.chapterNo === 3 || r.chapterNo === 10 || r.chapterNo === 30 ? <span className="badge">里程碑</span> : null}
            <input aria-label="承诺内容" placeholder="可验证的承诺内容" style={{ flex: 1, minWidth: 160 }} value={r.content} onChange={(e) => { const next = [...rows]; next[i] = { ...r, content: e.target.value }; setRows(next) }} />
            <select aria-label="承诺状态" value={r.status} onChange={(e) => { const next = [...rows]; next[i] = { ...r, status: e.target.value }; setRows(next) }}>
              <option value="planned">计划</option><option value="fulfilled">已兑现</option><option value="missed">未兑现</option>
            </select>
            <input aria-label="兑现证据" placeholder="已兑现需逐字证据" style={{ flex: 1, minWidth: 140 }} value={r.evidenceQuote} onChange={(e) => { const next = [...rows]; next[i] = { ...r, evidenceQuote: e.target.value }; setRows(next) }} />
            <button className="sm" onClick={() => setRows(rows.filter((_, idx) => idx !== i))}>删</button>
          </div>
        ))}
      </div>
    </div>
  )
}
