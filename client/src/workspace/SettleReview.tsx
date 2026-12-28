import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { settleApi, type SettleCandidateData, type SettleChapterData, type SettlePreviewData } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'
import { useActionRun } from '../hooks/useActionRun'
import { changeText, chapterLabel, invalidateSettle, kindLabel, STATUS } from './settleView'

interface Props {
  novelId: number
  chapters: Map<number, SettleChapterData>
  list: SettleCandidateData[]
}
type Review = { preview?: SettlePreviewData; blocked?: string }
type Action = 'adopt' | 'reject' | 'undo'
const PAGE = 30
const operation = { insert: '新增', update: '更新', unchanged: '内容已存在，不重复写入' }

function Difference({ preview, adopted }: { preview: SettlePreviewData; adopted: boolean }): React.JSX.Element {
  return (
    <div data-testid="settle-diff" className="settle-diff">
      <strong>{preview.label} · {operation[preview.operation]}</strong>
      <div className="settle-comparison">
        <div>
          <div className="muted">{adopted ? '采纳前' : '当前内容'}</div>
          <div className="settle-text">{changeText(preview.before) || '暂无内容'}</div>
        </div>
        <div className="settle-after">
          <div className="muted">{adopted ? '采纳时写入' : '采纳后'}</div>
          <div className="settle-text">{changeText(preview.after) || '暂无内容'}</div>
        </div>
      </div>
    </div>
  )
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : '无法核对候选，请刷新后重试'
}

