// 战役六（D175）：审读闭环 UI 子面板——结论口径 / 目标冻结 / 按段修稿合同预览与应用
// 布局红线：全部内嵌于已有审读面板，不新占 main 槽；不破坏既有 data-testid。
import { useEffect, useState } from 'react'
import { novelApi, type ReviewRoundData, type RevisionPreviewData, type ReaderReviewResponse } from '../api'

const VERDICT_STYLE: Record<string, { label: string; color: string }> = {
  APPROVE: { label: '通过 APPROVE', color: 'var(--ok)' },
  CONCERNS: { label: '需留意 CONCERNS', color: 'var(--warn)' },
  REJECT: { label: '退回 REJECT', color: 'var(--danger)' }
}
const RUBRIC_LABEL: Record<string, string> = {
  selling_point: '卖点兑现', conflict_drive: '冲突推进', emotion_ledger: '情绪账本', hook_expectation: '钩子期待',
  character_motivation: '人物动机', setting_consistency: '设定一致', style_readability: '文风可读'
}

export function ReviewVerdictSummary({ round }: { round: ReviewRoundData }): React.JSX.Element | null {
  if (!round.verdict && !round.veto && !round.rubricScores && !round.layers) return null
  const v = round.verdict ? (VERDICT_STYLE[round.verdict] ?? { label: round.verdict, color: 'var(--text-dim)' }) : { label: '未给结论', color: 'var(--text-dim)' }
  const vetoHits = (round.veto ?? []).filter((x) => x.hit)
  const scores = Object.entries(round.rubricScores ?? {}).filter(([, n]) => typeof n === 'number')
  return (
    <div className="panel" style={{ padding: '7px 9px', marginTop: 4 }} data-testid="review-verdict">
      <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <span className="badge" style={{ color: v.color }}>{v.label}</span>
        {vetoHits.length > 0
          ? vetoHits.map((x) => (
            <span key={x.key} className="badge" style={{ color: 'var(--danger)' }}>
              一票否决·{x.label}{x.quote ? `：${x.quote}` : ''}
            </span>
          ))
          : <span className="muted t-small">无一票否决命中</span>}
      </div>
      {scores.length > 0 && (
        <div className="muted t-small" style={{ marginTop: 4, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {scores.map(([k, n]) => <span key={k}>{RUBRIC_LABEL[k] ?? k} {n}</span>)}
        </div>
      )}
      {round.layers && (
        <div className="muted t-small" style={{ marginTop: 4, display: 'flex', gap: 10, flexWrap: 'wrap' }} data-testid="review-verdict-layers">
          <span>启发式观察 {round.layers.heuristic.score ?? '—'}（不单独阻断）</span>
          <span>确定性门禁 {round.layers.gate.pass ? '通过' : '未通过'}</span>
          <span>语义结论 {round.layers.semantic.verdict ?? '—'}</span>
          {round.layers.blocking && <span style={{ color: 'var(--danger)' }}>阻断：{round.layers.blockingReason}</span>}
        </div>
      )}
    </div>
  )
}

// 战役九（D178）：读者视角独立审读面板（内嵌审读面板，不占 main 槽；只读正文，不触发自动修）
export function ReaderPerspectivePanel({ novelId, chapterId }: { novelId: number; chapterId: number | 0 }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<ReaderReviewResponse | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const run = async (): Promise<void> => {
    if (busy) return
    if (!chapterId) { setErr('请先选择单个章节'); return }
    setBusy(true); setErr(null)
    try { setData(await novelApi.reviewReader(novelId, chapterId)) }
    catch (e) { setErr(`读者视角审读失败：${e instanceof Error ? e.message : String(e)}`) }
    finally { setBusy(false) }
  }
  const review = data?.review
  const degraded = Boolean(data?.degraded || review?.degraded)
  return (
    <div className="panel" style={{ padding: '7px 9px', marginTop: 4 }} data-testid="reader-perspective-panel">
      <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t-small">读者视角（只读正文·不触发自动修）</strong>
        <button className="sm" data-testid="reader-run-btn" disabled={busy || !chapterId} onClick={() => void run()}>
          {busy ? '审读中…' : '运行读者视角审读'}
        </button>
      </div>
      {err && <p className="t-small" style={{ marginTop: 4, color: 'var(--danger)' }}>{err}</p>}
      {review && (
        <>
          <div className="row gap-2" style={{ marginTop: 4, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge" data-testid="reader-continue-badge" style={{ color: review.wouldContinue === false ? 'var(--danger)' : review.wouldContinue === true ? 'var(--ok)' : 'var(--text-dim)' }}>
              {review.wouldContinue === false ? '不会继续读' : review.wouldContinue === true ? '会继续读' : '未给判断'}
            </span>
            {review.oneLiner && <span className="t-small">{review.oneLiner}</span>}
          </div>
          <div className="muted t-small" style={{ marginTop: 4, display: 'flex', gap: 10, flexWrap: 'wrap' }} data-testid="reader-score-row">
            <span>吸引力 {review.scores.attraction ?? '—'}</span>
            <span>情绪 {review.scores.emotion ?? '—'}</span>
            <span>好奇 {review.scores.curiosity ?? '—'}</span>
            <span>爽感 {review.scores.payoff ?? '—'}</span>
          </div>
          <ul className="t-small" style={{ marginTop: 4, paddingLeft: 18 }} data-testid="reader-drop-list">
            {review.dropPoints.length === 0
              ? <li className="muted">未给出可定位的弃书点</li>
              : review.dropPoints.map((d, i) => (
                <li key={i}>第{d.chapterNo}章「{d.quote}」：{d.why}</li>
              ))}
          </ul>
          <div className="t-small" style={{ marginTop: 4 }} data-testid="reader-consensus-list">
            {(data?.consensus ?? []).length === 0
              ? <span className="muted">暂无跨视角共识条目</span>
              : (data?.consensus ?? []).map((c) => (
                <span key={c.chapterNo} className="badge" style={{ marginRight: 6 }}>
                  第{c.chapterNo}章 {c.priority}（{c.perspectives.join('、')}）
                </span>
              ))}
            {data?.coverage && <span className="muted t-small"> · {data.coverage.label}</span>}
          </div>
          {degraded && (
            <p className="t-small" style={{ marginTop: 4, color: 'var(--warn)' }} data-testid="reader-degraded-note">
              模型不可用，已降级为骨架结果：不落库、不计入审读结论。
            </p>
          )}
        </>
      )}
    </div>
  )
}

interface GoalSnapshotInfo {
  chapterId: number; chapterNo: number; contentHash: string; snapshotHash: string; stale: boolean
  snapshot: { keyEvents?: unknown[]; markers?: unknown[]; mustAvoid?: string[]; clueDeadlines?: unknown[] }
}

export function GoalFreezePanel({
  novelId, chapterId, onRound
}: { novelId: number; chapterId: number | 0; onRound: (round: ReviewRoundData) => void }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [snap, setSnap] = useState<GoalSnapshotInfo | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    if (!chapterId) { setSnap(null); return }
    const loadSnapshot = (novelApi as unknown as {
      reviewGoalSnapshot?: (id: number, cid: number) => Promise<{ ok: boolean; novelId: number; snapshot: GoalSnapshotInfo | null }>
    }).reviewGoalSnapshot
    if (!loadSnapshot) return
    loadSnapshot(novelId, chapterId)
      .then((r) => { if (!cancelled) setSnap((r.snapshot as GoalSnapshotInfo | null) ?? null) })
      .catch(() => { if (!cancelled) setSnap(null) })
    return () => { cancelled = true }
  }, [novelId, chapterId])
  const check = async (): Promise<void> => {
    if (!chapterId || busy) { if (!chapterId) setMsg('请先选择单个章节'); return }
    setBusy(true); setMsg(null)
    try {
      const r = await novelApi.reviewGoalCheck(novelId, chapterId)
      setSnap(r.snapshot as GoalSnapshotInfo)
      if (r.round) onRound(r.round)
      setMsg(`目标冻结核对完成：${r.findings.length} 条发现项${r.stalePrevious ? '（旧快照已过期，已重建）' : ''}`)
    } catch (err) { setMsg(`核对失败：${err instanceof Error ? err.message : String(err)}`) }
    finally { setBusy(false) }
  }
  return (
    <div className="panel" style={{ padding: '7px 9px', marginTop: 6 }} data-testid="goal-freeze-panel">
      <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t-small">章节目标冻结</strong>
        <button className="sm" data-testid="goal-check-btn" disabled={busy || !chapterId} onClick={() => void check()}>
          {busy ? '核对中…' : '冻结并核对必现/必避'}
        </button>
        <span className="muted t-small" data-testid="goal-freeze-status">
          {snap
            ? `第 ${snap.chapterNo} 章 · 快照 ${snap.snapshotHash} · ${snap.stale ? 'stale（正文已变，需重审）' : 'fresh'}`
            : '未冻结（点击后按细纲/目标生成快照）'}
        </span>
      </div>
      {snap && (
        <div className="muted t-small" style={{ marginTop: 4 }}>
          关键事件 {snap.snapshot.keyEvents?.length ?? 0} · 必现标记 {snap.snapshot.markers?.length ?? 0} · 禁止项 {snap.snapshot.mustAvoid?.length ?? 0} · 线索到期 {snap.snapshot.clueDeadlines?.length ?? 0}
          {snap.stale && <span style={{ color: 'var(--warn)' }}> · 快照已过期，请重新核对</span>}
        </div>
      )}
      {msg && <p className="t-small" style={{ marginTop: 4, color: msg.includes('失败') ? 'var(--danger)' : 'var(--ok)' }}>{msg}</p>}
    </div>
  )
}

export function RevisionContractPanel({
  novelId, chapterId, onApplied
}: { novelId: number; chapterId: number | 0; onApplied: (content: string) => void }): React.JSX.Element {
  const [contractText, setContractText] = useState('')
  const [skipReason, setSkipReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<RevisionPreviewData | null>(null)
  const [lastContract, setLastContract] = useState<unknown>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const parseContract = (): { contract: Record<string, unknown> | null; error?: string } => {
    try {
      const obj = JSON.parse(contractText) as unknown
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { contract: null, error: '修稿合同必须是 JSON 对象' }
      return { contract: obj as Record<string, unknown> }
    } catch { return { contract: null, error: '修稿合同 JSON 解析失败' } }
  }
  const withSkipReason = (c: Record<string, unknown>): Record<string, unknown> => {
    const reason = skipReason.trim()
    if (!reason || !Array.isArray(c.instructions)) return c
    const instructions = (c.instructions as unknown[]).map((it) => {
      if (!it || typeof it !== 'object') return it
      const o = it as Record<string, unknown>
      const skipped = o.skipped === true || o.skipped === 1 || o.skipped === 'true'
      if (skipped && !String(o.reason ?? '').trim() && !String(o.evidence ?? '').trim()) return { ...o, reason }
      return o
    })
    return { ...c, instructions }
  }
  const doPreview = async (): Promise<void> => {
    if (!chapterId || busy) return
    const parsed = parseContract()
    if (!parsed.contract) { setMsg(parsed.error ?? '合同无效'); return }
    setBusy(true); setMsg(null)
    try {
      const contract = withSkipReason(parsed.contract)
      setLastContract(contract)
      const r = await novelApi.revisionPreview(novelId, chapterId, contract)
      setPreview(r)
      setMsg(r.ok ? `预览通过：改动 ${r.applied.length} 段 · 跳过 ${r.skipped.length} 段 · 长度比 ${Math.round(r.length.ratio * 100)}%` : `预览未通过：${r.errors.map((e) => e.message).join('；')}`)
    } catch (err) { setMsg(`预览失败：${err instanceof Error ? err.message : String(err)}`) }
    finally { setBusy(false) }
  }
  const doApply = async (): Promise<void> => {
    if (!chapterId || busy || !preview?.ok || !preview.changed) return
    setBusy(true); setMsg(null)
    try {
      const r = await novelApi.revisionApply(novelId, chapterId, { contract: lastContract, expectedContentHash: preview.contentHash })
      onApplied(r.content)
      setMsg(`已应用修稿：改动 ${r.applied.length} 段 · 跳过 ${r.skipped.length} 段 · 新版本 #${r.versionId ?? '-'}`)
      setPreview(null)
    } catch (err) { setMsg(`应用失败：${err instanceof Error ? err.message : String(err)}`) }
    finally { setBusy(false) }
  }
  return (
    <div className="panel" style={{ padding: '7px 9px', marginTop: 6 }} data-testid="revision-panel">
      <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t-small">按段修稿合同（[1]..[N] replace / insert_after / delete）</strong>
        <span className="muted t-small">作者总体指导不可 skipped；skipped 必须带理由或证据</span>
      </div>
      <textarea
        className="sm"
        data-testid="revision-contract-input"
        aria-label="按段修稿合同 JSON"
        placeholder='{"authorGuidance":"作者总体指导","instructions":[{"target":1,"action":"replace","text":"新的第1段","linked":["findingId"],"reason":"改法","skipped":false,"evidence":""}]}'
        style={{ width: '100%', minHeight: 64, fontSize: 11, marginTop: 5 }}
        value={contractText}
        onChange={(e) => setContractText(e.target.value)}
      />
      <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap', marginTop: 5 }}>
        <input
          className="sm"
          data-testid="revision-skip-reason"
          aria-label="补充跳过理由"
          placeholder="补充跳过理由（填入未写理由的 skipped 指令）"
          style={{ fontSize: 11, flex: '1 1 180px' }}
          value={skipReason}
          onChange={(e) => setSkipReason(e.target.value)}
        />
        <button className="sm" data-testid="revision-preview-btn" disabled={busy || !chapterId || !contractText.trim()} onClick={() => void doPreview()}>
          {busy ? '校验中…' : '预览修稿 diff'}
        </button>
        <button className="sm primary" data-testid="revision-apply-btn" disabled={busy || !preview?.ok || !preview.changed} onClick={() => void doApply()}>
          确认应用修稿
        </button>
      </div>
      {msg && <p className="t-small" style={{ marginTop: 4, color: /失败|未通过|无效/.test(msg) ? 'var(--danger)' : 'var(--ok)' }}>{msg}</p>}
      {preview && (
        <div className="panel" style={{ padding: 7, marginTop: 5 }} data-testid="revision-preview">
          <div className="row gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge" style={{ color: preview.ok ? 'var(--ok)' : 'var(--danger)' }}>{preview.ok ? '校验通过' : '校验未通过'}</span>
            <span className="muted t-small">长度比 {Math.round(preview.length.ratio * 100)}%（{preview.length.before}→{preview.length.after}，允许 {Math.round(preview.length.minRatio * 100)}–{Math.round(preview.length.maxRatio * 100)}%）</span>
            <span className="muted t-small">保真 {preview.fidelity.ok ? '通过' : '未通过'}</span>
            <span className="muted t-small">改动 {preview.applied.length} 段 / 跳过 {preview.skipped.length} 段</span>
          </div>
          {preview.errors.length > 0 && (
            <div className="t-small" style={{ color: 'var(--danger)', marginTop: 4 }}>
              {preview.errors.map((e, i) => <div key={i}>· {e.code}：{e.message}</div>)}
            </div>
          )}
          {preview.skipped.length > 0 && (
            <div className="muted t-small" style={{ marginTop: 4 }}>
              {preview.skipped.map((s, i) => <div key={i}>跳过 [{s.target}]：{s.reason}{s.evidence ? `（证据：${s.evidence}）` : ''}</div>)}
            </div>
          )}
          <div className="t-small" style={{ marginTop: 4, maxHeight: 150, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
            {(preview.diff?.lines ?? []).slice(0, 120).map((l, i) => (
              <div key={i} style={{ color: l.type === 'add' ? 'var(--ok)' : l.type === 'del' ? 'var(--danger)' : 'var(--text-dim)' }}>
                {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}{l.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
