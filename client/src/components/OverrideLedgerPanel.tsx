// D172：覆盖账本面板（作者保留阻断项自动入账；显示基准值/覆盖值/来源级别/理由）
import { useQuery } from '@tanstack/react-query'
import { reviewProposalApi } from '../api'

const LEVEL_LABEL: Record<string, string> = { author: '作者', editor: '编辑', system: '系统' }

export function OverrideLedgerPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const q = useQuery({ queryKey: ['override-ledger', novelId], queryFn: () => reviewProposalApi.overrideLedger(novelId), enabled: novelId > 0 })
  const data = q.data
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="override-ledger-panel">
      <strong className="t3">覆盖账本（作者保留/覆盖确定性判定）</strong>
      <p className="muted t-small" style={{ marginTop: 4 }}>
        作者在审读里点「作者保留」时会自动入账（基准值=问题说明，覆盖值=保留理由，来源级别=作者）；供回看与复盘，不改写正文。
      </p>
      {q.isLoading && <p className="muted t-small" style={{ marginTop: 8 }}>加载中…</p>}
      {q.isError && <p className="t-small" style={{ marginTop: 8, color: 'var(--danger)' }}>加载失败：{String(q.error)}</p>}
      {data && data.rows.length === 0 && <p className="muted t-small" style={{ marginTop: 8 }}>还没有覆盖记录。到写作统计下方「审读发现项」里对某条发现项选「作者保留」并填理由即可入账。</p>}
      {data && data.rows.length > 0 && (
        <div className="col" style={{ gap: 4, marginTop: 8 }}>
          {data.rows.slice(0, 40).map((r) => (
            <div key={r.id} className="row" style={{ gap: 6, alignItems: 'baseline', flexWrap: 'wrap' }}>
              <span className="badge plain">{LEVEL_LABEL[r.sourceLevel] ?? r.sourceLevel}</span>
              <span className="t-small" style={{ fontWeight: 600 }}>{r.field}</span>
              {r.chapterId != null && <span className="muted t-small">章 #{r.chapterId}</span>}
              <span className="muted t-small">基准：{r.baseValue.slice(0, 40)}{r.baseValue.length > 40 ? '…' : ''}</span>
              <span className="t-small" style={{ color: 'var(--warn)' }}>覆盖为：{r.overrideValue.slice(0, 40)}</span>
              <span className="muted t-small">{r.createdAt}</span>
            </div>
          ))}
          {data.rows.length > 40 && <p className="muted t-small">… 共 {data.rows.length} 条（显示最新 40 条）</p>}
        </div>
      )}
    </div>
  )
}
