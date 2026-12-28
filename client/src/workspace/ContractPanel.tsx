import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { bookCoreApi, type ContractPartData } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'

const STATE_LABEL: Record<string, string> = { confirmed: '已确认', tentative: '暂定', blank: '留白' }

function PartEditor({ novelId, part, onSaved }: {
  novelId: number
  part: ContractPartData
  onSaved: () => void
}): React.JSX.Element {
  const { toast } = useToast()
  const [body, setBody] = useState(part.body)
  const [state, setState] = useState(part.state)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { setBody(part.body); setState(part.state) }, [part.body, part.state, part.version])
  const dirty = body !== part.body || state !== part.state
  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await bookCoreApi.saveContract(novelId, part.key, { body, state })
      toast('ok', `「${part.label}」已保存`)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="panel" style={{ background: 'var(--bg-card)' }}>
      <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 6 }}>
          <strong>{part.label}</strong>
          <span className="badge">{STATE_LABEL[part.state]}</span>
          {part.version > 0 && <span className="muted t-small">v{part.version} · {part.updatedAt}</span>}
        </div>
        <div className="row" style={{ gap: 4 }}>
          {(['confirmed', 'tentative', 'blank'] as const).map((st) => (
            <button
              key={st}
              className={`sm${state === st ? ' primary' : ''}`}
              onClick={() => {
                setState(st)
                if (st === 'blank') setBody('')
              }}
            >
              {STATE_LABEL[st]}
            </button>
          ))}
          <button className="sm primary" disabled={busy || !dirty} onClick={() => void save()}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
      <textarea
        style={{ width: '100%', minHeight: 76, marginTop: 8, background: 'var(--bg-panel)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 8, padding: 8, fontFamily: 'inherit' }}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder="留白也是合法状态；需要时再补。"
      />
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 4 }}>{error}</p>}
    </div>
  )
}

export function ContractPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const contracts = useQuery({ queryKey: ['contracts', novelId], queryFn: () => bookCoreApi.contracts(novelId) })
  const policy = useQuery({ queryKey: ['length-policy', novelId], queryFn: () => bookCoreApi.lengthPolicy(novelId) })
  const [lp, setLp] = useState({ target: 2000, min: 1800, max: 3200 })
  const [lpHydrated, setLpHydrated] = useState(false)
  const [lpBusy, setLpBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!lpHydrated && policy.data) {
      setLp({ target: policy.data.policy.target, min: policy.data.policy.min, max: policy.data.policy.max })
      setLpHydrated(true)
    }
  }, [policy.data, lpHydrated])
  const inval = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['contracts', novelId] })
    void queryClient.invalidateQueries({ queryKey: ['novel', novelId] })
  }
  const savePolicy = async (): Promise<void> => {
    if (lpBusy) return
    setLpBusy(true)
    setError(null)
    try {
      await bookCoreApi.saveLengthPolicy(novelId, lp)
      toast('ok', '篇幅设定已保存')
      void queryClient.invalidateQueries({ queryKey: ['length-policy', novelId] })
      void queryClient.invalidateQueries({ queryKey: ['novel', novelId] })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLpBusy(false)
    }
  }
  const r = contracts.data?.readiness
  return (
    <div className="col">
      {error && <ErrorMsg error={error} />}
      <div className="panel">
        <div className="row justify-between">
          <h2>作品契约 · 书核六部</h2>
          {r && (
            <span className="badge" style={{ color: r.ready ? 'var(--ok)' : undefined }}>
              设计就绪度 {r.pct}% · 已确认 {r.confirmed}/{r.total} · 暂定 {r.tentative} · 留白 {r.blank}
            </span>
          )}
        </div>
        {r && (
          <div className="progress" style={{ marginTop: 8 }}>
            <div style={{ width: `${r.pct}%` }} />
          </div>
        )}
        <p className="muted t-small" style={{ marginTop: 6 }}>
          六部契约均可手编；留白合法，不算错误。已确认达到 4 部即视为设计就绪。
        </p>
        {contracts.isLoading && <p className="muted t-small">加载中…</p>}
        <div className="col" style={{ gap: 10, marginTop: 10 }}>
          {contracts.data?.parts.map((p) => (
            <PartEditor key={p.key} novelId={novelId} part={p} onSaved={inval} />
          ))}
        </div>
      </div>

      <div className="panel">
        <h2>章节篇幅设定</h2>
        <p className="muted t-small">默认目标 2000 / 下限 1800 / 上限 3200 字（汉字数口径）；可按书覆写，主检查与生成提示词共用。</p>
        <div className="row" style={{ gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
          <label className="t-small">目标字数
            <input type="number" min={1} value={lp.target} onChange={(e) => setLp({ ...lp, target: Number(e.target.value) })} style={{ width: 110, marginLeft: 6 }} />
          </label>
          <label className="t-small">下限
            <input type="number" min={1} value={lp.min} onChange={(e) => setLp({ ...lp, min: Number(e.target.value) })} style={{ width: 110, marginLeft: 6 }} />
          </label>
          <label className="t-small">上限
            <input type="number" min={1} value={lp.max} onChange={(e) => setLp({ ...lp, max: Number(e.target.value) })} style={{ width: 110, marginLeft: 6 }} />
          </label>
          <button className="sm primary" disabled={lpBusy} onClick={() => void savePolicy()}>{lpBusy ? '保存中…' : '保存篇幅设定'}</button>
          <button className="sm" onClick={() => setLp({ target: 2000, min: 1800, max: 3200 })}>恢复默认值</button>
        </div>
        {policy.data && policy.data.policy.warnings.length > 0 && (
          <p className="t-small" style={{ color: 'var(--warn)', marginTop: 6 }}>{policy.data.policy.warnings.join('；')}</p>
        )}
      </div>
    </div>
  )
}
