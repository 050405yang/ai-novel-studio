// P6-UI：创作辅助面板——场景推演 + 事件规划（确定性 · 零模型 · 只读）
// 落点在书内工作台步骤导航「创作辅助」（不新增顶层导航）；点击才跑，避免打开页面即触发全书扫描。
// 场景推演：按章节切场，给每场出场人物/对话/冲突/转折信号与静场/偏长等诊断；
// 事件规划：把 timeline_event + 时间线承诺期限汇成事件链，给缺时间/缺章/空窗/逾期与下章建议。
import { useState } from 'react'
import { novelApi } from '../api'
import { BookSkillsPanel } from './BookSkillsPanel'
import { KnowledgePanel } from './KnowledgePanel'
import { ImpactAnalysisPanel } from './ImpactAnalysisPanel'

export interface SceneSimData {
  ok: boolean
  scenes: Array<{
    index: number
    chapter: number
    sceneInChapter: number
    title: string
    startOffset: number
    endOffset: number
    text: string
    wordCount: number
    timeHint: string | null
    boundaryBy: string
    cast: string[]
    hasDialogue: boolean
    hasConflict: boolean
    hasTurn: boolean
  }>
  byChapter: Array<{ chapter: number; scenes: number; words: number }>
  problems: Array<{ code: string; level: string; chapter: number | null; scene: number | null; detail: string }>
  report: string
}

export interface EventPlanData {
  ok: boolean
  events: Array<{ id: string; kind: string; chapter: number | null; text: string; timeRef: string | null; status: string }>
  problems: Array<{ code: string; level: string; chapter: number | null; detail: string }>
  suggestions: string[]
  report: string
}

const LEVEL_COLOR: Record<string, string> = { warn: 'var(--warn)', info: 'var(--accent-bright)' }

function SceneSimBlock({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [chapter, setChapter] = useState('')
  const [data, setData] = useState<SceneSimData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const ch = chapter.trim() === '' ? undefined : Number(chapter)
      const r = await novelApi.craftSceneSim(novelId, ch !== undefined && Number.isFinite(ch) && ch > 0 ? ch : undefined)
      setData(r)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <strong className="t-small">场景推演</strong>
        <div className="row gap-2" style={{ alignItems: 'center' }}>
          <input
            className="sm"
            style={{ width: 72, fontSize: 12 }}
            placeholder="章号(可选)"
            value={chapter}
            onChange={(e) => setChapter(e.target.value)}
            aria-label="场景推演章号"
          />
          <button className="btn" disabled={busy || novelId <= 0} onClick={() => void run()}>
            {busy ? '推演中…' : data ? '重新推演' : '运行场景推演'}
          </button>
        </div>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        按时间/地点转场把章节正文切成场景 beat，标出每场人物与冲突/转折信号，并诊断静场、过长、过短、无转折。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <p className="muted t-small" style={{ margin: 0 }}>
            共 {data.scenes.length} 场 · {data.byChapter.length} 章
            {data.problems.length > 0 ? ` · ${data.problems.length} 条诊断` : ' · 无诊断'}
          </p>
          {data.problems.length > 0 && (
            <div className="col" style={{ gap: 4 }}>
              {data.problems.slice(0, 20).map((p, i) => (
                <div key={`${p.code}-${i}`} className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                  <span className="badge" style={{ color: LEVEL_COLOR[p.level] ?? 'var(--accent-bright)' }}>{p.level}</span>
                  <span className="t-small" style={{ flex: 1 }}>{p.detail}</span>
                </div>
              ))}
              {data.problems.length > 20 && <p className="muted t-small" style={{ margin: 0 }}>… 还有 {data.problems.length - 20} 条</p>}
            </div>
          )}
          <div className="col" style={{ gap: 6 }}>
            {data.scenes.slice(0, 12).map((s) => (
              <details key={s.index} className="panel" style={{ padding: '6px 8px' }}>
                <summary className="t-small" style={{ cursor: 'pointer' }}>
                  第 {s.chapter} 章 · 第 {s.sceneInChapter} 场 · {s.wordCount} 字
                  {s.timeHint ? ` · ${s.timeHint}` : ''}
                </summary>
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
                  {s.cast.length > 0 && <span className="badge">人物：{s.cast.join('、')}</span>}
                  {s.hasDialogue && <span className="badge">有对话</span>}
                  {s.hasConflict && <span className="badge">有冲突</span>}
                  {s.hasTurn && <span className="badge">有转折</span>}
                </div>
                <div className="muted t-small" style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{s.text.slice(0, 160)}</div>
              </details>
            ))}
            {data.scenes.length > 12 && <p className="muted t-small" style={{ margin: 0 }}>… 还有 {data.scenes.length - 12} 场（按章号筛选可只看一章）</p>}
          </div>
        </div>
      )}
    </div>
  )
}

