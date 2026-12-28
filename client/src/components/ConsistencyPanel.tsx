// P3-1 迁移：一致性体检面板（DSH 写作台 suite_timeline/lore/relation/foreshadow/dialogue/arc/style 的 Studio 落点）
// 落点在既有「写作统计」页内（不新增导航）；只在点击按钮时跑（避免打开页面即触发 7 路全书分析）。
// 只读、零模型调用；展示每路的结论与原文证据（可跳转章节由调用方决定）。
import { useState } from 'react'
import { novelApi } from '../api'

export interface ConsistencyResultRow {
  key: string
  label: string
  ok: boolean
  report: string
  error?: string
}

interface ConsistencyIssueItem {
  id: string
  source: string
  level: string
  chapter: number | null
  chapterId?: number | null
  message: string
  quote?: string
  fixHint: string
}

const ISSUE_LEVEL_COLOR: Record<string, string> = { block: 'var(--danger)', warn: 'var(--warn)', info: 'var(--accent-bright)' }

const CHECKS: Array<{ key: string; label: string; run: (id: number) => Promise<{ report: string }> }> = [
  { key: 'timeline', label: '时间线一致性', run: (id) => novelApi.consistencyTimeline(id) },
  { key: 'lore', label: '设定一致性（异写/等级/交代）', run: (id) => novelApi.consistencyLore(id) },
  { key: 'relation', label: '人物关系（共现/态度/称谓）', run: (id) => novelApi.consistencyRelation(id) },
  { key: 'foreshadow', label: '伏笔（超期/无排期/重复）', run: (id) => novelApi.consistencyForeshadow(id) },
  { key: 'dialogue', label: '对白工程（归属/病理/指纹）', run: (id) => novelApi.consistencyDialogue(id) },
  { key: 'arc', label: '长程结构（三线/张力/在场）', run: (id) => novelApi.consistencyArc(id) },
  { key: 'style', label: '文风体检（二十维/偏离/收尾装置）', run: (id) => novelApi.consistencyStyle(id) }
]

export function ConsistencyPanel({ novelId, onJump }: { novelId: number; onJump?: (chapterId: number) => void }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<ConsistencyResultRow[] | null>(null)
  const [issues, setIssues] = useState<ConsistencyIssueItem[] | null>(null)

  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    try {
      const [settled, issuesRes] = await Promise.all([
        Promise.allSettled(CHECKS.map((c) => c.run(novelId))),
        novelApi.consistencyIssues(novelId).catch(() => null)
      ])
      setRows(
        CHECKS.map((c, i) => {
          const r = settled[i]
          if (r.status === 'fulfilled') return { key: c.key, label: c.label, ok: true, report: r.value.report }
          return { key: c.key, label: c.label, ok: false, report: '', error: String((r.reason as { message?: string })?.message ?? r.reason) }
        })
      )
      setIssues(issuesRes ? issuesRes.issues : null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <strong className="t3">一致性体检（确定性 · 零模型调用）</strong>
        <button className="btn" disabled={busy || novelId <= 0} onClick={() => void run()}>
          {busy ? '体检中…' : rows ? '重新体检' : '运行全书体检'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        只读扫描全书：时间线 / 设定 / 人物关系 / 伏笔 / 对白 / 长程结构 / 文风，结果只是线索，不改正文。
      </p>
      {!rows && !busy && <p className="muted t-small">点击「运行全书体检」开始（会读全书正文，大书可能需要一点时间）。</p>}
      {rows && (
        <div className="col" style={{ gap: 10, marginTop: 8 }}>
          {rows.map((r) => (
            <details key={r.key} className="panel" style={{ padding: 10 }}>
              <summary className="t-small" style={{ cursor: 'pointer' }}>
                {r.ok ? '✓' : '✗'} {r.label}
              </summary>
              {r.ok ? (
                <pre className="t-small" style={{ whiteSpace: 'pre-wrap', marginTop: 8, marginBottom: 0 }}>{r.report}</pre>
              ) : (
                <p className="t-small" style={{ color: 'var(--danger)', marginTop: 8, marginBottom: 0 }}>失败：{r.error}</p>
              )}
            </details>
          ))}
        </div>
      )}
      {issues && issues.length > 0 && (
        <div className="panel" style={{ marginTop: 10, padding: 10 }}>
          <strong className="t-small">可行动问题清单（{issues.length} 条）</strong>
          <div className="col" style={{ gap: 6, marginTop: 6 }}>
            {issues.slice(0, 12).map((it) => (
              <div key={it.id} className="panel" style={{ padding: '6px 8px' }}>
                <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                  <span className="badge" style={{ color: ISSUE_LEVEL_COLOR[it.level] ?? 'var(--accent-bright)' }}>{it.level}</span>
                  <span className="badge">{it.source}</span>
                  {it.chapter !== null && <span className="muted t-small">第 {it.chapter} 章</span>}
                </div>
                <div className="t-small" style={{ marginTop: 4 }}>{it.message}</div>
                {it.quote && <div className="muted" style={{ fontSize: 11, marginTop: 2, wordBreak: 'break-all' }}>原句：{it.quote}</div>}
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>改法：{it.fixHint}</div>
                {onJump && it.chapterId != null && (
                  <button className="sm" style={{ marginTop: 4 }} onClick={() => onJump(it.chapterId as number)}>
                    跳到第 {it.chapter} 章
                  </button>
                )}
              </div>
            ))}
            {issues.length > 12 && <p className="muted t-small">… 还有 {issues.length - 12} 条（在章节「检查」页签可看完整清单并让 AI 修）</p>}
          </div>
        </div>
      )}
    </div>
  )
}