export function SettleReview({ novelId, chapters, list }: Props): React.JSX.Element {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [error, setError] = useState<string | null>(null)
  const [reviews, setReviews] = useState<Record<number, Review>>({})
  const [selected, setSelected] = useState<number[]>([])
  const [rejectFor, setRejectFor] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [batchNote, setBatchNote] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const { busy, run } = useActionRun({ onStart: () => setError(null), onError: setError })
  const rows = list.slice(0, limit)
  const checked = rows.filter(c => c.status === 'pending' && selected.includes(c.id))
  const allReady = checked.length > 0 && checked.every(c => reviews[c.id]?.preview?.revision)
  const blocked = (id: number, reason: string): void => {
    setReviews(prev => ({ ...prev, [id]: { blocked: reason } }))
  }
  const previewOne = async (c: SettleCandidateData): Promise<void> => {
    try {
      const { preview } = await settleApi.preview(novelId, c.id)
      if (!preview || !changeText(preview.after).trim() || (c.status === 'pending' && !preview.revision?.trim())) {
        throw new Error('无法核对写入内容或版本，请重新提取。')
      }
      setReviews(prev => ({ ...prev, [c.id]: { preview } }))
    } catch (err) {
      blocked(c.id, message(err))
    }
  }
  const clear = (): void => {
    setReviews({})
    setSelected([])
    setRejectFor(null)
    setNote('')
  }
  const decide = async (c: SettleCandidateData, action: Action): Promise<void> => {
    const { id, status, result } = c
    const preview = reviews[id]?.preview
    try {
      if (action === 'reject') {
        if (!note.trim() || status !== 'pending') return
        await settleApi.reject(novelId, id, note.trim())
        toast('ok', '已忽略该候选')
      } else if (action === 'adopt') {
        if (status !== 'pending' || !preview?.revision) return
        await settleApi.adopt(novelId, id, preview.revision)
        toast('ok', '已采纳 · ' + preview.label)
      } else {
        if (status !== 'adopted' || !preview || result.canUndo !== true) return
        await settleApi.undo(novelId, id)
        toast('ok', '已撤销采纳，候选回到待处理')
      }
      clear()
      await invalidateSettle(qc, novelId, action === 'reject' ? [] : [c.kind])
    } catch (err) {
      blocked(id, message(err))
      await invalidateSettle(qc, novelId, action === 'reject' ? [] : [c.kind])
    }
  }
  const batch = async (action: 'adopt' | 'reject'): Promise<void> => {
    if (!checked.length || (action === 'adopt' ? !allReady : !batchNote.trim())) return
    const ids = checked.map(c => c.id)
    const versions = action === 'adopt'
      ? Object.fromEntries(ids.map(id => [String(id), reviews[id].preview!.revision])) : undefined
    try {
      const response = await settleApi.batch(novelId, ids, action, action === 'reject' ? batchNote.trim() : '', versions)
      clear()
      if (action === 'reject') setBatchNote('')
      const done = response.adopted.length + response.rejected.length
      if (done) toast('ok', (action === 'adopt' ? '已采纳 ' : '已忽略 ') + done + ' 条')
      if (response.failed.length) {
        setError('有 ' + response.failed.length + ' 条未完成，请查看对应候选的提示并重新核对。')
        setReviews(Object.fromEntries(response.failed.map(item => [item.id, { blocked: item.error }])))
      }
      await invalidateSettle(qc, novelId, checked.filter(c => response.adopted.includes(c.id)).map(c => c.kind))
    } catch (err) {
      setReviews({})
      setError(message(err))
      await invalidateSettle(qc, novelId, action === 'adopt' ? checked.map(c => c.kind) : [])
    }
  }

  return (
    <div className="settle-stack">
      {list[0]?.status === 'pending' && (
        <div className="settle-row">
          <span className="muted">先预览再采纳。已选 {checked.length} 条</span>
          <button className="sm" disabled={!!busy || !checked.length} onClick={() => void run('check', async () => {
            for (const c of checked) await previewOne(c)
          })}>{busy === 'check' ? '核对中…' : '预览所选'}</button>
          <button className="sm" disabled={!!busy || !allReady} onClick={() => void run('batch', () => batch('adopt'))}>
            批量采纳（{checked.length}）
          </button>
          <input maxLength={500} placeholder="批量忽略理由（必填）" aria-label="批量忽略理由" disabled={!!busy}
            value={batchNote} onChange={e => setBatchNote(e.target.value)} />
          <button className="sm" disabled={!!busy || !checked.length || !batchNote.trim()}
            onClick={() => void run('batch', () => batch('reject'))}>批量忽略</button>
        </div>
      )}
      {error && <ErrorMsg error={error} />}
      {rows.map(c => {
        const { id } = c
        const { preview, blocked: reason } = reviews[id] ?? {}
        const pending = c.status === 'pending'
        const adopted = c.status === 'adopted'
        const source = c.result.origin === 'ai' ? 'AI 提取' : c.result.origin === 'local' ? '本地提取' : '历史候选'
        return (
          <article key={id} data-testid={'settle-item-' + id} className="settle-stack settle-card">
            <div className="settle-row">
              {pending && (
                <input type="checkbox" aria-label={'选择候选 ' + id} checked={selected.includes(id)}
                  disabled={!!busy || (checked.length >= 200 && !selected.includes(id))}
                  onChange={e => setSelected(e.target.checked ? [...selected, id] : selected.filter(n => n !== id))} />
              )}
              <span className="badge">{kindLabel(c.kind)}</span>
              <strong>{chapterLabel(chapters.get(c.evidenceChapterId ?? c.chapterId ?? -1))}</strong>
              <span className="muted">{source} · {STATUS[c.status]}</span>
            </div>
            <div className="settle-evidence">
              <span className="muted">提取时的原文</span>
              <div data-testid="settle-evidence" className="settle-text">{c.evidenceQuote}</div>
            </div>
            {preview && <Difference preview={preview} adopted={adopted} />}
            {reason && <div data-testid="settle-blocked" role="alert" className="error-msg">{reason}</div>}
            {!pending && c.decisionNote && <div className="muted">{c.decisionNote}</div>}
            {(pending || adopted) && (
              <div className="settle-row">
                <button className="sm" data-testid="settle-preview" disabled={!!busy}
                  onClick={() => void run('preview-' + id, () => previewOne(c))}>
                  {busy === 'preview-' + id ? '核对中…' : preview ? '重新核对' : adopted ? '查看采纳记录' : '预览写入内容'}
                </button>
                {pending && (
                  <>
                    <button className="sm primary" data-testid="settle-adopt" disabled={!!busy || !preview?.revision}
                      onClick={() => void run('adopt', () => decide(c, 'adopt'))}>采纳</button>
                    <button className="sm" disabled={!!busy} onClick={() => {
                      setRejectFor(rejectFor === id ? null : id)
                      setNote('')
                    }}>{rejectFor === id ? '取消忽略' : '忽略'}</button>
                  </>
                )}
                {adopted && c.result.canUndo === true && (
                  <button className="sm" disabled={!!busy || !preview} data-testid="settle-undo"
                    onClick={() => void run('undo', () => decide(c, 'undo'))}>撤销采纳</button>
                )}
                {adopted && c.result.canUndo !== true && <span className="muted">这条记录不支持撤销</span>}
              </div>
            )}
            {pending && rejectFor === id && (
              <div className="settle-row">
                <input className="flex-1" maxLength={500} placeholder="忽略理由（必填）" aria-label="忽略理由"
                  disabled={!!busy} value={note} onChange={e => setNote(e.target.value)} />
                <button className="sm danger" disabled={!!busy || !note.trim()}
                  onClick={() => void run('reject', () => decide(c, 'reject'))}>确认忽略</button>
              </div>
            )}
          </article>
        )
      })}
      {list.length > limit && (
        <button className="sm" onClick={() => setLimit(limit + PAGE)}>显示更多（剩余 {list.length - limit} 条）</button>
      )}
    </div>
  )
}
