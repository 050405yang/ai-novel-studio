// D172：质量趋势面板（每章字数 vs 篇幅目标 / AI 味分 / 未处置审读 / 阻断；CSS 自绘零图表库）
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { reviewProposalApi } from '../api'

const LEN_LABEL: Record<string, { label: string; color: string }> = {
  ok: { label: '达标', color: 'var(--ok)' },
  low: { label: '偏短', color: 'var(--warn)' },
  high: { label: '偏长', color: 'var(--danger)' },
  empty: { label: '空章', color: 'var(--text-dim)' }
}

export function QualityTrendPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const navigate = useNavigate()
  const q = useQuery({ queryKey: ['quality-trend', novelId], queryFn: () => reviewProposalApi.qualityTrend(novelId), enabled: novelId > 0 })
  const data = q.data
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="quality-trend-panel">
      <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <strong className="t3">质量趋势（每章字数达标 / AI 味分 / 未处置审读）</strong>
        {data && (
          <span className="muted t-small">
            篇幅目标 {data.policy.target}（{data.policy.min}–{data.policy.max}）{data.policy.source === 'default' ? ' · 默认' : ''}
          </span>
        )}
      </div>
      {q.isLoading && <p className="muted t-small" style={{ marginTop: 8 }}>统计中…</p>}
      {q.isError && <p className="t-small" style={{ marginTop: 8, color: 'var(--danger)' }}>加载失败：{String(q.error)}</p>}
      {data && data.chapters.length === 0 && <p className="muted t-small" style={{ marginTop: 8 }}>还没有章节。到工作台「卷 / 章节规划」建卷与章节。</p>}
      {data && data.chapters.length > 0 && (
        <>
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            <span className="badge">已写 {data.summary.written}/{data.summary.total} 章</span>
            <span className="badge" style={{ color: data.summary.onTargetRate >= 80 ? 'var(--ok)' : 'var(--warn)' }}>达标率 {data.summary.onTargetRate}%</span>
            <span className="badge">均字数 {data.summary.avgWords}</span>
            <span className="badge">均 AI 味 {data.summary.avgAiScore ?? '—'}</span>
            <span className="badge" style={{ color: data.summary.openFindings > 0 ? 'var(--warn)' : 'var(--ok)' }}>未处置审读 {data.summary.openFindings}</span>
            <span className="badge" style={{ color: data.summary.openBlocking > 0 ? 'var(--danger)' : 'var(--ok)' }}>未裁决阻断 {data.summary.openBlocking}</span>
          </div>
          <div className="col" style={{ gap: 4, marginTop: 10 }}>
            {data.chapters.map((c) => {
              const meta = LEN_LABEL[c.lengthStatus] ?? LEN_LABEL.empty
              const pct = Math.min(100, Math.round((c.words / Math.max(1, c.max)) * 100))
              return (
                <div
                  key={c.chapterId}
                  className="row"
                  style={{ gap: 8, alignItems: 'center', cursor: 'pointer' }}
                  title={`点击打开第 ${c.chapterNo} 章`}
                  onClick={() => navigate(`/novels/${novelId}/chapters`)}
                >
                  <span className="muted t-small" style={{ width: 132, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    第{c.chapterNo}章 {c.title}
                  </span>
                  <div style={{ flex: 1, height: 10, background: 'color-mix(in srgb, var(--bg) 70%, transparent)', borderRadius: 5, overflow: 'hidden', border: '1px solid var(--border)' }}>
                    <div style={{ height: '100%', width: `${pct}%`, background: meta.color, borderRadius: 5 }} />
                  </div>
                  <span className="t-small" style={{ width: 160, textAlign: 'right', color: meta.color }}>
                    {c.words}/{c.target} · {meta.label}
                    {c.lengthStatus === 'low' ? `（差 ${c.min - c.words}）` : c.lengthStatus === 'high' ? `（多 ${c.words - c.max}）` : ''}
                  </span>
                  <span className="muted t-small" style={{ width: 88, textAlign: 'right' }}>AI 味 {c.aiScore ?? '—'}</span>
                  <span className="muted t-small" style={{ width: 96, textAlign: 'right' }}>
                    审读 {c.openFindings}{c.openBlocking > 0 ? `（阻断 ${c.openBlocking}）` : ''}
                  </span>
                </div>
              )
            })}
          </div>
          {data.byVolume.length > 0 && (
            <p className="muted t-small" style={{ marginTop: 8 }}>
              卷对比：{data.byVolume.map((v) => `${v.title} 均${v.avgWords}字/达标${v.onTargetRate}%`).join(' ｜ ')}
            </p>
          )}
        </>
      )}
    </div>
  )
}
