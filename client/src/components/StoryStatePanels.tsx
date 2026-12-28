import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { stateApi } from '../api'
import { Loading } from './Loading'
import { ErrorMsg } from './ErrorMsg'

interface NextActionView {
  stage: string; totalChapters: number; settledChapters: number; activeChapterId: number | null
  activeChapterTitle: string; warningCount: number
  nextAction: { key: string; label: string; reason: string; tab: string; chapterId: number | null }
  blockers: Array<{ code: string; message: string; fixHint: string; tab: string; chapterId: number | null }>
  command: { name: string; chapterId: number | null; tab: string; note: string }
}
interface ProjectionEntity { kind: string; id: string; name: string; summary: string; sourceChapter: number | null; status?: string }
interface ProjectionView { chapterNo: number; counts: Record<string, number>; entities: ProjectionEntity[]; unknown: string[]; warnings: string[] }
interface LightView { chapterId: number | null; count: number; note: string; issues: Array<{ code: string; message: string; evidence: string }> }
interface AliasView { pending: number; candidates: Array<{ id: number; name: string; targets: string[]; status: string; adoptedTarget: string }> }

const STAGE_LABEL: Record<string, string> = {
  build: '建书', outline: '细纲', draft: '写章', review: '审读', polish: '润色', settle: '沉淀', export: '导出'
}

export function NextActionBar({ novelId }: { novelId: number }): React.JSX.Element | null {
  const navigate = useNavigate()
  const q = useQuery({ queryKey: ['next-action', novelId], queryFn: () => stateApi.nextAction(novelId), enabled: novelId > 0 })
  const d = q.data as unknown as NextActionView | undefined
  if (q.isLoading || !d) return null
  const go = (tab: string, chapterId: number | null): void => {
    if (chapterId) navigate(`/novels/${novelId}/chapters`)
    else navigate(`/novels/${novelId}?tab=${encodeURIComponent(tab)}`)
  }
  return (
    <div className="panel" style={{ marginBottom: 14, padding: '10px 14px' }} data-testid="next-action-bar">
      <div className="row justify-between" style={{ gap: 10, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <strong style={{ fontSize: 13 }}>
            下一步：{d.nextAction.label}
            <span className="badge" style={{ marginLeft: 8 }}>{STAGE_LABEL[d.stage] ?? d.stage}</span>
          </strong>
          <span className="muted t-small" style={{ display: 'block', marginTop: 2 }}>
            {d.nextAction.reason} · 已沉淀 {d.settledChapters}/{d.totalChapters} 章{d.warningCount > 0 ? ` · ${d.warningCount} 条提醒` : ''}
            {d.activeChapterTitle ? ` · 当前章《${d.activeChapterTitle}》` : ''}
          </span>
        </div>
        <button className="primary sm" data-testid="next-action-go" onClick={() => go(d.command.tab, d.command.chapterId)}>
          前往下一步
        </button>
      </div>
      {d.blockers.length > 0 && (
        <ul style={{ margin: '8px 0 0', paddingLeft: 18 }} data-testid="next-action-blockers">
          {d.blockers.map((b) => (
            <li key={b.code} className="t-small" style={{ color: 'var(--danger)' }}>
              {b.message}（{b.fixHint}）
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function StateProjectionPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const q = useQuery({ queryKey: ['state-projection', novelId], queryFn: () => stateApi.stateProjection(novelId), enabled: novelId > 0 })
  const d = q.data as unknown as ProjectionView | undefined
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="state-projection-panel">
      <strong className="t3">状态投影（截至第 {d?.chapterNo ?? '—'} 章）</strong>
      {q.isLoading && <Loading lines={2} />}
      {q.isError && <ErrorMsg error={String(q.error)} />}
      {d && (
        <>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
            {Object.entries(d.counts).map(([k, v]) => (
              <span key={k} className="badge" data-testid={`projection-count-${k}`}>{k} {v}</span>
            ))}
          </div>
          {d.warnings.length > 0 && <p className="t-small" style={{ color: 'var(--warn)' }}>告警：{d.warnings.join('；')}</p>}
          {d.entities.length === 0 ? (
            <p className="muted t-small">暂无状态数据（尚未沉淀/账本为空）。</p>
          ) : (
            <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
              {d.entities.slice(0, 12).map((e) => (
                <li key={e.id} className="t-small">
                  <span className="badge">{e.kind}</span> {e.name}{e.status ? `[${e.status}]` : ''} — {e.summary || '（无摘要）'}
                  {e.sourceChapter ? ` · 第${e.sourceChapter}章` : ''}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

export function LightCheckPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const q = useQuery({ queryKey: ['light-check', novelId], queryFn: () => stateApi.lightCheck(novelId), enabled: novelId > 0 })
  const d = q.data as unknown as LightView | undefined
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="light-check-panel">
      <strong className="t3">写后轻检（只警告，不阻断保存）</strong>
      {q.isLoading && <Loading lines={2} />}
      {q.isError && <ErrorMsg error={String(q.error)} />}
      {d && (
        <p className="t-small" style={{ marginTop: 6 }}>
          {d.count === 0 ? '未发现轻检告警。' : `发现 ${d.count} 条告警：`}
          {d.count > 0 && (
            <span>
              {d.issues.map((i) => `[${i.code}] ${i.message}（${i.evidence}）`).join('；')}
            </span>
          )}
        </p>
      )}
    </div>
  )
}

export function AliasQueuePanel({ novelId }: { novelId: number }): React.JSX.Element {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<number | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['alias-queue', novelId], queryFn: () => stateApi.aliasQueue(novelId, 'pending'), enabled: novelId > 0 })
  const d = q.data as unknown as AliasView | undefined
  const act = async (id: number, kind: 'adopt' | 'dismiss'): Promise<void> => {
    if (busy !== null) return
    setBusy(id); setErr(null)
    try {
      if (kind === 'adopt') await stateApi.adoptAlias(novelId, id)
      else await stateApi.dismissAlias(novelId, id)
      await qc.invalidateQueries({ queryKey: ['alias-queue', novelId] })
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) } finally { setBusy(null) }
  }
  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }} data-testid="alias-queue-panel">
      <strong className="t3">别名候选队列（待确认 {d?.pending ?? 0}）</strong>
      {err && <ErrorMsg error={err} />}
      {q.isLoading && <Loading lines={2} />}
      {d && d.candidates.filter((c) => c.status === 'pending').length === 0 && (
        <p className="muted t-small" style={{ marginTop: 6 }}>暂无别名冲突候选；运行写前预检或刷新后会自动登记。</p>
      )}
      {d && d.candidates.filter((c) => c.status === 'pending').map((c) => (
        <div key={c.id} className="row justify-between" style={{ gap: 8, marginTop: 8 }} data-testid={`alias-candidate-${c.id}`}>
          <span className="t-small">「{c.name}」同时指向 {c.targets.join(' / ')}</span>
          <span className="row" style={{ gap: 6 }}>
            <button className="sm" disabled={busy !== null} data-testid={`alias-adopt-${c.id}`} onClick={() => void act(c.id, 'adopt')}>采纳首个指向</button>
            <button className="sm" disabled={busy !== null} data-testid={`alias-dismiss-${c.id}`} onClick={() => void act(c.id, 'dismiss')}>忽略</button>
          </span>
        </div>
      ))}
    </div>
  )
}
