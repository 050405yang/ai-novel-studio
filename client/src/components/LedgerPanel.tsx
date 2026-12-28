// P4-UI：账本扩展面板——统计页展示 ledger_entry（relation/arc/pledge/cognition/ladder）。
// 只读查看 + 显式「同步账本」（POST ledger/sync，幂等入账；不改正文）。
import { useState } from 'react'
import { novelApi } from '../api'

interface LedgerEntryRow {
  id: number
  novelId: number
  kind: string
  subject: string
  object: string
  key: string
  value: string
  chapter: number | null
  note: string
  status: string
  source: string
}

const KIND_LABEL: Record<string, string> = {
  relation: '关系',
  arc: '弧线',
  pledge: '承诺',
  cognition: '认知',
  ladder: '阶梯',
}

const KINDS = ['relation', 'arc', 'pledge', 'cognition', 'ladder']

export function LedgerPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [entries, setEntries] = useState<LedgerEntryRow[] | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [kind, setKind] = useState<string>('')
  const [error, setError] = useState<string | null>(null)
  const [reconBusy, setReconBusy] = useState(false)
  const [recon, setRecon] = useState<Awaited<ReturnType<typeof novelApi.ledgerReconcile>> | null>(null)

  const loadReconcile = async (): Promise<void> => {
    if (reconBusy || novelId <= 0) return
    setReconBusy(true)
    setError(null)
    try {
      setRecon(await novelApi.ledgerReconcile(novelId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setReconBusy(false)
    }
  }

  const load = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const r = await novelApi.consistencyLedger(novelId, kind || undefined)
      setEntries(r.entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const sync = async (): Promise<void> => {
    if (syncing || novelId <= 0) return
    setSyncing(true)
    setError(null)
    try {
      const r = await novelApi.consistencyLedgerSync(novelId)
      setSyncMsg(`已同步 ${r.total} 条（${r.byKind.map((k) => `${KIND_LABEL[k.kind] ?? k.kind} ${k.count}`).join(' / ')}）`)
      const after = await novelApi.consistencyLedger(novelId, kind || undefined)
      setEntries(after.entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSyncing(false)
    }
  }

  const counts = new Map<string, number>()
  for (const e of entries ?? []) counts.set(e.kind, (counts.get(e.kind) ?? 0) + 1)

  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t3">账本扩展（关系 / 弧线 / 承诺 / 认知 / 阶梯）</strong>
        <div className="row gap-2" style={{ alignItems: 'center' }}>
          <select
            className="sm"
            style={{ fontSize: 11, width: 80 }}
            value={kind}
            disabled={busy || syncing}
            aria-label="账本类别"
            onChange={(e) => setKind(e.target.value)}
          >
            <option value="">全部类别</option>
            {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
          <button className="sm" disabled={busy || syncing || novelId <= 0} onClick={() => void load()}>
            {busy ? '加载中…' : '查看账本'}
          </button>
          <button className="sm" disabled={busy || syncing || novelId <= 0} onClick={() => void sync()}>
            {syncing ? '入账中…' : '同步账本'}
          </button>
          <button className="sm" disabled={reconBusy || novelId <= 0} onClick={() => void loadReconcile()}>
            {reconBusy ? '对账中…' : '到期与对账'}
          </button>
        </div>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        显式入账把 P1–P4 确定性分析结果写入统一账本（幂等，不改正文）；「同步账本」会重算并清理失效旧条目。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {syncMsg && <p className="t-small" style={{ color: 'var(--ok)', marginTop: 6 }}>{syncMsg}</p>}
      {recon && (
        <div className="col" style={{ gap: 4, marginTop: 8 }}>
          <div className="t-small">到期提醒 {recon.counts.due} 条 / 对账建议 {recon.counts.reconcile} 条（第 {recon.currentChapter} 章）</div>
          {recon.due.slice(0, 6).map((d) => (
            <div key={`d-${d.ledger}-${d.id}`} className="t-small" style={{ color: 'var(--warn)' }}>
              · [{d.ledger}#{d.id}] 第 {d.dueChapter ?? '?'} 章{d.overdueBy > 0 ? `（逾期 ${d.overdueBy} 章）` : ''}：{d.content.slice(0, 50)}
            </div>
          ))}
          {recon.reconcile.slice(0, 6).map((r) => (
            <div key={`r-${r.ledger}-${r.id}-${r.action}`} className="muted t-small">· [{r.ledger}#{r.id}] {r.action}：{r.detail}</div>
          ))}
        </div>
      )}
      {entries && entries.length === 0 && <p className="muted t-small" style={{ marginTop: 6 }}>账本为空——先点「同步账本」入账。</p>}
      {entries && entries.length > 0 && (
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
            {KINDS.filter((k) => counts.has(k)).map((k) => (
              <span key={k} className="badge">{KIND_LABEL[k]} {counts.get(k)}</span>
            ))}
          </div>
          {entries.slice(0, 30).map((e) => (
            <div key={e.id} className="panel" style={{ padding: '6px 8px' }}>
              <div className="row" style={{ gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="badge" style={{ color: 'var(--accent-bright)' }}>{KIND_LABEL[e.kind] ?? e.kind}</span>
                {e.subject && <span className="t-small">{e.subject}{e.object ? ` × ${e.object}` : ''}</span>}
                {e.chapter !== null && <span className="muted t-small">第 {e.chapter} 章</span>}
                {e.status && <span className="muted t-small">· {e.status}</span>}
              </div>
              {e.value && <div className="t-small" style={{ marginTop: 3 }}>{e.value}</div>}
              {e.note && <div className="muted t-small" style={{ marginTop: 2 }}>{e.note}</div>}
            </div>
          ))}
          {entries.length > 30 && <p className="muted t-small" style={{ margin: 0 }}>… 还有 {entries.length - 30} 条（按类别筛选可缩小范围）</p>}
        </div>
      )}
    </div>
  )
}
