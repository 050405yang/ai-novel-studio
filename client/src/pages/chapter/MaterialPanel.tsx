import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { chapterMaterialsApi, novelApi } from '../../api'
import { useToast } from '../../components/toastGlobal'
import { ErrorMsg } from '../../components/ErrorMsg'
import { useConfirm } from '../../components/useConfirm'
import { useChapterCheckConfirm } from './hooks/useChapterCheckConfirm'
import { useChapterIdentity } from './hooks/useChapterIdentity'
import type { ActionFeedback } from './hooks/useActionFeedback'

const COMPLETENESS_LABEL: Record<string, string> = { full: '完整', partial: '残缺', empty: '缺段' }
const COMPLETENESS_STYLE: Record<string, React.CSSProperties> = {
  full: { color: 'var(--ok)', borderColor: 'color-mix(in srgb, var(--ok) 40%, transparent)' },
  partial: { color: 'var(--warn)', borderColor: 'color-mix(in srgb, var(--warn) 45%, transparent)' },
  empty: { color: 'var(--danger)', borderColor: 'color-mix(in srgb, var(--danger) 45%, transparent)' }
}
const SECTION_TAB: Record<string, string> = {
  task_outline: 'volumes', hard_constraints: 'constraints', facts_continuity: 'world',
  cast_world_rules: 'characters', time_info_boundary: 'volumes', threads_promises: 'volumes',
  recent_continuity: 'volumes', style_samples: 'style', tentative_warnings: 'design', source_versions: 'design'
}

export type MaterialDrafts = Record<string, { sectionKey: string; content: string }>
interface MaterialProps {
  novelId: number
  chapterId: number | null
  content?: string
  modelBusy?: boolean
  confirmFn?: ReturnType<typeof useConfirm>[0]
  withBusy?: ActionFeedback['withBusy']
  onBackfill?: () => Promise<void>
  draftState?: [MaterialDrafts, React.Dispatch<React.SetStateAction<MaterialDrafts>>]
}
const empty = { sectionKey: 'tentative_warnings', content: '' }
const isModelAction = (action: string) => action === 'refine' || action === 'backfill'

