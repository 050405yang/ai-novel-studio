import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { campaign7Api } from '../api'
import { Loading } from './Loading'
import { ErrorMsg } from './ErrorMsg'
import { WritingPracticeCard } from './WritingPracticeCard'
import { OpeningCheckPanel, type OpeningChoice } from './OpeningCheckPanel'
import type { OpeningChapterOption } from '../../../shared/src/openingCheck'

interface Metric { value: number | null; threshold: string; pass: boolean; reason: string }
interface GChapter {
  chapterNo: number; title: string; chars: number; metrics: Record<string, Metric>
  hook: { kind: string; label: string; hookType: string; strength: number }
  openingHook: { hookType: string; name: string; strength: number }
  goldenFinger: { keyword: string; excerpt: string } | null
}
interface GThresholdVerdict { counts: { p0: number; p1: number; p2: number }; verdict: 'block' | 'needs_revision' | 'enter_human_review'; lowDensity?: boolean }
interface GReport {
  summary: { pass: boolean; totalIssues: number; chapterCount: number; hookRate: Metric; goldenFingerReveal: Metric; avgDialogueRatio: Metric; issues: Array<{ chapterNo: number | null; metric: string; message: string; value: number | null; threshold: string }> }
  chapters: GChapter[]
  chapterOptions?: OpeningChapterOption[]
  thresholdVerdict?: GThresholdVerdict
}
const THRESHOLD_LABEL: Record<string, string> = { block: '阻断（P0）', needs_revision: '待修（P1 达阈值）', enter_human_review: '进入人工审读' }
const METRIC_LABEL: Record<string, string> = {
  chars: '字数', paragraphMedian: '段长中位数', shortParaRatio: '短段占比', longParaRatio: '长段占比',
  dialogueRatio: '对话占比', firstParagraphChars: '首段字数', firstDialoguePos: '首对话位',
  firstConflictPos: '首冲突位', endingHook: '章末钩子', hookRate: '章末钩子率', goldenFingerReveal: '特殊能力亮相', avgDialogueRatio: '平均对话比'
}
interface PRubricFinding { code: string; chapterNo: number; severity: string; message: string; fixHint: string }
interface PRubric {
  platform: string; platformName: string; known: boolean; notice: string; verdict: string
  evaluatedChapters: number; counts: { block: number; warn: number; info: number; blocking: number }
  findings: PRubricFinding[]
}
interface PlanData { templateId: string; templateName: string; chapters: Array<{ chapterNo: number; title: string; positioning: string; mustInclude: string[]; openingHookType: string; endingHookType: string; wordTarget: number; conflictLevel: number }> }
interface OpeningView { plan: PlanData | null; templates: Array<{ id: string; name: string; premise: string; beats: string[]; genres: string[] }>; hookTypes: Array<{ id: string; name: string; side: string; strength: number }>; suggestions: Array<{ code: string; message: string }> }
interface PayoffView {
  summary: { cycleCount: number; payoffChapters: number; maxDrought: number; intensityTrend: string }
  cycles: Array<{ cycleId: string; setupChapter: number | null; payoffChapter: number; reactChapter: number | null; linkChapter: number | null; intensity: number; gaps: string[] }>
  issues: Array<{ code: string; detail: string }>
}
interface F01View { summary: { total: number; open: number; closed: number; invalid: number }; rows: Array<{ id: number; code: string; setup: string; plantedChapter: number | null; planChapter: number | null; resolvedChapter: number | null; state: string; valid: boolean; problems: Array<{ code: string; detail: string }> }> }
interface PolicyView {
  policy: { version: number; volumes: Array<{ volumeId: number; start: number; peak: number; end: number; rewardLevelTarget: number; tr: Array<{ id: string; chapterNo: number; type: string; note: string }> }> }
  evaluation: Array<{ volumeId: number; volumeTitle: string; written: number; metrics: { start: number | null; peak: number | null; end: number | null; peakChapter: number | null }; rewardLevelActual: number | null; issues: Array<{ code: string; detail: string }> }>
}
const TONE = (ok: boolean): React.CSSProperties => ({ color: ok ? 'var(--ok)' : 'var(--warn)' })
function MetricChip({ label, m, pct }: { label: string; m: Metric; pct?: boolean }): React.JSX.Element {
  const v = m.value === null ? '—' : pct ? `${Math.round(Number(m.value) * 100)}%` : String(m.value)
  return (
    <span className="badge" title={m.reason}>
      {label} {v} · 参考 {m.threshold}
    </span>
  )
}

