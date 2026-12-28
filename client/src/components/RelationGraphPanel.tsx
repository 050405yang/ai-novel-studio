// 专用人物关系图谱（P0 熔炼 + 关系可视化）：只读、确定性、零模型；inline SVG 不引入图库依赖。
// 学习参考：novel-character-map（交互图谱）、storygraph（关系网+势力/时间线）、
// Character-Relationship-Map（按阅读进度的剧透安全）、AI Novel Diagnosis Desk（带原文坐标）。
import { useState } from 'react'
import { novelApi } from '../api'

interface GraphNode {
  name: string
  mentions: number
  chapters: number
  firstChapter: number
  lastChapter: number
  density: number
  partners: number
  topPartner: string | null
  aliasCount: number
  appellationShift: number
  appellationLabel: string
}

interface GraphEdge {
  id: string
  a: string
  b: string
  chapters: number
  windows: number
  firstChapter: number
  lastChapter: number
  heat: number
  trendLabel: string
  strength: number
  labels: string[]
  attitude: { trust: number; affection: number; hostility: number; ambiguity: number; powerGap: number; tags: string[] } | null
  evidence: Array<{ chapter: number | null; text: string }>
}

interface GraphChain {
  nodes: string[]
  edgeIds: string[]
  weight: number
  label: string
}

interface GraphData {
  chapter: number
  totalChapters: number
  checkedChapters: number
  truncated: boolean
  message?: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  chains: GraphChain[]
}

function edgeColor(e: GraphEdge): string {
  if (!e.attitude) return 'var(--text-dim)'
  if (e.attitude.hostility >= 6 || e.attitude.tags.length > 0) return 'var(--danger)'
  if (e.attitude.affection >= 7 && e.attitude.trust >= 6) return 'var(--ok)'
  if (e.attitude.ambiguity >= 6) return 'var(--warn)'
  return 'var(--accent-bright)'
}

