import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { WandSparkles, Pencil, Upload, Layers } from 'lucide-react'
import { novelApi, studioApi, agentsApi, apiFetch } from '../api'
import { MarketPanel } from '../components/MarketPanel'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'
import { useConfirm } from '../components/useConfirm'
import { StudioSidebar } from './studio/StudioSidebar'
import { StudioEditor } from './studio/StudioEditor'
import type { AgentOption, RunResult, RunTarget, SolutionView, StepView } from './studio/types'

export function StudioPage(): React.JSX.Element {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmFn, confirmDialog] = useConfirm()
  const [error, setError] = useState<string | null>(null)
  const solutions = useQuery({ queryKey: ['studio-solutions'], queryFn: studioApi.solutions })
  const skills = useQuery({ queryKey: ['studio-skills'], queryFn: studioApi.skills })
  const agents = useQuery({ queryKey: ['agents'], queryFn: agentsApi.list })
  const novels = useQuery({ queryKey: ['novels-mini'], queryFn: novelApi.list })
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [draft, setDraft] = useState<SolutionView | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [genPrompt, setGenPrompt] = useState('')
  const [genBusy, setGenBusy] = useState(false)
  const [showMarket, setShowMarket] = useState(false)
  const [runTarget, setRunTarget] = useState<RunTarget | null>(null)
  const [runResult, setRunResult] = useState<RunResult | null>(null)
  const [running, setRunning] = useState(false)
  const [producingBook, setProducingBook] = useState(false)

  const agentOptions = (agents.data?.agents ?? []) as AgentOption[]
  const novelsList = (novels.data?.novels ?? []) as Array<{ id: number; title: string }>
  const solutionList = (solutions.data?.solutions ?? []) as unknown as SolutionView[]
  const skillList = (skills.data?.skills ?? []) as unknown as Array<{ id: number; name: string; description?: string; bodyMd?: string }>
  const patchDraft = (patch: Partial<SolutionView>): void => setDraft((prev) => (prev ? { ...prev, ...patch } : prev))
  const open = (solution: SolutionView): void => { setSelectedId(solution.id); setDraft(JSON.parse(JSON.stringify(solution)) as SolutionView); setIsNew(false) }
  const createBlank = (): void => { setSelectedId(null); setDraft({ id: 0, name: '新方案', description: '', primaryAgentId: null, steps: [], version: 1, enabled: 1 }); setIsNew(true) }
  const createOrGetId = async (): Promise<number> => {
    if (!draft) return 0
    if (!isNew) return draft.id
    const result = await studioApi.solutionCreate({ name: draft.name, description: draft.description, primaryAgentId: draft.primaryAgentId, steps: draft.steps as unknown as Array<Record<string, unknown>> })
    setIsNew(false); setSelectedId(result.id); await queryClient.invalidateQueries({ queryKey: ['studio-solutions'] }); return result.id
  }
  const generateSolution = async (): Promise<void> => {
    if (!genPrompt.trim()) return
    setGenBusy(true); setError(null)
    try {
      const result = await studioApi.solutionGenerate({ description: genPrompt.trim() })
      setDraft({ id: 0, name: result.name, description: result.description, primaryAgentId: null, steps: result.steps as unknown as StepView[], version: 1, enabled: 1 })
      setIsNew(true); setSelectedId(null); toast('ok', `已生成方案骨架「${result.name}」（${result.steps.length} 步），可调整后保存`)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setGenBusy(false) }
  }
  const saveDraft = async (): Promise<void> => {
    if (!draft) return
    setBusy('save'); setError(null)
    try {
      if (isNew) { const id = await createOrGetId(); toast('ok', `方案「${draft.name}」已创建`); setSelectedId(id) }
      else { await studioApi.solutionPatch(draft.id, { name: draft.name, description: draft.description, primaryAgentId: draft.primaryAgentId, steps: draft.steps as unknown as Array<Record<string, unknown>> }); toast('ok', `方案已保存（v${draft.version + 1}）`) }
      await queryClient.invalidateQueries({ queryKey: ['studio-solutions'] })
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(null) }
  }
  const runDraft = async (): Promise<void> => {
    if (!draft || !runTarget) return
    setRunning(true); setError(null); setRunResult(null)
    try { const id = await createOrGetId(); const result = await studioApi.solutionRun(id, runTarget.novelId, runTarget.chapterId); setRunResult(result); toast('ok', result.run.degraded ? '试运行完成（部分步骤降级）' : '试运行完成') }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setRunning(false) }
  }
  const produceBook = (): void => {
    if (!draft || !runTarget?.novelId) return
    const novelTitle = novelsList.find((n) => n.id === runTarget.novelId)?.title ?? `#${runTarget.novelId}`
    confirmFn({ title: '方案整本生产', message: `把方案「${draft.name}」绑定到《${novelTitle}》并启动整本生产（按方案流水线逐章生成，进度见任务中心）？`, confirmText: '启动', action: () => void (async () => {
      setProducingBook(true)
      try { const id = await createOrGetId(); const result = await studioApi.solutionProduceBook(id, runTarget.novelId); toast('ok', `已启动整本生产（${result.pending} 章待生成），可在任务中心查看进度`); setRunResult({ run: { degraded: false }, summary: `整本生产已入队（job #${result.jobId}），待生成 ${result.pending} 章` }) }
      catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setProducingBook(false) }
    })() })
  }
  const exportCurrent = async (): Promise<void> => {
    if (!draft || isNew) return
    setBusy('export')
    try { const result = await apiFetch(`/solutions/${draft.id}/export`); const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = `${draft.name.replace(/[\\/:*?"<>|]/g, '_')}.solution.json`; a.click(); URL.revokeObjectURL(a.href); toast('ok', '已导出方案文件') }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(null) }
  }
  const importFile = (): void => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.json'; input.onchange = () => { const file = input.files?.[0]; if (!file) return; void (async () => { setBusy('import'); try { const result = await studioApi.solutionImport(await file.text()); toast('ok', `已导入方案「${result.name}」`); await queryClient.invalidateQueries({ queryKey: ['studio-solutions'] }) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(null) } })() }; input.click()
  }
  const importFeelfish = (): void => {
    const input = document.createElement('input'); input.type = 'file'; input.accept = '.md,.json'; input.multiple = true; input.onchange = () => { const files = Array.from(input.files ?? []); if (!files.length) return; void (async () => { setBusy('ffimport'); setError(null); try { const agentsText: Array<string | { filename: string; content: string }> = []; let solutionMeta: { name: string; description?: string; agents: Array<{ id: string }>; primaryAgentId?: string | null } | undefined; for (const file of files) { const text = await file.text(); if (file.name.endsWith('.md')) agentsText.push({ filename: file.name, content: text }); else if (file.name.toLowerCase().includes('solution')) { try { const json = JSON.parse(text) as { primaryAgentId?: string | null; agents?: Array<{ id: string }>; description?: string }; solutionMeta = { name: file.name.replace(/\.json$/i, ''), description: json.description ?? '', agents: json.agents ?? [], primaryAgentId: json.primaryAgentId ?? null } } catch { /* 忽略非 JSON */ } } } if (!agentsText.length) { setError('未找到 agent 定义（.md 文件）。请选择 Feelfish 的 .feelfish/agents/*.md（可附带 solution.json）'); return } const result = await studioApi.feelfishImport({ agents: agentsText, solution: solutionMeta }); toast('ok', `已导入 Feelfish 方案「${result.name}」（${result.agentCount} 个智能体）`); await queryClient.invalidateQueries({ queryKey: ['studio-solutions'] }) } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(null) } })() }; input.click()
  }

  return <>
    <div style={{ maxWidth: 1200, margin: '0 auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}><div className="row gap-2"><WandSparkles size={20} /><h1>创造工坊</h1><span className="muted t-small">打造你的创作方案（智能体流水线）· P21</span></div><div className="row" style={{ gap: 6, flexWrap: 'wrap' }}><button className="sm" onClick={createBlank}><Pencil size={13} className="icon-gap" />新建方案</button><button className="sm" onClick={importFile} disabled={busy !== null}><Upload size={13} className="icon-gap" />导入方案</button><button className="sm" onClick={importFeelfish} disabled={busy !== null} title="导入 Feelfish 的 .feelfish/agents/*.md + solution.json"><Layers size={13} className="icon-gap" />导入 Feelfish</button></div></div>
      <div className="panel" style={{ padding: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}><WandSparkles size={15} style={{ color: 'var(--accent-bright)' }} /><input style={{ flex: '1 1 320px' }} placeholder="描述你想要的创作流程，AI 生成方案骨架。例如：写侦探文时先核对时间线漏洞，再查伏笔回收，最后统一文风…" value={genPrompt} onChange={(e) => setGenPrompt(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void generateSolution() }} /><button className="sm primary" disabled={genBusy || !genPrompt.trim()} onClick={() => void generateSolution()}>{genBusy ? '生成中…' : 'AI 生成方案'}</button><button className="sm" onClick={() => setShowMarket((v) => !v)} style={showMarket ? { borderColor: 'var(--accent)' } : undefined}>方案市场{showMarket ? '（收起）' : ''}</button></div>
      {showMarket && <MarketPanel />}{error && <ErrorMsg error={error} />}
      <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: 16, alignItems: 'start' }}><StudioSidebar solutions={solutionList} skills={skillList} selectedId={selectedId} busy={busy} onOpen={open} onDeleted={(id) => { if (selectedId === id) { setSelectedId(null); setDraft(null) } }} setBusy={setBusy} setError={setError} toast={toast} /><div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}><StudioEditor draft={draft} isNew={isNew} busy={busy} running={running} producingBook={producingBook} runTarget={runTarget} runResult={runResult} agentOptions={agentOptions} novelsList={novelsList} dragIdx={dragIdx} onPatchDraft={patchDraft} onSave={() => void saveDraft()} onExport={() => void exportCurrent()} onAddStep={() => { const first = agentOptions[0]; if (!first) { setError('无可用智能体（先配置内置或自定义 agent）'); return } patchDraft({ steps: [...(draft?.steps ?? []), { agentId: first.id, role: `步骤 ${(draft?.steps.length ?? 0) + 1}`, stage: 'post_generate' }] }) }} onRunTargetChange={setRunTarget} onRun={() => void runDraft()} onProduceBook={produceBook} setDragIdx={setDragIdx} /></div></div>
    </div>{confirmDialog}
  </>
}