export function GoldenThreePanel({ novelId }: { novelId: number }): React.JSX.Element {
  return <GoldenThreeContent key={novelId} novelId={novelId} />
}

function GoldenThreeContent({ novelId }: { novelId: number }): React.JSX.Element {
  const qc = useQueryClient()
  const [tpl, setTpl] = useState('crisis_cold')
  const [rpPlatform, setRpPlatform] = useState('fanqie')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [choice, setChoice] = useState<OpeningChoice>({ expectConflict: true, expectPower: true, chapterIds: [] })
  const { expectConflict, expectPower, chapterIds, openingStyle } = choice
  const g = useQuery({
    queryKey: ['golden-three', novelId, choice],
    queryFn: () => campaign7Api.goldenThree(novelId, {
      expectConflict, expectPower, ...(chapterIds.length && { chapterIds }), ...(openingStyle && { openingStyle })
    }),
    // 勾选过程中保留本书完整目录。结果面板只展示当前请求的报告。
    placeholderData: previous => previous,
    enabled: novelId > 0,
    retry: false
  })
  const op = useQuery({ queryKey: ['opening-plan', novelId], queryFn: () => campaign7Api.openingPlan(novelId), enabled: novelId > 0 })
  const pl = useQuery({ queryKey: ['payoff-loop', novelId], queryFn: () => campaign7Api.payoffLoop(novelId), enabled: novelId > 0 })
  const f01 = useQuery({ queryKey: ['foreshadow-cross', novelId], queryFn: () => campaign7Api.foreshadowCross(novelId), enabled: novelId > 0 })
  const tp = useQuery({ queryKey: ['tension-policy', novelId], queryFn: () => campaign7Api.tensionPolicy(novelId), enabled: novelId > 0 })
  const pr = useQuery({
    queryKey: ['platform-rubric', novelId, rpPlatform],
    queryFn: () => (typeof campaign7Api.platformRubric === 'function' ? campaign7Api.platformRubric(novelId, { platform: rpPlatform }) : Promise.resolve(null)),
    enabled: novelId > 0,
    retry: false
  })
  const rubric = pr.data as unknown as PRubric | null | undefined
  const report = (g.isFetching || g.isError ? undefined : g.data) as unknown as GReport | undefined
  const opening = op.data as unknown as OpeningView | undefined
  const payoff = pl.data as unknown as PayoffView | undefined
  const cross = f01.data as unknown as F01View | undefined
  const policy = tp.data as unknown as PolicyView | undefined
  const generatePlan = async (): Promise<void> => {
    if (busy) return
    setBusy(true); setErr(null)
    try {
      await campaign7Api.saveOpeningPlan(novelId, tpl)
      await qc.invalidateQueries({ queryKey: ['opening-plan', novelId] })
      await qc.invalidateQueries({ queryKey: ['golden-three', novelId] })
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="golden-three-panel">
      <strong className="t3">黄金三章体检</strong>
      <WritingPracticeCard novelId={novelId} initialStage="修订" />
      <OpeningCheckPanel chapters={(g.data as GReport | undefined)?.chapterOptions ?? []} value={choice} onChange={setChoice} />
      {err && <ErrorMsg error={err} />}
      {g.isFetching && <Loading lines={2} />}
      {g.isError && !g.isFetching && (
        <div role="alert" className="row">
          暂时没能读取所选章节，请重试。
          <button type="button" className="sm" onClick={() => void g.refetch()}>重新检查</button>
        </div>
      )}
      {report && (
        <div data-testid="golden-result">
          {report.chapters.length === 0 ? (
            <p className="muted t-small" role="status">{chapterIds.length ? '所选章节没有可检查的正文，请重新选择章节。' : '还没有可检查的正文。先写一章，或展开上面的练习试试。'}</p>
          ) : (
          <>
          <p className="t-small" role="status">
            已检查 {report.summary.chapterCount} 章 · {report.summary.totalIssues} 项可复核
            {report.summary.chapterCount < 3 && ' · 只看已有正文，少于 3 章不扣分'}
            {chapterIds.length > report.summary.chapterCount && ' · 部分所选章节已无正文或已删除'}
          </p>
          <details className="opening-check-metrics">
          <summary className="t-small">查看各章数据与参考范围</summary>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }} data-testid="golden-three-summary">
            <MetricChip label="章末钩子率" m={report.summary.hookRate} pct />
            {expectPower && <MetricChip label="特殊能力亮相章" m={report.summary.goldenFingerReveal} />}
            <MetricChip label="平均对话比" m={report.summary.avgDialogueRatio} pct />
          </div>
          {report.thresholdVerdict && (
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6, alignItems: 'center' }} data-testid="golden-three-threshold-verdict">
              <span className="badge">首屏阈值结论：{THRESHOLD_LABEL[report.thresholdVerdict.verdict] ?? report.thresholdVerdict.verdict}</span>
              <span className="muted t-small">P0 {report.thresholdVerdict.counts.p0} · P1 {report.thresholdVerdict.counts.p1} · P2 {report.thresholdVerdict.counts.p2}</span>
              {expectConflict && report.thresholdVerdict.lowDensity && <span className="badge" style={{ color: 'var(--warn)' }} data-testid="golden-three-low-density">前 300 字识别到的冲突线索较少</span>}
            </div>
          )}
          {report.chapters.map((c) => (
            <div key={c.chapterNo} className="panel" style={{ marginTop: 8, padding: '8px 10px', background: 'var(--bg-card)' }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <strong>第{c.chapterNo}章 {c.title}</strong>
                <span className="badge">章首 {c.openingHook.name}</span>
                <span className="badge">章尾 {c.hook.label}</span>
                {expectPower && c.goldenFinger && <span className="badge">可能的能力线索「{c.goldenFinger.keyword}」</span>}
              </div>
              <div className="row" style={{ gap: 5, flexWrap: 'wrap', marginTop: 6 }}>
                <MetricChip label="字数" m={c.metrics.chars} />
                <MetricChip label="段长中位数" m={c.metrics.paragraphMedian} />
                <MetricChip label="短段占比" m={c.metrics.shortParaRatio} pct />
                <MetricChip label="长段占比" m={c.metrics.longParaRatio} pct />
                <MetricChip label="对话占比" m={c.metrics.dialogueRatio} pct />
                <MetricChip label="首段" m={c.metrics.firstParagraphChars} />
                <MetricChip label="首对话位" m={c.metrics.firstDialoguePos} />
                {expectConflict && <MetricChip label="首冲突位" m={c.metrics.firstConflictPos} />}
              </div>
            </div>
          ))}
          </details>
          {report.summary.issues.length > 0 && (
            <ul className="t-small" style={{ marginTop: 8, paddingLeft: 18 }} data-testid="golden-three-issues">
              {report.summary.issues.map((i, idx) => (
                <li key={idx} style={{ color: 'var(--warn)' }}>
                  {i.chapterNo ? `第${i.chapterNo}章 ` : '所查章节 '}· {METRIC_LABEL[i.metric] ?? '其他提示'} · {i.message}
                  {i.metric !== 'endingHook' && <>（{String(i.value ?? '—')}，参考值 {i.threshold}）</>}
                </li>
              ))}
            </ul>
          )}
          </>
          )}
        </div>
      )}

      {rubric && (
        <div style={{ marginTop: 12 }} data-testid="platform-rubric-preview">
          <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong className="t-small">平台 rubric 经验提示（表驱动 · 只读建议）</strong>
            <select aria-label="rubric 平台" value={rpPlatform} onChange={(e) => setRpPlatform(e.target.value)} style={{ fontSize: 12 }}>
              <option value="fanqie">番茄小说</option>
              <option value="qidian">起点中文网</option>
              <option value="jinjiang">晋江文学城</option>
              <option value="qimao">七猫免费小说</option>
            </select>
          </div>
          <div className="muted t-small" style={{ marginTop: 4 }}>独立参考，不随上方开篇选择变化。{rubric.notice}</div>
          {rubric.known && (
            <>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                <span className="badge">{rubric.platformName || rubric.platform}</span>
                <span className="badge">结论 {rubric.verdict}</span>
                <span className="muted t-small">评 {rubric.evaluatedChapters} 章 · 阻断 {rubric.counts?.block ?? 0} / 提醒 {rubric.counts?.warn ?? 0} / 提示 {rubric.counts?.info ?? 0}</span>
              </div>
              {rubric.findings.length === 0 && <div className="muted t-small" style={{ marginTop: 2 }}>未发现越线项。</div>}
              {rubric.findings.slice(0, 5).map((f, idx) => (
                <div key={`${f.code}-${f.chapterNo}-${idx}`} className="t-small" style={{ color: 'var(--warn)' }}>第{f.chapterNo}章 · {f.message}（建议：{f.fixHint}）</div>
              ))}
            </>
          )}
        </div>
      )}

      <div style={{ marginTop: 12 }} data-testid="opening-plan-preview">
        <strong className="t-small">开篇规划 · 4 种自写套路</strong>
        {opening && (
          <>
            <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
              <select aria-label="开篇套路" value={tpl} onChange={(e) => setTpl(e.target.value)}>
                {opening.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <button className="sm primary" disabled={busy} onClick={() => void generatePlan()}>{busy ? '生成中…' : '生成三章规划'}</button>
              {opening.templates.find((t) => t.id === tpl) && <span className="muted t-small" style={{ alignSelf: 'center' }}>{opening.templates.find((t) => t.id === tpl)!.premise}</span>}
            </div>
            {opening.plan && (
              <div className="t-small" style={{ marginTop: 6 }} data-testid="opening-plan-data">
                规划套路：{opening.plan.templateName}；{opening.plan.chapters.map((c) => `第${c.chapterNo}章〔${c.openingHookType}→${c.endingHookType}｜${c.wordTarget}字｜冲突${c.conflictLevel}｜${c.positioning}〕`).join('；')}
              </div>
            )}
            {opening.suggestions.filter(s => s.code !== 'GOLDEN_THREE_ISSUES').map((s) => <div key={s.code} className="muted t-small">{s.message}</div>)}
            <div className="muted t-small" style={{ marginTop: 4 }} data-testid="hook-types-preview">
              章尾：{opening.hookTypes.filter((h) => h.side === 'close').map((h) => h.name).join(' / ')}；章首：{opening.hookTypes.filter((h) => h.side === 'open').map((h) => h.name).join(' / ')}
            </div>
          </>
        )}
      </div>

      <div style={{ marginTop: 12 }} data-testid="payoff-loop-preview">
        <strong className="t-small">爽点循环索引 RH（铺垫→释放→反应→衔接）</strong>
        {payoff && (
          <>
            <div className="muted t-small">循环 {payoff.summary.cycleCount} 个 · 爽点章 {payoff.summary.payoffChapters} · 最长断供 {payoff.summary.maxDrought} 章 · 强度趋势 {payoff.summary.intensityTrend}</div>
            {payoff.cycles.map((c) => (
              <div key={c.cycleId} className="t-small" style={{ marginTop: 3 }}>
                {c.cycleId}：铺垫{c.setupChapter ?? '—'} → 释放{c.payoffChapter} → 反应{c.reactChapter ?? '—'} → 衔接{c.linkChapter ?? '—'}｜强度 {c.intensity}/5{c.gaps.length ? `｜断环：${c.gaps.join('、')}` : ''}
              </div>
            ))}
            {payoff.issues.map((i, idx) => <div key={idx} className="t-small" style={{ color: 'var(--warn)' }}>[{i.code}] {i.detail}</div>)}
          </>
        )}
      </div>

      <div className="row" style={{ gap: 14, marginTop: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 240 }} data-testid="foreshadow-cross-preview">
          <strong className="t-small">伏笔跨章 F-01</strong>
          {cross && (
            <>
              <div className="muted t-small">共 {cross.summary.total} 条 · 未收 {cross.summary.open} · 已收 {cross.summary.closed} · 异常 {cross.summary.invalid}</div>
              {cross.rows.slice(0, 8).map((r) => (
                <div key={r.id} className="t-small" style={TONE(r.valid)}>
                  {r.code}［{r.state}］埋{r.plantedChapter ?? '?'} 计划{r.planChapter ?? '—'} 收{r.resolvedChapter ?? '—'} · {r.setup.slice(0, 22)}
                </div>
              ))}
              {cross.rows.length === 0 && <div className="muted t-small">暂无伏笔记录（可写前/沉淀自动登记，或 POST /foreshadow-cross 新增）。</div>}
            </>
          )}
        </div>
        <div style={{ flex: 1, minWidth: 240 }} data-testid="tension-policy-preview">
          <strong className="t-small">卷级张力 policy 预览</strong>
          {policy && (
            <>
              <div className="muted t-small">版本 v{policy.policy.version} · 已写章锁定（改曲线需 confirmRelease）</div>
              {policy.evaluation.map((e) => (
                <div key={e.volumeId} className="t-small" style={{ marginTop: 3 }}>
                  {e.volumeTitle}：已写 {e.written} 章｜实测 起{e.metrics.start ?? '—'} 峰{e.metrics.peak ?? '—'}@{e.metrics.peakChapter ?? '—'} 落{e.metrics.end ?? '—'}｜回报强度 {e.rewardLevelActual ?? '—'}
                  {e.issues.slice(0, 3).map((i) => <div key={i.code} style={{ color: 'var(--warn)' }}>· [{i.code}] {i.detail}</div>)}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