export function RelationGraphPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<GraphData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [until, setUntil] = useState<number | null>(null)

  const load = async (chapter?: number): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const r = await novelApi.relationGraph(novelId, chapter !== undefined ? { chapter } : {})
      setData(r)
      setUntil(chapter ?? r.totalChapters)
      if (selected && !r.nodes.some((n) => n.name === selected)) setSelected(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const nodes = data?.nodes ?? []
  const edges = data?.edges ?? []
  const focused = selected ? nodes.find((n) => n.name === selected) ?? null : null
  const incident = selected ? edges.filter((e) => e.a === selected || e.b === selected) : []
  const nodeNames = new Set(nodes.map((n) => n.name))
  const visibleEdges = edges.filter((e) => nodeNames.has(e.a) && nodeNames.has(e.b))
  const pos = new Map<string, { x: number; y: number }>()
  const cx = 260
  const cy = 175
  const radius = nodes.length <= 2 ? 95 : Math.min(145, 70 + nodes.length * 5)
  nodes.forEach((n, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, nodes.length)
    pos.set(n.name, { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) })
  })
  const maxChapters = Math.max(1, ...nodes.map((n) => n.chapters || 0))

  return (
    <div className="panel relation-graph-panel" style={{ marginTop: 14, padding: 16 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t3">人物关系图谱（确定性 · 零模型）</strong>
        <button className="sm" disabled={busy || novelId <= 0} onClick={() => void load(until ?? undefined)}>
          {busy ? '加载中…' : data ? '重新加载' : '加载关系图'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        从正文共现、配对态度（信任/亲近/敌意/模糊）与称谓漂移生成关系网与关系链；点击角色聚焦其关系，可限制「只看到第 N 章」避免剧透（首次会读全书已写正文，大书稍慢）。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <>
          <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
            <span className="muted t-small">已写 {data.totalChapters} 章 · 当前分析前 {data.chapter} 章</span>
            <input
              type="range"
              aria-label="看到第几章"
              min={1}
              max={Math.max(1, data.totalChapters)}
              value={until ?? data.chapter}
              disabled={busy}
              onChange={(e) => setUntil(Number(e.target.value))}
              style={{ width: 180 }}
            />
            <button className="sm" disabled={busy || until === null || until === data.chapter} onClick={() => void load(until ?? undefined)}>
              按进度重算
            </button>
            {data.truncated && <span className="badge" style={{ color: 'var(--warn)' }}>仅显示出场最多的角色</span>}
          </div>
          {data.message && <p className="muted t-small" style={{ marginTop: 8 }}>{data.message}</p>}
          {nodes.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 1.45fr) minmax(220px, 1fr)', gap: 14, marginTop: 10 }}>
              <div className="relation-canvas-wrap">
              <svg viewBox="0 0 520 350" role="img" aria-label="人物关系图" className="relation-svg">
                <defs>
                  <pattern id="relation-dots" width="16" height="16" patternUnits="userSpaceOnUse">
                    <circle cx="1.2" cy="1.2" r="1" fill="var(--border)" />
                  </pattern>
                  <radialGradient id="relation-bg" cx="50%" cy="42%" r="70%">
                    <stop offset="0%" stopColor="var(--accent-soft)" stopOpacity="0.5" />
                    <stop offset="100%" stopColor="var(--bg-card)" stopOpacity="1" />
                  </radialGradient>
                </defs>
                <rect width="520" height="350" rx="12" fill="url(#relation-bg)" />
                <rect width="520" height="350" rx="12" fill="url(#relation-dots)" />
                {visibleEdges.map((e) => {
                  const p1 = pos.get(e.a)
                  const p2 = pos.get(e.b)
                  if (!p1 || !p2) return null
                  const active = !selected || e.a === selected || e.b === selected
                  return (
                    <g key={e.id} opacity={active ? 1 : 0.12}>
                      <line
                        x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y}
                        stroke={edgeColor(e)}
                        strokeWidth={1 + Math.min(5, e.strength / 18)}
                        strokeLinecap="round"
                        strokeDasharray={e.trendLabel === '降温' || e.trendLabel === '后段无共现' ? '4 3' : undefined}
                      />
                      {selected && (e.a === selected || e.b === selected) && e.labels[0] && (
                        <text x={(p1.x + p2.x) / 2} y={(p1.y + p2.y) / 2 - 4} textAnchor="middle" fontSize={9} fill="var(--text-dim)">
                          {e.labels[0]}
                        </text>
                      )}
                    </g>
                  )
                })}
                {nodes.map((n) => {
                  const p = pos.get(n.name)!
                  const r = 11 + Math.min(11, (n.chapters / maxChapters) * 10)
                  const isSel = selected === n.name
                  const dim = selected !== null && !isSel && !incident.some((e) => (e.a === selected && e.b === n.name) || (e.b === selected && e.a === n.name))
                  return (
                    <g
                      key={n.name}
                      role="button"
                      tabIndex={0}
                      aria-label={`角色 ${n.name}`}
                      onClick={() => setSelected(isSel ? null : n.name)}
                      onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') setSelected(isSel ? null : n.name) }}
                      style={{ cursor: 'pointer' }}
                      opacity={dim ? 0.25 : 1}
                    >
                      {isSel && (
                        <circle cx={p.x} cy={p.y} r={r + 6} fill="none" stroke="var(--accent)" strokeWidth={1} opacity={0.45} />
                      )}
                      <circle
                        cx={p.x} cy={p.y} r={r}
                        fill={isSel ? 'var(--accent)' : 'var(--bg-elevated)'}
                        stroke={isSel ? 'var(--accent)' : n.appellationShift < -0.5 ? 'var(--warn)' : 'var(--accent-bright)'}
                        strokeWidth={isSel ? 3 : 1.5}
                      />
                      <text x={p.x} y={p.y + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill={isSel ? '#fff' : 'var(--text)'}>
                        {n.name.slice(0, 1)}
                      </text>
                      <text x={p.x} y={p.y + r + 13} textAnchor="middle" fontSize={11} fill="var(--text-dim)">
                        {n.name}
                      </text>
                    </g>
                  )
                })}
              </svg>
              <div className="relation-legend">
                <span><i style={{ background: 'var(--accent-bright)' }} />信任</span>
                <span><i style={{ background: 'var(--ok)' }} />亲近</span>
                <span><i style={{ background: 'var(--danger)' }} />敌对/张力</span>
                <span><i style={{ background: 'var(--warn)' }} />暧昧/疏远</span>
                <span className="muted">线宽=强度 · 虚线=降温</span>
              </div>
              </div>
              <div className="col" style={{ gap: 6 }}>
                <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
                  <span className="badge" style={{ color: 'var(--ok)' }}>亲近/信任</span>
                  <span className="badge" style={{ color: 'var(--danger)' }}>敌对/张力</span>
                  <span className="badge" style={{ color: 'var(--warn)' }}>暧昧/称谓变疏</span>
                  <span className="muted t-small">线粗=关系强度 · 虚线=降温/后段无共现</span>
                </div>
                {focused ? (
                  <div className="panel" style={{ padding: 8 }}>
                    <strong className="t-small">{focused.name}</strong>
                    <div className="muted t-small">出场 {focused.chapters} 章（第 {focused.firstChapter}–{focused.lastChapter} 章）· 提及 {focused.mentions} 次</div>
                    {focused.topPartner && <div className="muted t-small">最常同场：{focused.topPartner}</div>}
                    {focused.aliasCount > 0 && <div className="muted t-small">别名写法 {focused.aliasCount} 个</div>}
                    {focused.appellationLabel && <div className="t-small" style={{ color: 'var(--warn)' }}>{focused.appellationLabel}</div>}
                    <div className="col" style={{ gap: 4, marginTop: 6 }}>
                      {incident.length === 0 && <span className="muted t-small">暂无强关联对象</span>}
                      {incident.map((e) => {
                        const other = e.a === focused.name ? e.b : e.a
                        return (
                          <div key={e.id} className="t-small" style={{ borderTop: '1px solid var(--border)', paddingTop: 4 }}>
                            <strong>{other}</strong>：{e.labels.join('、')} · {e.chapters} 章/{e.windows} 窗
                            {e.attitude && <span className="muted"> · 信任 {e.attitude.trust} 亲近 {e.attitude.affection} 敌意 {e.attitude.hostility}</span>}
                            {e.evidence[0] && (
                              <div className="muted" style={{ fontSize: 11 }}>
                                {e.evidence[0].chapter ? `第 ${e.evidence[0].chapter} 章` : '原文'}：“{e.evidence[0].text}”
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="panel" style={{ padding: 8 }}>
                    <strong className="t-small">关系链（{data.chains.length}）</strong>
                    <div className="col" style={{ gap: 3, marginTop: 4 }}>
                      {data.chains.length === 0 && <span className="muted t-small">强关系不足，暂无关系链</span>}
                      {data.chains.slice(0, 8).map((c, i) => (
                        <div key={`${c.edgeIds.join('|')}-${i}`} className="t-small">· {c.label}（强度 {c.weight}）</div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="panel" style={{ padding: 8 }}>
                  <strong className="t-small">最强关系（{visibleEdges.length} 条）</strong>
                  <div className="col" style={{ gap: 3, marginTop: 4 }}>
                    {visibleEdges.slice(0, 8).map((e) => (
                      <div key={e.id} className="t-small">
                        <span style={{ color: edgeColor(e) }}>{e.a} × {e.b}</span>
                        <span className="muted"> · {e.labels.join('、')} · {e.chapters} 章</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
