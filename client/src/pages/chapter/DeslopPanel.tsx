// P6-UI：去 AI 味工作台面板——章节「检查」页签内展示 deslop 指令清单 + 改写 brief。
// 只读诊断（确定性 · 零模型调用）：给「怎么说」的改法，不碰「说什么」，不自动改稿。
// 全书示例只作参考。提案只能引用与本章已保存底稿唯一匹配的短句。
import { useState } from 'react'
import { novelApi, polishApi, reviewProposalApi, type ReviewProposalData } from '../../api'
import type { ReviewWriteback } from './hooks/useReviewWriteback'

type DeslopData = Awaited<ReturnType<typeof novelApi.consistencyDeslop>>
type DeslopInstruction = NonNullable<DeslopData['currentInstructions']>[number]

interface Props {
  novelId: number
  chapterId?: number | null
  writeback?: ReviewWriteback
  /** 复制 brief 的回调（默认写剪贴板；测试/宿主可替换） */
  onCopy?: (text: string) => void | Promise<void>
}

export function DeslopPanel(props: Props): React.JSX.Element {
  return <ChapterDeslop key={`${props.novelId}/${props.chapterId}`} {...props} />
}

function ChapterDeslop({ novelId, chapterId, onCopy, writeback }: Props): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [data, setData] = useState<DeslopData | null>(null)
  const [base, setBase] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [level, setLevel] = useState<'light' | 'medium' | 'heavy'>('medium')
  const [showBrief, setShowBrief] = useState(false)
  const [qbusy, setQbusy] = useState(false)
  const [qdata, setQdata] = useState<null | {
    avgNoAiScore: number
    chapters: Array<{
      chapter: number
      title: string
      noai: { score: number; level: string; dims: Array<{ key: string; label: string; points: number; weight: number; detail: string }> }
      quality: { chars: number; dialogueRatio: number; hookType?: { kind: string; label: string }; issues: Array<{ level: string; code: string; message: string }> }
    }>
  }>(null)
  const [qerror, setQerror] = useState<string | null>(null)
  // 战役三（D169）：去 AI 味可执行指令 → 一键生成 diff 提案（预览后采纳）
  const [proposal, setProposal] = useState<ReviewProposalData | null>(null)
  const [proposalDiff, setProposalDiff] = useState<{ lines: Array<{ type: string; text: string }>; added: number; removed: number } | null>(null)
  const [proposalBusy, setProposalBusy] = useState(false)
  const [proposalMsg, setProposalMsg] = useState<string | null>(null)
  const locked = busy || proposalBusy || !!writeback?.busy
  const current = data?.currentInstructions?.filter((ins) => !!chapterId && ins.chapterId === chapterId)
  const canQuote = (quote?: string) => {
    if (!quote?.trim() || quote.length > 300 || !base || !writeback) return false
    const offset = base.indexOf(quote)
    return offset >= 0 && base.indexOf(quote, offset + 1) < 0
  }
  const clearProposal = () => {
    setProposal(null); setProposalDiff(null); setProposalMsg(null)
  }
  const makeProposal = async (ins: DeslopInstruction): Promise<void> => {
    if (!chapterId || locked || !base || !writeback || ins.chapterId !== chapterId || !ins.quote || !canQuote(ins.quote)) return
    setProposalBusy(true); clearProposal()
    try {
      if (writeback.readBase() !== base) throw Error('正文已变，请重新扫描')
      const r = await polishApi.deslopProposal(novelId, chapterId, {
        quote: ins.quote, hint: ins.fix || ins.label, expectedContent: base
      })
      if (writeback.readBase() !== base || r.proposal.chapterId !== chapterId || r.proposal.novelId !== novelId ||
          r.proposal.status !== 'open' || r.proposal.beforeText !== ins.quote || r.proposal.quote !== ins.quote) {
        throw Error('提案与当前章原文不符，请重新扫描')
      }
      setProposal(r.proposal)
      setProposalDiff(r.diff)
      setProposalMsg(`已生成提案 #${r.proposal.id}，预览 diff 后采纳`)
    } catch (err) {
      setProposalMsg(`生成提案失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setProposalBusy(false) }
  }
  const adoptProposal = async (): Promise<void> => {
    if (!proposal || !base || !writeback || !chapterId || proposal.chapterId !== chapterId || locked) return
    setProposalBusy(true)
    try {
      const { state } = await writeback.write(base, () =>
        reviewProposalApi.adopt(novelId, proposal.id, { chapterId, expectedContent: base }))
      if (state === 'detached') return
      setProposalMsg(state === 'preserved'
        ? '修订已写入，编辑器保留了本地正文，请核对两个版本。'
        : `提案 #${proposal.id} 已采纳并写入正文，已保留原稿版本。请重新扫描以更新建议。`)
      setBase(null); setQdata(null)
      setProposal(null); setProposalDiff(null)
    } catch (err) {
      setProposalMsg(`采纳失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setProposalBusy(false) }
  }
  const rejectProposal = async (): Promise<void> => {
    if (!proposal || locked) return
    setProposalBusy(true)
    try {
      await reviewProposalApi.reject(novelId, proposal.id, '作者忽略')
      setProposalMsg(`提案 #${proposal.id} 已忽略`)
      setProposal(null); setProposalDiff(null)
    } catch (err) {
      setProposalMsg(`忽略失败：${err instanceof Error ? err.message : String(err)}`)
    } finally { setProposalBusy(false) }
  }

  const run = async (): Promise<void> => {
    if (locked || novelId <= 0) return
    setBusy(true)
    setError(null); setData(null); setBase(null); clearProposal()
    try {
      const before = chapterId && writeback ? writeback.readBase() : null
      const scan = chapterId && writeback
        ? await novelApi.consistencyDeslop(novelId, level, chapterId)
        : await novelApi.consistencyDeslop(novelId, level)
      if (chapterId && writeback && before !== writeback.readBase()) throw Error('正文已变，请重新扫描')
      setBase(before); setData(scan)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const runQuality = async (): Promise<void> => {
    if (qbusy || novelId <= 0) return
    setQbusy(true)
    setQerror(null)
    try {
      setQdata(await novelApi.consistencyQuality(novelId, chapterId ?? undefined))
    } catch (err) {
      setQerror(err instanceof Error ? err.message : String(err))
    } finally {
      setQbusy(false)
    }
  }

  const copyBrief = (): void => {
    if (!data) return
    const doCopy = onCopy ?? (async (text: string) => {
      await navigator.clipboard.writeText(text)
    })
    void Promise.resolve(doCopy(data.brief)).catch(() => undefined)
  }

  return (
    <div className="workspace-section" style={{ background: 'var(--bg-card)', padding: 10 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <strong style={{ fontSize: 12 }}>去 AI 味工作台</strong>
        <div className="row gap-2" style={{ alignItems: 'center' }}>
          <select
            className="sm"
            style={{ fontSize: 11, width: 64 }}
            value={level}
            disabled={locked}
            aria-label="去 AI 味强度"
            onChange={(e) => setLevel(e.target.value as 'light' | 'medium' | 'heavy')}
          >
            <option value="light">轻度</option>
            <option value="medium">中度</option>
            <option value="heavy">重度</option>
          </select>
          <button className="sm" disabled={locked || novelId <= 0} onClick={() => void run()}>
            {busy ? '扫描中…' : data ? `重新扫描（${data.instructions.length} 条指令）` : '扫描 AI 味'}
          </button>
        </div>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        只读诊断：模板句、情绪直写、套话、定语链、复读、节奏与收尾装置。命中是线索不是判决，不自动改稿{chapterId ? `（当前章 ${chapterId}）` : ''}。
      </p>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {data && (
        <div className="col" style={{ gap: 8, marginTop: 8 }}>
          <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="badge">建议强度：{data.level.label}</span>
            <span className="muted t-small">删除上限 ≤{data.level.maxDelete}%</span>
            <span className="muted t-small">扫描 {data.checkedChapters} 章 · 指令 {data.instructions.length} 条</span>
          </div>
          {data.passes.length > 0 && (
            <div className="panel" style={{ padding: 8 }}>
              <strong className="t-small">改写步骤</strong>
              <div className="col" style={{ gap: 3, marginTop: 4 }}>
                {data.passes.map((p) => (
                  <div key={p.no} className="t-small">{p.no}. {p.name}：{p.rule}</div>
                ))}
              </div>
            </div>
          )}
          {data.instructions.length === 0 && (
            <p className="muted t-small" style={{ margin: 0 }}>确定性预检无命中（仍需通读看表达/用笔/故事三层）。</p>
          )}
          {current && base && (
            <div className="col" style={{ gap: 6 }}>
              <strong className="t-small">本章原文 · {current.length} 条线索</strong>
              {!current.length && <p className="muted t-small">本章没有可定位的句子，全书示例仅供参考。</p>}
              {current.slice(0, 18).map((ins, i) => (
                <div key={i} className="panel" style={{ padding: 8 }}>
                  <span className="badge plain">{ins.label}</span>
                  <p className="t-small" style={{ overflowWrap: 'anywhere' }}>{(ins.quote || ins.evidence).slice(0, 300)}</p>
                  <div className="muted t-small">{ins.fix}</div>
                  {canQuote(ins.quote) ? (
                    <button className="sm" style={{ marginTop: 4 }} disabled={locked} onClick={() => void makeProposal(ins)}>
                      生成修句提案（diff）
                    </button>
                  ) : <span className="muted t-small">仅供参考，请通读上下文后手动斟酌。</span>}
                </div>
              ))}
            </div>
          )}
          {data.instructions.length > 0 && (
            <details open={!current}>
              <summary className="t-small">全书示例（只读）</summary>
              <div className="col" style={{ gap: 6 }}>
              {data.instructions.slice(0, 18).map((ins, i) => (
                <div key={`${ins.family}-${i}`} className="panel" style={{ padding: '6px 8px' }}>
                  <div className="row" style={{ gap: 4, alignItems: 'center' }}>
                    <span className="badge" style={{ color: 'var(--accent-bright)' }}>{ins.label}</span>
                    <span className="muted t-small">×{ins.hits} 处 / {ins.chapters} 章</span>
                  </div>
                  <div className="t-small" style={{ marginTop: 4, wordBreak: 'break-all' }}>{ins.evidence.slice(0, 300)}</div>
                  {ins.loss && <div className="muted t-small" style={{ marginTop: 2 }}>读感损失：{ins.loss}</div>}
                  {ins.fix && <div className="t-small" style={{ marginTop: 2 }}>最小改法：{ins.fix}</div>}
                  {ins.example && <div className="muted t-small" style={{ marginTop: 2 }}>范例：{ins.example}</div>}
                </div>
              ))}
              {data.instructions.length > 18 && (
                <p className="muted t-small" style={{ margin: 0 }}>… 还有 {data.instructions.length - 18} 条</p>
              )}
              </div>
            </details>
          )}
          {data.protect.length > 0 && (
            <details className="panel" style={{ padding: 8 }}>
              <summary className="t-small" style={{ cursor: 'pointer' }}>保护清单（改怎么说，不改说什么）</summary>
              <ul className="muted t-small" style={{ margin: '6px 0 0 16px' }}>
                {data.protect.map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            </details>
          )}
          <div className="row gap-2" style={{ alignItems: 'center' }}>
            <button className="sm" onClick={() => setShowBrief((v) => !v)}>
              {showBrief ? '收起改写 brief' : '查看改写 brief'}
            </button>
            <button className="sm" onClick={copyBrief}>复制 brief</button>
          </div>
          {showBrief && (
            <pre className="t-small" style={{ whiteSpace: 'pre-wrap', margin: 0, background: 'var(--bg-panel)', padding: 8, borderRadius: 6 }}>{data.brief}</pre>
          )}
          {proposalMsg && <p role="status" className="t-small" style={{ color: proposalMsg.includes('失败') ? 'var(--danger)' : proposalMsg.includes('本地正文') ? 'var(--warn)' : 'var(--ok)', margin: 0 }}>{proposalMsg}</p>}
          {proposal && proposalDiff && (
            <div className="panel" style={{ padding: 8 }}>
              <div className="row justify-between" style={{ alignItems: 'center' }}>
                <strong className="t-small">提案 #{proposal.id} diff（+{proposalDiff.added} / -{proposalDiff.removed}）</strong>
                <div className="row" style={{ gap: 4 }}>
                  <button className="sm primary" disabled={locked} onClick={() => void adoptProposal()}>采纳提案</button>
                  <button className="sm" disabled={locked} onClick={() => void rejectProposal()}>拒绝</button>
                </div>
              </div>
              <div className="t-small" style={{ marginTop: 4, maxHeight: 160, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                {proposalDiff.lines.slice(0, 60).map((l, i) => (
                  <div key={i} style={{ color: l.type === 'add' ? 'var(--ok)' : l.type === 'del' ? 'var(--danger)' : 'var(--text-dim)' }}>
                    {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}{l.text.slice(0, 300)}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <div className="col" style={{ gap: 6, marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
        <div className="row gap-2" style={{ alignItems: 'center' }}>
          <strong style={{ fontSize: 12 }}>AI 味评分 · 章节体检</strong>
          <button className="sm" disabled={qbusy || novelId <= 0} onClick={() => void runQuality()}>
            {qbusy ? '评估中…' : qdata ? '重新评分' : '运行 AI 味评分'}
          </button>
        </div>
        {qerror && <p className="t-small" style={{ color: 'var(--danger)', margin: 0 }}>失败：{qerror}</p>}
        {qdata && (
          <div className="col" style={{ gap: 6 }}>
            <span className="muted t-small">平均 AI 味 {qdata.avgNoAiScore} 分（0 最像人 / 100 最像 AI；仅同书前后对比）</span>
            {qdata.chapters.slice(0, 6).map((c) => (
              <div key={c.chapter} className="panel" style={{ padding: '6px 8px' }}>
                <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="badge" style={{ color: c.noai.score >= 35 ? 'var(--warn)' : 'var(--ok)' }}>第 {c.chapter} 章 · {c.noai.score} 分（{c.noai.level}）</span>
                  <span className="muted t-small">汉字 {c.quality.chars} · 对话占 {(c.quality.dialogueRatio * 100).toFixed(1)}%</span>
                  {c.quality.hookType && (
                    <span className="muted t-small">章尾钩子：{c.quality.hookType.label}</span>
                  )}
                </div>
                <div className="col" style={{ gap: 2, marginTop: 4 }}>
                  {c.noai.dims.filter((d) => d.points > 0).slice(0, 8).map((d) => (
                    <div key={d.key} className="t-small">{d.label}：{d.points}/{d.weight}（{d.detail}）</div>
                  ))}
                  {c.quality.issues.map((i, idx) => (
                    <div key={idx} className="t-small" style={{ color: 'var(--warn)' }}>[{i.level}] {i.message}</div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
