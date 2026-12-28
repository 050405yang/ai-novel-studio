// D172：影响分析面板（改契约/世界书/卷纲前先看会影响哪些已写章节/事实/伏笔）
import { useState } from 'react'
import { novelApi } from '../api'

interface ImpactData {
  ok: boolean
  change: string
  terms: string[]
  chapters: Array<{ chapter: number; title: string; terms: string[]; excerpt: string }>
  facts: Array<{ id: number; content: string; terms: string[] }>
  foreshadows: Array<{ id: number; content: string; terms: string[] }>
  proposals: Array<{ kind: string; target: string; suggestion: string }>
  requiresRetcon: boolean
  report: string
}

export function ImpactAnalysisPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [change, setChange] = useState('')
  const [keywords, setKeywords] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [data, setData] = useState<ImpactData | null>(null)

  const run = async (): Promise<void> => {
    if (busy || novelId <= 0 || !change.trim()) return
    setBusy(true); setError(null)
    try {
      const kws = keywords.split(/[，,、\s]+/).map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 20)
      const r = await novelApi.craftImpactAnalysis(novelId, { change: change.trim(), ...(kws.length ? { keywords: kws } : {}) })
      setData(r as unknown as ImpactData)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  return (
    <div className="panel" style={{ padding: 12 }} data-testid="impact-analysis-panel">
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <strong className="t-small">影响分析（改设定/契约/卷纲前先查影响面）</strong>
        <button className="btn" disabled={busy || novelId <= 0 || !change.trim()} onClick={() => void run()}>
          {busy ? '分析中…' : data ? '重新分析' : '分析影响'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        写清要改什么（如「把守灯人的灯改成必须用寿命点亮」）；自动匹配已写章节、事实与伏笔，并给出补丁/吃书补偿建议，避免前后矛盾。
      </p>
      <textarea
        className="sm"
        style={{ width: '100%', minHeight: 52, fontSize: 12, marginTop: 6 }}
        placeholder="变更描述（必填）"
        aria-label="影响分析变更描述"
        value={change}
        onChange={(e) => setChange(e.target.value)}
      />
      <input
        className="sm"
        style={{ width: '100%', marginTop: 4 }}
        placeholder="关键词（可选，逗号分隔；留空自动从变更描述与角色名提取）"
        aria-label="影响分析关键词"
        value={keywords}
        onChange={(e) => setKeywords(e.target.value)}
      />
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          <p className="muted t-small" style={{ margin: 0 }}>
            命中词：{data.terms.join('、') || '无'} · 受影响章节 {data.chapters.length} · 事实 {data.facts.length} · 伏笔 {data.foreshadows.length}
            {data.requiresRetcon ? ' · 需要吃书补偿' : ''}
          </p>
          {data.chapters.length > 0 && (
            <div className="col" style={{ gap: 3 }}>
              {data.chapters.slice(0, 8).map((c) => (
                <div key={c.chapter} className="t-small">
                  <span className="badge plain">第{c.chapter}章</span> {c.title} · 命中：{c.terms.join('、')}
                  <div className="muted" style={{ fontSize: 11 }}>…{c.excerpt}…</div>
                </div>
              ))}
            </div>
          )}
          {data.proposals.length > 0 && (
            <div className="col" style={{ gap: 2 }}>
              {data.proposals.slice(0, 6).map((p, i) => (
                <div key={i} className="muted t-small">建议[{p.kind}] {p.target}：{p.suggestion}</div>
              ))}
            </div>
          )}
          {data.report && (
            <details>
              <summary className="t-small muted">完整报告</summary>
              <pre className="t-small" style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0', maxHeight: 220, overflow: 'auto', background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>{data.report}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  )
}
