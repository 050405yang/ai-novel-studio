// 审读发现项 + 作者裁决面板（P0 熔炼）：运行确定性审读（7 路一致性/质检/占位符/硬约束三分类），
// 展示发现项并让作者处置：待处理 / 已改 / 作者保留（需理由）/ 转提案（需理由）；严格审读时 block 级需裁决。
import { useEffect, useState } from 'react'
import { novelApi, reviewProposalApi, type ReviewFindingData, type ReviewDispositionKey, type ReviewRoundData, type ReviewProposalData } from '../api'
import { GoalFreezePanel, ReviewVerdictSummary, RevisionContractPanel, ReaderPerspectivePanel } from './ReviewClosedLoopPanels'

const MODULE_LABEL: Record<string, string> = {
  timeline: '时间线', lore: '设定', relation: '关系', foreshadow: '伏笔', dialogue: '对白',
  arc: '结构', style: '文风', quality: '章节体检',
  consistency: '一致性', characters: '人物（言行/动机/弧线）', plot_structure: '情节与结构',
  worldbuilding: '设定与世界观', timeline_facts: '时间线与事实', style_anti_ai: '文风与去 AI 味',
  platform_readability: '平台与可读性', structure: '情节与结构', plot: '一致性',
  disclosure: '设定与世界观', clues: '伏笔与回收', pacing: '时间线与事实', promise: '平台与可读性'
}
const LEVEL_LABEL: Record<string, { label: string; color: string }> = {
  block: { label: '硬伤', color: 'var(--danger)' },
  warn: { label: '警告', color: 'var(--warn)' },
  info: { label: '提示', color: 'var(--accent-bright)' }
}
const DISPOSITIONS: Array<{ key: ReviewDispositionKey; label: string }> = [
  { key: 'pending', label: '待处理' },
  { key: 'fixed', label: '已改' },
  { key: 'retained', label: '作者保留' },
  { key: 'proposal', label: '转提案' }
]

const RETURN_LABEL: Record<string, string> = {
  drafting: '正文起草', outline: '细纲/大纲', polish: '润色', revision: '改稿', settle: '沉淀/账本'
}
const SOURCE_LABEL: Record<string, string> = { deterministic: '确定性检查', semantic: '语义审读' }

const MODULE_OPTS = [
  { key: 'plot', label: '一致性' }, { key: 'characters', label: '人物' }, { key: 'structure', label: '情节与结构' },
  { key: 'disclosure', label: '设定与世界观' }, { key: 'clues', label: '伏笔与回收' }, { key: 'pacing', label: '时间线与事实' },
  { key: 'style', label: '文风与去 AI 味' }, { key: 'promise', label: '平台与可读性' }
]

interface ChapterOpt { id: number; title: string; status?: string }