export function MaterialPanel({ novelId, chapterId, content: body, modelBusy = false, withBusy, onBackfill, confirmFn, draftState }: MaterialProps): React.JSX.Element | null {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const locked = useRef(false)
  const identity = useChapterIdentity(novelId, chapterId)
  const token = identity.capture()
  const [failure, setFailure] = useState<{ epoch: number; message: string } | null>(null)
  const error = failure?.epoch === token.epoch ? failure.message : null
  const setError = (message: string | null) => {
    if (identity.isActive(token)) setFailure(message ? { epoch: token.epoch, message } : null)
  }
  const localDrafts = useState<MaterialDrafts>({})
  const [drafts, setDrafts] = draftState ?? localDrafts
  const key = novelId + '/' + chapterId
  const draft = drafts[key] ?? empty
  const { sectionKey, content } = draft
  const edit = (patch: Partial<typeof draft>) => setDrafts(values => ({ ...values, [key]: { ...(values[key] ?? empty), ...patch } }))
  const [ask, dialog] = useConfirm()
  const confirmCheck = useChapterCheckConfirm({
    novelId, selectedChapter: chapterId, content: body, blocked: modelBusy || !!busy,
    confirmFn: confirmFn ?? ask, onError: setError, canRun: () => !locked.current
  })

  const q = useQuery({
    queryKey: ['materials', novelId, chapterId],
    queryFn: () => chapterMaterialsApi.get(novelId, chapterId as number),
    enabled: open && chapterId != null
  })
  if (chapterId == null) return null
  const inval = (): Promise<void> => queryClient.invalidateQueries({ queryKey: ['materials', novelId, chapterId] })

  const run = async (action: string, task: () => Promise<void>): Promise<void> => {
    if (locked.current || !identity.isActive(token)) return
    locked.current = true
    setBusy(action)
    setError(null)
    try {
      await task()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      locked.current = false
      setBusy(null)
    }
  }
  const runFill = (sectionKey2: string, action: string): void => {
    if (locked.current) return
    setError(null)
    if (action === 'supplement') {
      edit({ sectionKey: sectionKey2 })
      toast('info', '请在下方「补充材料」填写内容并保存')
      return
    }
    if (action === 'info') {
      toast('info', '来源与版本清单来自各段 manifest，无需补料')
      return
    }
    if (action === 'open-workspace') {
      navigate(`/novels/${novelId}?tab=${SECTION_TAB[sectionKey2] ?? 'design'}`)
      return
    }
    if (!isModelAction(action)) return
    confirmCheck(action, () => {
      const submit = () => run(action, async () => {
        if (action === 'refine') await novelApi.chapterRefine(novelId, chapterId)
        else if (onBackfill) await onBackfill()
        else await novelApi.backfill(novelId, chapterId)
        if (identity.isActive(token) && (action === 'refine' || !onBackfill)) {
          toast('ok', action === 'refine' ? '已细化本章任务单' : '已完成状态回灌')
        }
        await Promise.all([
          inval(),
          queryClient.invalidateQueries({ queryKey: ['prewrite', novelId, chapterId] }),
          queryClient.invalidateQueries({ queryKey: ['context-preview', novelId, chapterId] }),
          queryClient.invalidateQueries({ queryKey: ['chapters', novelId] })
        ])
      })
      if (withBusy) void withBusy(action, submit)
      else void submit()
    })
  }

  const addSupplement = async (): Promise<void> => {
    if (!content.trim()) return
    await run('supp', async () => {
      await chapterMaterialsApi.addSupplement(novelId, chapterId, { sectionKey, content: content.trim() })
      if (identity.isActive(token)) toast('ok', '补充材料已保存并进入写作上下文')
      setDrafts(values => values[key] === draft ? { ...values, [key]: { sectionKey, content: '' } } : values)
      await inval()
      await queryClient.invalidateQueries({ queryKey: ['context-preview', novelId, chapterId] })
    })
  }

  const removeSupplement = async (id: number): Promise<void> => {
    await run('remove', async () => {
      await chapterMaterialsApi.deleteSupplement(novelId, chapterId, id)
      if (identity.isActive(token)) toast('ok', '已删除补充材料')
      await inval()
      await queryClient.invalidateQueries({ queryKey: ['context-preview', novelId, chapterId] })
    })
  }

  return (
    <div className="panel" style={{ marginTop: 10, background: 'var(--bg-card)' }}>
      {dialog}
      <div className="row justify-between">
        <strong>本章材料（材料包十段）</strong>
        <button className="sm" onClick={() => setOpen((v) => !v)}>{open ? '收起' : '查看十段材料'}</button>
      </div>
      {open && (
        <div style={{ marginTop: 8 }}>
          {error && <ErrorMsg error={error} />}
          {q.isLoading && <p className="muted t-small">加载材料包…</p>}
          {q.data && (
            <>
              <p className="muted t-small">
                完整 {q.data.counts.full} · 残缺 {q.data.counts.partial} · 缺段 {q.data.counts.empty} · 预算 {q.data.totalTokens}/{q.data.budgetLimit} tokens
              </p>
              <div className="col" style={{ gap: 6, marginTop: 6 }}>
                {q.data.sections.map((s) => (
                  <div key={s.key} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px', borderColor: COMPLETENESS_STYLE[s.completeness]?.borderColor }}>
                    <div className="row justify-between" style={{ gap: 6 }}>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        <span className="muted t-small">{s.index}.</span>
                        <strong className="t-small">{s.label}</strong>
                        <span className="badge" style={COMPLETENESS_STYLE[s.completeness]}>{COMPLETENESS_LABEL[s.completeness]}</span>
                        <span className="muted t-small">{s.chars} 字</span>
                        {s.sources.length > 0 && <span className="muted t-small">来源：{s.sources.slice(0, 3).join('、')}</span>}
                      </div>
                      {s.completeness !== 'full' && s.fillAction !== 'info' && (
                        <button className="sm"
                          disabled={!!busy || (modelBusy && isModelAction(s.fillAction)) || (s.fillAction === 'backfill' && body !== undefined && !body.trim())}
                          onClick={() => runFill(s.key, s.fillAction)} title={s.fillHint}>
                          {busy === s.fillAction ? '处理中…' : s.fillLabel}
                        </button>
                      )}
                    </div>
                    {s.completeness !== 'full' && <div className="muted t-small" style={{ marginTop: 3 }}>{s.fillHint}</div>}
                    {s.supplements.length > 0 && (
                      <div className="col" style={{ gap: 2, marginTop: 4 }}>
                        {s.supplements.map((sup) => (
                          <div key={sup.id} className="t-small">
                            <span className="badge plain">补充</span> {sup.content}
                            <button className="sm" disabled={!!busy} style={{ marginLeft: 6 }} onClick={() => void removeSupplement(sup.id)}>删除</button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <div className="row" style={{ gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
                <select value={sectionKey} onChange={(e) => edit({ sectionKey: e.target.value })} aria-label="补充材料段落">
                  {(q.data.availableSections ?? []).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
                <input className="flex-1" placeholder="手工补充材料（仅本章生效，保存即进入写作上下文）" value={content} onChange={(e) => edit({ content: e.target.value })} />
                <button className="sm primary" disabled={busy !== null || !content.trim()} onClick={() => void addSupplement()}>{busy === 'supp' ? '保存中…' : '保存补充材料'}</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