function EventPlanBlock({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<EventPlanData | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      setData(await novelApi.craftEventPlan(novelId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <strong className="t-small">事件规划</strong>
        <button className="btn" disabled={busy || novelId <= 0} onClick={() => void run()}>
          {busy ? '规划中…' : data ? '重新规划' : '运行事件规划'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        把事件表与时间线承诺期限汇成事件链，诊断缺时间/缺章/空窗/期限已过，并给出下章可处理的承诺建议。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <p className="muted t-small" style={{ margin: 0 }}>
            共 {data.events.length} 条事件（时间线 {data.events.filter((e) => e.kind === 'timeline').length} / 承诺 {data.events.filter((e) => e.kind === 'pledge').length}）
            {data.problems.length > 0 ? ` · ${data.problems.length} 条诊断` : ''}
          </p>
          {data.suggestions.length > 0 && (
            <div className="panel" style={{ padding: 8, background: 'var(--bg-panel)' }}>
              <strong className="t-small">下章建议</strong>
              <div className="col" style={{ gap: 4, marginTop: 4 }}>
                {data.suggestions.slice(0, 8).map((s, i) => (
                  <div key={i} className="t-small">{s}</div>
                ))}
              </div>
            </div>
          )}
          {data.problems.length > 0 && (
            <div className="col" style={{ gap: 4 }}>
              {data.problems.slice(0, 20).map((p, i) => (
                <div key={`${p.code}-${i}`} className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                  <span className="badge" style={{ color: LEVEL_COLOR[p.level] ?? 'var(--accent-bright)' }}>{p.level}</span>
                  <span className="t-small" style={{ flex: 1 }}>{p.detail}</span>
                </div>
              ))}
            </div>
          )}
          {data.events.length > 0 && (
            <div className="col" style={{ gap: 4 }}>
              {data.events.slice(0, 16).map((e) => (
                <div key={e.id} className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                  <span className="badge">{e.kind === 'pledge' ? '承诺' : '事件'}</span>
                  {e.chapter !== null && <span className="muted t-small">第 {e.chapter} 章</span>}
                  <span className="t-small" style={{ flex: 1 }}>{e.text.slice(0, 80)}</span>
                  {e.timeRef && <span className="muted t-small">{e.timeRef}</span>}
                </div>
              ))}
              {data.events.length > 16 && <p className="muted t-small" style={{ margin: 0 }}>… 还有 {data.events.length - 16} 条</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function PacingBlock({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<null | {
    volumeTitle: string
    acceptance: 'pass' | 'block'
    targetChapters: number
    peak: number
    avgTension: number
    curve: Array<{ chapter: number; tension: number; payoff: boolean }>
    problems: Array<{ code: string; level: string; detail: string }>
    warnings: Array<{ code: string; detail: string }>
    actual: { mae: number; note: string } | null
    report: string
  }>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      setData(await novelApi.craftPacing(novelId))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <strong className="t-small">节拍板校验（节奏 / 爽点）</strong>
        <button className="btn" disabled={busy || novelId <= 0} onClick={() => void run()}>
          {busy ? '校验中…' : data ? '重新校验' : '运行节拍板校验'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        校验卷内节拍覆盖（断档/漏挂/无收束）、张力曲线（缺峰/开篇顶格/收尾不落/平坦/爽点空窗），并与已写正文的实测张力对差。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="badge" style={{ color: data.acceptance === 'pass' ? 'var(--ok)' : 'var(--danger)' }}>
              {data.acceptance === 'pass' ? '通过' : '拦截'}
            </span>
            {data.volumeTitle && <span className="muted t-small">卷：{data.volumeTitle}</span>}
            <span className="muted t-small">{data.targetChapters} 章 · 峰值 {data.peak} · 均张力 {data.avgTension}</span>
          </div>
          {data.problems.length > 0 && (
            <div className="col" style={{ gap: 4 }}>
              {data.problems.slice(0, 16).map((p, i) => (
                <div key={i} className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                  <span className="badge" style={{ color: 'var(--danger)' }}>{p.level}</span>
                  <span className="t-small" style={{ flex: 1 }}>{p.detail}</span>
                </div>
              ))}
            </div>
          )}
          {data.warnings.length > 0 && (
            <div className="col" style={{ gap: 4 }}>
              {data.warnings.slice(0, 16).map((w, i) => (
                <div key={i} className="row" style={{ gap: 6, alignItems: 'flex-start' }}>
                  <span className="badge" style={{ color: 'var(--warn)' }}>提示</span>
                  <span className="t-small" style={{ flex: 1 }}>{w.detail}</span>
                </div>
              ))}
            </div>
          )}
          {data.curve.length > 0 && (
            <div className="t-small" style={{ wordBreak: 'break-all' }}>
              张力曲线：{data.curve.map((c) => `${c.chapter}:${c.tension.toFixed(2)}${c.payoff ? '★' : ''}`).join(' ')}
            </div>
          )}
          {data.actual && (
            <p className="muted t-small" style={{ margin: 0 }}>
              实测对差：MAE {data.actual.mae}（{data.actual.note}）
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function DeconstructBlock({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [chapter, setChapter] = useState('')
  const [data, setData] = useState<null | {
    ok: boolean
    reason?: string
    chars: number
    scenes: Array<{ index: number; chars: number; tension: number; dialogueRatio: number; first: string }>
    beats: Array<{ gate: number; label: string; sceneIndex: number; pct: number; tension: number; baseline: number; gap: number; note: string }>
    cast: Array<{ name: string; lines: number; avgChars: number; maxChars: number }>
    style: { sentenceAvg: number; sentenceP50: number; sentenceP90: number; dialogueRatio: number; paragraphAvg: number; fourCharDensity: number }
    avgTension?: number
    notes: string[]
    report: string
  }>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const ch = chapter.trim() === '' ? undefined : Number(chapter)
      setData(await novelApi.craftDeconstruct(novelId, ch !== undefined && Number.isFinite(ch) && ch > 0 ? ch : undefined))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <strong className="t-small">拆书（确定性骨架 / 指纹）</strong>
        <div className="row gap-2" style={{ alignItems: 'center' }}>
          <input
            className="sm"
            style={{ width: 72, fontSize: 12 }}
            placeholder="章号(可选)"
            value={chapter}
            onChange={(e) => setChapter(e.target.value)}
            aria-label="拆书章号"
          />
          <button className="btn" disabled={busy || novelId <= 0} onClick={() => void run()}>
            {busy ? '拆解中…' : data ? '重新拆解' : '运行拆书'}
          </button>
        </div>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        把本章或全书正文拆成五门骨架（触发/入局/翻转/至暗/收束）、场景张力曲线、台词指纹与文风指纹——零模型、可复现、可对标。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          {!data.ok ? (
            <p className="t-small" style={{ color: 'var(--warn)', margin: 0 }}>{data.reason ?? '拆书失败'}（{data.chars} 字）</p>
          ) : (
            <>
              <p className="muted t-small" style={{ margin: 0 }}>
                {data.chars} 字 · {data.scenes.length} 场 · 平均张力 {data.avgTension ?? '?'} · 台词 {data.cast.length} 人
              </p>
              {data.beats.length > 0 && (
                <div className="t-small" style={{ wordBreak: 'break-all' }}>
                  五门骨架：{data.beats.map((b) => `门${b.gate}${b.label}@第${b.sceneIndex + 1}场`).join(' → ')}
                </div>
              )}
              {data.scenes.length > 0 && (
                <div className="t-small">
                  场景曲线：{data.scenes.slice(0, 16).map((s) => `${s.index}:${s.tension.toFixed(2)}`).join(' ')}
                  {data.scenes.length > 16 ? ` …共 ${data.scenes.length} 场` : ''}
                </div>
              )}
              {data.cast.length > 0 && (
                <div className="t-small">
                  台词指纹：{data.cast.slice(0, 6).map((c) => `${c.name}(${c.lines}句/均${c.avgChars}字)`).join(' · ')}
                </div>
              )}
              <div className="muted t-small">
                文风：句均 {data.style.sentenceAvg}（p50 {data.style.sentenceP50} / p90 {data.style.sentenceP90}）· 对话占 {(data.style.dialogueRatio * 100).toFixed(1)}% · 段均 {data.style.paragraphAvg} 字 · 四字格 {data.style.fourCharDensity}
              </div>
              {data.notes.length > 0 && (
                <div className="muted t-small">{data.notes.map((n, i) => <div key={i}>注：{n}</div>)}</div>
              )}
              <details className="panel" style={{ padding: 8 }}>
                <summary className="t-small" style={{ cursor: 'pointer' }}>查看全文报告</summary>
                <pre className="t-small" style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', maxHeight: 280, overflow: 'auto' }}>{data.report}</pre>
              </details>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function PlannerBlock({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [input, setInput] = useState(
    JSON.stringify(
      {
        world: { 钥匙: '桌上', 门: '关' },
        agents: [{ id: '林昭', priority: 2, goal: { 门: '开' } }, { id: '沈砚', priority: 1, goal: { 钥匙: '沈砚' } }],
        actions: [
          { id: 'a1', by: '林昭', pre: { 钥匙: '桌上' }, eff: { 钥匙: '林昭', 门: '开' }, label: '抢钥匙开门' },
          { id: 'b1', by: '沈砚', pre: { 钥匙: '桌上' }, eff: { 钥匙: '沈砚' }, label: '先拿钥匙' }
        ],
        rounds: 4,
        variants: [{ label: '钥匙在沈砚手', set: { 钥匙: '沈砚' } }]
      },
      null,
      2
    )
  )
  const [data, setData] = useState<null | { rounds: Array<{ round: number; tension: number }>; collisions: unknown[]; tension: number; report: string }>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const body = JSON.parse(input || '{}') as Record<string, unknown>
      const r = await novelApi.craftPlannerSimulate(novelId, body)
      setData({ rounds: r.rounds, collisions: r.collisions, tension: r.tension, report: r.report })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <strong className="t-small">剧情推演（多角色 GOAP · 干涉检测 · 反事实）</strong>
        <button className="btn" disabled={busy || novelId <= 0} onClick={() => void run()}>
          {busy ? '推演中…' : data ? '重新推演' : '运行剧情推演'}
        </button>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        输入世界状态 / 角色目标 / 行动（前提+效果）；引擎按角色优先级逐轮执行并检测「前提破坏 / 目标互斥」冲突，给出可复现的推演过程。
      </p>
      <textarea
        className="sm"
        style={{ width: '100%', minHeight: 120, fontSize: 11, marginTop: 6, fontFamily: 'monospace' }}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        aria-label="剧情推演输入JSON"
      />
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          <p className="muted t-small" style={{ margin: 0 }}>幕数 {data.rounds.length} · 冲突 {data.collisions.length} 条 · 全剧张力均值 {data.tension}</p>
          <pre className="t-small" style={{ whiteSpace: 'pre-wrap', margin: 0, maxHeight: 260, overflow: 'auto', background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>{data.report}</pre>
        </div>
      )}
    </div>
  )
}

export function CraftPanel({ novelId }: { novelId: number }): React.JSX.Element {
  return (
    <div className="col" style={{ gap: 12 }}>
      <ImpactAnalysisPanel novelId={novelId} />
      <SceneSimBlock novelId={novelId} />
      <EventPlanBlock novelId={novelId} />
      <PacingBlock novelId={novelId} />
      <DeconstructBlock novelId={novelId} />
      <PlannerBlock novelId={novelId} />
      <KnowledgePanel novelId={novelId} />
      <BookSkillsPanel novelId={novelId} />
    </div>
  )
}
