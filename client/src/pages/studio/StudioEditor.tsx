import { useQuery } from '@tanstack/react-query'
import { Play, Save, Download, Trash2, WandSparkles } from 'lucide-react'
import { studioApi } from '../../api'
import type { AgentOption, RunResult, RunTarget, SolutionView, StepView } from './types'
import { STAGE_LABEL, STAGE_ORDER } from './types'

interface StudioEditorProps {
  draft: SolutionView | null
  isNew: boolean
  busy: string | null
  running: boolean
  producingBook: boolean
  runTarget: RunTarget | null
  runResult: RunResult | null
  agentOptions: AgentOption[]
  novelsList: Array<{ id: number; title: string }>
  dragIdx: number | null
  onPatchDraft: (patch: Partial<SolutionView>) => void
  onSave: () => void
  onExport: () => void
  onAddStep: () => void
  onRunTargetChange: (target: RunTarget | null) => void
  onRun: () => void
  onProduceBook: () => void
  setDragIdx: (index: number | null) => void
}

export function StudioEditor({
  draft, isNew, busy, running, producingBook, runTarget, runResult, agentOptions, novelsList, dragIdx,
  onPatchDraft, onSave, onExport, onAddStep, onRunTargetChange, onRun, onProduceBook, setDragIdx
}: StudioEditorProps): React.JSX.Element {
  const agentName = (id: number): string => agentOptions.find((a) => a.id === id)?.name ?? `#${id}`
  const agentDesc = (id: number): string => agentOptions.find((a) => a.id === id)?.description ?? ''
  const patchStep = (index: number, patch: Partial<StepView>): void => {
    if (!draft) return
    const next = [...draft.steps]
    next[index] = { ...next[index], ...patch }
    onPatchDraft({ steps: next })
  }
  const moveStep = (from: number, to: number): void => {
    if (!draft || to < 0 || to >= draft.steps.length || from === to) return
    const next = [...draft.steps]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    onPatchDraft({ steps: next })
  }

  if (!draft) {
    return <div className="panel" style={{ padding: 24, textAlign: 'center' }}><WandSparkles size={28} style={{ opacity: 0.5 }} /><p className="muted mt-2">从左侧选择一个方案编辑，或新建/导入。</p></div>
  }

  return (
    <>
      <div className="panel" style={{ padding: 14 }}>
        <div className="row justify-between flex-wrap gap-2">
          <input style={{ fontSize: 16, fontWeight: 600, flex: '1 1 240px' }} value={draft.name} onChange={(e) => onPatchDraft({ name: e.target.value })} />
          <div className="row gap-2">
            <button className="sm" onClick={onExport} disabled={isNew || busy !== null}><Download size={13} className="icon-gap" />导出</button>
            <button className="sm primary" onClick={onSave} disabled={busy !== null}><Save size={13} className="icon-gap" />{busy === 'save' ? '保存中…' : '保存'}</button>
          </div>
        </div>
        <textarea style={{ width: '100%', minHeight: 44, marginTop: 8, fontSize: 12 }} placeholder="方案描述（将注入每步提示，说明本方案的用途与边界）" value={draft.description} onChange={(e) => onPatchDraft({ description: e.target.value })} />
      </div>

      <div className="panel" style={{ padding: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}><strong className="t3">步骤（按顺序执行）</strong><button className="sm" onClick={onAddStep}>+ 添加步骤</button></div>
        {draft.steps.length === 0 && <p className="muted t-small">还没有步骤。添加步骤选择智能体，或用「AI 生成方案」自动创建。</p>}
        {draft.steps.map((step, i) => (
          <div key={i} role="listitem" aria-label={`步骤 ${i + 1}：${step.role ?? agentName(step.agentId)}`} tabIndex={0} draggable
            onDragStart={(e) => { e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; setDragIdx(i) }}
            onDragEnd={() => setDragIdx(null)} onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); if (Number.isInteger(from) && from >= 0 && from < draft.steps.length) moveStep(from, i) }}
            onKeyDown={(e) => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveStep(i, e.key === 'ArrowUp' ? i - 1 : i + 1) } }}
            style={{ borderTop: '1px solid var(--border)', padding: '8px 0', cursor: 'grab', opacity: dragIdx === i ? 0.4 : 1, transition: 'opacity 150ms' }}>
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <span className="badge">{i + 1}</span>
              <select style={{ flex: '1 1 160px' }} value={step.agentId} onChange={(e) => patchStep(i, { agentId: Number(e.target.value) })}>{agentOptions.map((a) => <option key={a.id} value={a.id}>{a.name}（{a.role}）</option>)}</select>
              <input style={{ flex: '1 1 140px' }} placeholder="步骤职责（如：时间线核对）" value={step.role} onChange={(e) => patchStep(i, { role: e.target.value })} />
              <select value={step.stage} onChange={(e) => patchStep(i, { stage: e.target.value })}>{STAGE_ORDER.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
              {step.stage === 'whole_book' && <select value={step.production?.output ?? 'draft'} onChange={(e) => patchStep(i, { production: { output: e.target.value, reviewRounds: 1 } })}><option value="outline">本章大纲</option><option value="draft">正文片段</option><option value="dialogue">对话</option><option value="scene">场景描写</option><option value="review">审校意见</option><option value="final">最终合并</option></select>}
              <button className="sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={() => onPatchDraft({ steps: draft.steps.filter((_, j) => j !== i) })}><Trash2 size={12} /></button>
            </div>
            <div className="muted" style={{ fontSize: 11, marginTop: 4 }}>智能体：{agentName(step.agentId)}{agentDesc(step.agentId) ? `（${agentDesc(step.agentId)}）` : ''} · {STAGE_LABEL[step.stage] ?? step.stage}{step.maxTokens ? ` · max ${step.maxTokens} tokens` : ''}</div>
          </div>
        ))}
      </div>

      <div className="panel" style={{ padding: 14 }}>
        <strong className="t3">试运行</strong>
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <select style={{ flex: '1 1 180px' }} value={runTarget?.novelId ?? ''} onChange={(e) => onRunTargetChange({ novelId: Number(e.target.value), chapterId: runTarget?.chapterId ?? 0 })}><option value="">选择小说…</option>{novelsList.map((n) => <option key={n.id} value={n.id}>{n.title || `#${n.id}`}</option>)}</select>
          <ChapterPicker novelId={runTarget?.novelId ?? 0} chapterId={runTarget?.chapterId ?? 0} onPick={(cid) => onRunTargetChange({ novelId: runTarget?.novelId ?? 0, chapterId: cid })} />
          <button className="sm primary" disabled={running || !runTarget || runTarget.chapterId <= 0} onClick={onRun}><Play size={13} className="icon-gap" />{running ? '运行中…' : '跑一遍'}</button>
          <button className="sm" disabled={producingBook || running || !runTarget || runTarget.novelId <= 0} onClick={onProduceBook} title="按方案整本模式步骤逐章生产（绑定到所选小说，任务中心看进度）"><Play size={13} className="icon-gap" />{producingBook ? '启动中…' : '整本生产'}</button>
        </div>
        <p className="muted" style={{ fontSize: 11, marginTop: 6 }}>在所选章节上执行完整方案（每步真实调用模型）。整本模式步骤由「整本生产」执行（按方案流水线逐章生产）。</p>
        {runResult && <div style={{ marginTop: 10 }}><div className="row gap-2"><span className="badge">{runResult.run.degraded ? '部分降级' : '完成'}</span>{(runResult.run.outputs as Array<{ role: string; ok: boolean }>).map((o, i) => <span key={i} className="badge" style={{ color: o.ok ? 'var(--ok)' : 'var(--danger)' }}>{i + 1}.{o.role}{o.ok ? '' : ' ✗'}</span>)}</div><div style={{ marginTop: 8, fontSize: 12, background: 'var(--bg-panel)', borderRadius: 8, padding: 10, whiteSpace: 'pre-wrap', maxHeight: 260, overflowY: 'auto' }}>{runResult.summary || '（无输出）'}</div></div>}
      </div>
    </>
  )
}

function ChapterPicker({ novelId, chapterId, onPick }: { novelId: number; chapterId: number; onPick: (id: number) => void }): React.JSX.Element {
  const chapters = useQuery({ queryKey: ['studio-run-targets', novelId], queryFn: () => studioApi.runTargets(novelId), enabled: novelId > 0 })
  const list = (chapters.data?.chapters ?? []) as Array<{ id: number; title: string; status: string }>
  return <select style={{ flex: '1 1 180px' }} value={chapterId || ''} disabled={novelId <= 0} onChange={(e) => onPick(Number(e.target.value))}><option value="">{novelId > 0 ? '选择有正文的章节…' : '先选小说'}</option>{list.map((c) => <option key={c.id} value={c.id}>{c.title || `第 ${c.id} 章`}（{c.status}）</option>)}</select>
}