export function ReviewPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [chapters, setChapters] = useState<ChapterOpt[]>([])
  const [chapterId, setChapterId] = useState<number | 0>(0)
  const [strict, setStrict] = useState(false)
  const [modules, setModules] = useState<string[]>(MODULE_OPTS.map((m) => m.key))
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState<number | null>(null)
  const [round, setRound] = useState<ReviewRoundData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reasons, setReasons] = useState<Record<number, string>>({})
  const [notice, setNotice] = useState<string | null>(null)
  const [proposalView, setProposalView] = useState<{ proposal: ReviewProposalData; lines: Array<{ type: string; text: string }> } | null>(null)
  const [propBusy, setPropBusy] = useState(false)
  const [propMsg, setPropMsg] = useState<string | null>(null)
  const [chapterContent, setChapterContent] = useState('')
  const [locatedId, setLocatedId] = useState<number | null>(null)
  const [confirmMsg, setConfirmMsg] = useState<string | null>(null)
  const makeProposal = async (f: ReviewFindingData): Promise<void> => {
    if (propBusy || !f.chapterId) { if (!f.chapterId) setPropMsg('该发现项没有章节定位，请先选择单章审读'); return }
    setPropBusy(true); setPropMsg(null)
    try {
      const r = await reviewProposalApi.create(novelId, f.id, { chapterId: f.chapterId })
      const d = await reviewProposalApi.detail(novelId, r.proposal.id)
      setProposalView({ proposal: r.proposal, lines: d.diff.lines })
      setPropMsg(`已生成修句提案 #${r.proposal.id}：${r.proposal.hint}`)
    } catch (err) {
      setPropMsg(`生成提案失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setPropBusy(false) }
  }
  const decideProposal = async (adopt: boolean): Promise<void> => {
    if (!proposalView || propBusy) return
    setPropBusy(true)
    try {
      if (adopt) {
        await reviewProposalApi.adopt(novelId, proposalView.proposal.id)
        setPropMsg(`提案 #${proposalView.proposal.id} 已采纳，正文已更新并生成版本`)
      } else {
        await reviewProposalApi.reject(novelId, proposalView.proposal.id, '作者拒绝')
        setPropMsg(`提案 #${proposalView.proposal.id} 已拒绝`)
      }
      setProposalView(null)
    } catch (err) {
      setPropMsg(`处置失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setPropBusy(false) }
  }

  useEffect(() => {
    let cancelled = false
    if (novelId <= 0) return
    novelApi.chapters(novelId)
      .then((r) => {
        if (cancelled) return
        const list = (r.chapters ?? []).map((c) => ({ id: Number(c.id), title: String(c.title ?? ''), status: c.status }))
        setChapters(list)
        const written = list.filter((c) => ['written', 'reviewed', 'done'].includes(String(c.status ?? '')))
        const pick = (written.length ? written : list)[(written.length ? written : list).length - 1]
        if (pick) setChapterId(pick.id)
      })
      .catch(() => { /* 章节列表失败不阻塞面板；可切全书 */ })
    return () => { cancelled = true }
  }, [novelId])

  useEffect(() => {
    let cancelled = false
    if (!chapterId || novelId <= 0) { setChapterContent(''); return }
    const loadDetail = (novelApi as unknown as {
      chapterDetail?: (id: number, cid: number) => Promise<{ chapter?: { content?: string } }>
    }).chapterDetail
    if (!loadDetail) { setChapterContent(''); return }
    loadDetail(novelId, chapterId)
      .then((r) => { if (!cancelled) setChapterContent(String(r.chapter?.content ?? '')) })
      .catch(() => { if (!cancelled) setChapterContent('') })
    return () => { cancelled = true }
  }, [novelId, chapterId])

  const loadRounds = async (target: number | 0, quiet = false): Promise<void> => {
    if (!quiet) setBusy(true)
    setError(null)
    try {
      const r = await novelApi.reviewRounds(novelId, target ? { chapterId: target, limit: 1 } : { limit: 1 })
      setRound(r.rounds[0] ?? null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!quiet) setBusy(false)
    }
  }

  const run = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const r = await novelApi.reviewRun(novelId, { ...(chapterId ? { chapterId } : {}), strict, modules })
      setRound(r.round)
      setReasons({})
      setNotice(`审读完成：${r.round.findings.length} 条发现项${r.counts.blocking ? `（阻断 ${r.counts.blocking} 条待裁决）` : ''}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const update = (f: ReviewFindingData, patch: Partial<ReviewFindingData>): void => {
    if (!round) return
    setRound({ ...round, findings: round.findings.map((x) => (x.id === f.id ? { ...x, ...patch } : x)) })
  }

  const save = async (f: ReviewFindingData, disposition: ReviewDispositionKey): Promise<void> => {
    if (saving !== null) return
    const reason = (reasons[f.id] ?? f.reason ?? '').trim()
    if ((disposition === 'retained' || disposition === 'proposal') && reason.length < 2) {
      setError('作者保留/转提案必须填写理由（至少 2 字）')
      return
    }
    setSaving(f.id)
    setError(null)
    try {
      const r = await novelApi.reviewDispose(novelId, f.id, { disposition, reason })
      update(f, { disposition: r.finding.disposition, reason: r.finding.reason })
      setNotice(`已保存：${DISPOSITIONS.find((d) => d.key === r.finding.disposition)?.label ?? r.finding.disposition}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(null)
    }
  }

  const confirmFinding = async (f: ReviewFindingData, action: 'apply' | 'ignore' | 'waive'): Promise<void> => {
    if (saving !== null) return
    const reason = (reasons[f.id] ?? f.reason ?? '').trim()
    if ((action === 'ignore' || action === 'waive') && reason.length < 2) {
      setError('忽略/豁免必须填写理由（至少 2 字）')
      return
    }
    setSaving(f.id); setError(null); setConfirmMsg(null)
    try {
      const r = await novelApi.reviewConfirm(novelId, f.id, { action, reason })
      update(f, { ...r.finding })
      setConfirmMsg(action === 'apply' ? '已确认采纳（apply）' : action === 'ignore' ? '已忽略（ignore）' : '已豁免（waive）')
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setSaving(null) }
  }

  const reopenFinding = async (f: ReviewFindingData): Promise<void> => {
    if (saving !== null) return
    setSaving(f.id); setError(null); setConfirmMsg(null)
    try {
      const reason = (reasons[f.id] ?? '').trim()
      const r = await novelApi.reviewReopen(novelId, f.id, { reason, followUp: 'open' })
      update(f, { ...r.finding })
      setConfirmMsg('已重开（authorReopened）')
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setSaving(null) }
  }

  const locateQuote = (quote: string): { index: number; length: number } | null => {
    const content = chapterContent
    if (!content || !quote) return null
    const exact = content.indexOf(quote)
    if (exact >= 0) return { index: exact, length: quote.length }
    // 容错：去空白后定位，再映射回原文区间
    const strip = (s: string): { norm: string; map: number[] } => {
      const chars: string[] = []; const map: number[] = []
      for (let i = 0; i < s.length; i += 1) { if (!/\s/.test(s[i])) { chars.push(s[i]); map.push(i) } }
      return { norm: chars.join(''), map }
    }
    const c = strip(content); const q = strip(quote)
    if (!q.norm) return null
    const pos = c.norm.indexOf(q.norm)
    if (pos < 0) return null
    const start = c.map[pos]; const end = c.map[pos + q.norm.length - 1] + 1
    return { index: start, length: end - start }
  }

  return (
    <div className="panel" data-testid="review-panel" style={{ marginTop: 14, padding: 14 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t3">审读与作者裁决（发现项闭环 · 零模型）</strong>
        <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="sm"
            aria-label="审读章节"
            style={{ fontSize: 11, maxWidth: 170 }}
            value={chapterId}
            disabled={busy}
            onChange={(e) => {
              const v = Number(e.target.value)
              setChapterId(v)
              void loadRounds(v || 0)
            }}
          >
            <option value={0}>全书已写章节</option>
            {chapters.map((c) => <option key={c.id} value={c.id}>{c.title || `章节 #${c.id}`}</option>)}
          </select>
          <label className="t-small row gap-1" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={strict} disabled={busy} onChange={(e) => setStrict(e.target.checked)} />
            严格审读（阻断项需裁决）
          </label>
          <button className="sm" disabled={busy || novelId <= 0} onClick={() => void run()}>
            {busy ? '审读中…' : '运行审读'}
          </button>
          <button className="sm" disabled={busy || novelId <= 0} onClick={() => void loadRounds(chapterId || 0)}>
            看最近记录
          </button>
        </div>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        确定性审读：一致性 7 路 + 章节体检 + 篇幅越界 + 反AI 命中 + 占位符残留 + 硬约束三分类（出现/禁止/需审读）。正文未变时同一发现项自动继承上次处置；正文改动后旧处置失效（stale）。严格审读的未裁决阻断项会拦截完本与导出。
      </p>
      <GoalFreezePanel
        novelId={novelId}
        chapterId={chapterId}
        onRound={(r) => { setRound(r); setNotice(`目标冻结核对完成：${r.findings.length} 条发现项`) }}
      />
      <RevisionContractPanel
        novelId={novelId}
        chapterId={chapterId}
        onApplied={(content) => {
          setChapterContent(content)
          setNotice('修稿已应用并写入正文')
          void loadRounds(chapterId || 0, true)
        }}
      />
      {round?.stale && (
        <p className="t-small" style={{ color: 'var(--warn)', marginTop: 4 }}>本稿已变更：旧审读指纹失效（stale），请重新审读后再按新发现项处置。</p>
      )}
      {round?.roundCount !== undefined && round.roundCount >= (round.roundLimit ?? 3) && (
        <p className="t-small" style={{ color: 'var(--warn)', marginTop: 4 }}>已进行 {round.roundCount} 轮改稿（轮次上限 {round.roundLimit ?? 3}），请决定是否继续改稿或保留现状。</p>
      )}
      <div className="row gap-2" style={{ flexWrap: 'wrap', alignItems: 'center', marginTop: 4 }}>
        <span className="muted t-small">八维审读：</span>
        {MODULE_OPTS.map((m) => (
          <label key={m.key} className="t-small row gap-1" style={{ alignItems: 'center' }}>
            <input
              type="checkbox"
              checked={modules.includes(m.key)}
              disabled={busy}
              onChange={(e) => setModules((prev) => (e.target.checked ? [...prev, m.key] : prev.filter((k) => k !== m.key)))}
            />
            {m.label}
          </label>
        ))}
      </div>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {notice && <p className="t-small" style={{ color: 'var(--ok)', marginTop: 6 }}>{notice}</p>}
      {confirmMsg && <p className="t-small" style={{ color: 'var(--ok)', marginTop: 6 }}>{confirmMsg}</p>}
      {!round && !busy && <p className="muted t-small" style={{ marginTop: 6 }}>点击「运行审读」生成一轮发现项，或在选中章节后看最近记录。</p>}
      {round && (
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          <div className="row gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="badge">第 #{round.id} 轮</span>
            <span className="muted t-small">指纹 {round.fingerprint}</span>
            {round.strict && <span className="badge" style={{ color: 'var(--warn)' }}>严格</span>}
            {round.counts.blocking ? <span className="badge" style={{ color: 'var(--danger)' }}>阻断 {round.counts.blocking}</span> : null}
            <span className="muted t-small">共 {round.findings.length} 条 · 硬伤 {round.counts.block ?? 0} / 警告 {round.counts.warn ?? 0} / 提示 {round.counts.info ?? 0}</span>
            {round.counts.inherited ? <span className="badge">继承处置 {round.counts.inherited}</span> : null}
            {round.roundCount !== undefined && <span className="muted t-small">轮次 {round.roundCount}/{round.roundLimit ?? 3}</span>}
          </div>
          <ReviewVerdictSummary round={round} />
          <ReaderPerspectivePanel novelId={novelId} chapterId={chapterId} />
          {round.findings.length === 0 && <p className="muted t-small">本轮没有发现项 ✓</p>}
          {round.findings.slice(0, 80).map((f) => {
            const lv = LEVEL_LABEL[f.severity] ?? LEVEL_LABEL.warn
            return (
              <div key={f.id} className="panel" style={{ padding: '7px 9px', borderColor: f.blocking ? 'var(--danger)' : undefined }}>
                <div className="row" style={{ gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className="badge" style={{ color: lv.color }}>{lv.label}</span>
                  {f.blocking && <span className="badge" style={{ color: 'var(--danger)' }}>阻断</span>}
                  <span className="badge">{MODULE_LABEL[f.module] ?? f.module}</span>
                  <span className="muted t-small">{f.code}</span>
                  {f.chapterNo !== null && <span className="muted t-small">第 {f.chapterNo} 章</span>}
                  {f.disposition !== 'pending' && (
                    <span className="badge" style={{ color: f.disposition === 'fixed' ? 'var(--ok)' : f.disposition === 'retained' ? 'var(--warn)' : 'var(--accent-bright)' }}>
                      {DISPOSITIONS.find((d) => d.key === f.disposition)?.label ?? f.disposition}{f.inherited ? '（继承）' : ''}
                    </span>
                  )}
                  {f.stale && <span className="badge" style={{ color: 'var(--warn)' }}>stale</span>}
                  {f.status && f.status !== 'open' && <span className="badge" style={{ color: 'var(--accent-bright)' }}>{f.status}</span>}
                  {f.origin === 'author' && <span className="badge">作者</span>}
                  {f.authorReopened && <span className="badge" style={{ color: 'var(--warn)' }}>作者重开</span>}
                  {f.findingId && <span className="muted t-small">{f.findingId}</span>}
                </div>
                <div className="t-small" style={{ marginTop: 4 }}>{f.message}</div>
                {f.quote && (
                  <div className="muted" style={{ fontSize: 11, marginTop: 2, wordBreak: 'break-all' }}>
                    证据：{f.quote}{' '}
                    <button className="sm" data-testid="review-quote-locate" style={{ fontSize: 10, padding: '1px 5px' }} onClick={() => setLocatedId(locatedId === f.id ? null : f.id)}>
                      {locatedId === f.id ? '收起定位' : '定位证据'}
                    </button>
                  </div>
                )}
                {locatedId === f.id && (
                  <div data-testid="review-quote-highlight" className="t-small" style={{ marginTop: 3, padding: 5, background: 'var(--bg-card)', whiteSpace: 'pre-wrap' }}>
                    {(() => {
                      const loc = locateQuote(f.quote)
                      if (!loc) return <span style={{ color: 'var(--warn)' }}>证据未定位（降级提示：不阻断处置）</span>
                      const from = Math.max(0, loc.index - 30)
                      const to = Math.min(chapterContent.length, loc.index + loc.length + 30)
                      return (
                        <>
                          {from > 0 ? '…' : ''}{chapterContent.slice(from, loc.index)}
                          <mark style={{ background: 'var(--accent-soft)', color: 'var(--accent-bright)' }}>{chapterContent.slice(loc.index, loc.index + loc.length)}</mark>
                          {chapterContent.slice(loc.index + loc.length, to)}{to < chapterContent.length ? '…' : ''}
                        </>
                      )
                    })()}
                  </div>
                )}
                <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>改法：{f.fixHint}</div>
                {(f.source || f.suggestedReturn || f.materialVersion || f.uncertainty) && (
                  <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>
                    {f.source && <>来源：{SOURCE_LABEL[f.source] ?? f.source} </>}
                    {f.suggestedReturn && <>· 建议返回：{RETURN_LABEL[f.suggestedReturn] ?? f.suggestedReturn} </>}
                    {f.materialVersion && <>· 材料版本：{f.materialVersion} </>}
                    {f.uncertainty && <>· 不确定性：{f.uncertainty}</>}
                  </div>
                )}
                <div className="row gap-2" style={{ marginTop: 5, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    className="sm"
                    aria-label={`理由 ${f.id}`}
                    placeholder="处置理由（保留/转提案必填）"
                    style={{ fontSize: 11, flex: '1 1 160px', minWidth: 120 }}
                    value={reasons[f.id] ?? f.reason}
                    disabled={saving !== null}
                    onChange={(e) => setReasons({ ...reasons, [f.id]: e.target.value })}
                  />
                  {DISPOSITIONS.filter((d) => d.key !== 'pending').map((d) => (
                    <button
                      key={d.key}
                      className="sm"
                      disabled={saving !== null}
                      onClick={() => void save(f, d.key)}
                    >
                      {saving === f.id ? '保存中…' : d.label}
                    </button>
                  ))}
                  <button className="sm" disabled={propBusy || !f.chapterId} onClick={() => void makeProposal(f)} title="基于 quote 生成确定性修句提案并预览 diff">生成修句提案</button>
                  <button className="sm" data-testid="review-confirm-btn" disabled={saving !== null} onClick={() => void confirmFinding(f, 'apply')} title="确认采纳该发现项（apply）">确认采纳</button>
                  <button className="sm" data-testid="review-ignore-btn" disabled={saving !== null} onClick={() => void confirmFinding(f, 'ignore')} title="忽略该发现项（需理由）">忽略</button>
                  <button className="sm" data-testid="review-waive-btn" disabled={saving !== null} onClick={() => void confirmFinding(f, 'waive')} title="豁免该发现项（需理由）">豁免</button>
                  {(f.status === 'confirmed' || f.status === 'ignored' || f.status === 'waived') && (
                    <button className="sm" data-testid="review-reopen-btn" disabled={saving !== null} onClick={() => void reopenFinding(f)} title="作者重开该发现项">重开</button>
                  )}
                </div>
              </div>
            )
          })}
          {round.findings.length > 80 && <p className="muted t-small">… 还有 {round.findings.length - 80} 条（建议按单章运行审读）</p>}
          {propMsg && <p className="t-small" style={{ color: propMsg.includes('失败') ? 'var(--danger)' : 'var(--ok)' }}>{propMsg}</p>}
          {proposalView && (
            <div className="panel" style={{ padding: 8, borderColor: 'var(--accent)' }}>
              <div className="row justify-between" style={{ alignItems: 'center' }}>
                <strong className="t-small">修句提案 #{proposalView.proposal.id} · {proposalView.proposal.hint}</strong>
                <div className="row" style={{ gap: 4 }}>
                  <button className="sm primary" disabled={propBusy} onClick={() => void decideProposal(true)}>采纳提案</button>
                  <button className="sm" disabled={propBusy} onClick={() => void decideProposal(false)}>拒绝</button>
                  <button className="sm" onClick={() => setProposalView(null)}>关闭</button>
                </div>
              </div>
              <div className="t-small" style={{ marginTop: 4, maxHeight: 140, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                {proposalView.lines.map((l, i) => (
                  <div key={i} style={{ color: l.type === 'add' ? 'var(--ok)' : l.type === 'del' ? 'var(--danger)' : 'var(--text-dim)' }}>
                    {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}{l.text}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
