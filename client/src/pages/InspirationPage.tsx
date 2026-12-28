import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Lightbulb, Plus, Trash2 } from 'lucide-react'
import { campaign4Api, type InspirationData } from '../api'
import { PageHeader } from '../components/ui'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'

const ELEMENTS: Array<{ key: string; label: string; required: boolean; placeholder: string }> = [
  { key: 'coreIdea', label: '核心创意', required: true, placeholder: '一句话核心创意（必填）' },
  { key: 'protagonistDesire', label: '主角欲望', required: true, placeholder: '主角最想要什么（必填）' },
  { key: 'coreConflict', label: '核心冲突', required: false, placeholder: '可选：谁/什么阻止主角' },
  { key: 'worldHook', label: '世界钩子', required: false, placeholder: '可选：世界观独特钩子' },
  { key: 'tone', label: '基调', required: false, placeholder: '可选：如 悬疑克制/热血爽快' },
  { key: 'sellingPoint', label: '卖点', required: false, placeholder: '可选：一句话卖点' },
  { key: 'forbidden', label: '禁止清单', required: false, placeholder: '可选：明确不要写什么' }
]

export function InspirationPage(): React.JSX.Element {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { toast } = useToast()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wizardFor, setWizardFor] = useState<InspirationData | null>(null)
  const [elements, setElements] = useState<Record<string, string>>({})
  const [bookTitle, setBookTitle] = useState('')

  const q = useQuery({ queryKey: ['inspirations'], queryFn: () => campaign4Api.inspirations({}) })
  const inval = (): void => { void queryClient.invalidateQueries({ queryKey: ['inspirations'] }) }
  const add = async (): Promise<void> => {
    if (!title.trim() || busy) return
    setBusy(true); setError(null)
    try {
      await campaign4Api.inspirationCreate({ title: title.trim(), body: body.trim() })
      toast('ok', '灵感已存入灵感池')
      setTitle(''); setBody('')
      inval()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const openWizard = (insp: InspirationData): void => {
    setWizardFor(insp)
    setBookTitle(insp.title)
    setElements({ coreIdea: insp.title, protagonistDesire: insp.body.slice(0, 120) })
  }
  const createBook = async (): Promise<void> => {
    if (!wizardFor || busy) return
    if (!elements.coreIdea?.trim() || !elements.protagonistDesire?.trim()) { setError('核心创意与主角欲望必填，其余可留白'); return }
    setBusy(true); setError(null)
    try {
      const r = await campaign4Api.createNovelFromInspiration(wizardFor.id, { title: bookTitle.trim() || undefined, sevenElements: elements })
      toast('ok', `已按七要素建书《${r.title}》`)
      inval()
      navigate(`/novels/${r.novelId}?tab=design`)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }

  return (
    <div className="library-page">
      <PageHeader icon={Lightbulb} eyebrow="Inspirations" title="灵感池" description="随手记灵感，按七要素收敛成书（核心创意/主角欲望必填，其余可留白）。" />
      {error && <ErrorMsg error={error} />}
      <div className="panel mb-4">
        <h2>记一条灵感</h2>
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          <input placeholder="灵感标题（必填）" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea placeholder="灵感正文：画面、冲突、人物片段…" value={body} onChange={(e) => setBody(e.target.value)} style={{ minHeight: 70 }} />
          <div><button className="sm primary" disabled={busy || !title.trim()} onClick={() => void add()}><Plus size={12} className="icon-gap" />存入灵感池</button></div>
        </div>
      </div>

      {wizardFor && (
        <div className="panel mb-4" style={{ borderColor: 'var(--accent)' }}>
          <div className="row justify-between">
            <h2>七要素建书 · {wizardFor.title}</h2>
            <button className="sm" onClick={() => setWizardFor(null)}>取消</button>
          </div>
          <p className="muted t-small">只前两项必填；其余留白合法，建书后会写入作品契约（暂定/留白）供后续补齐。</p>
          <div className="col" style={{ gap: 6, marginTop: 8 }}>
            <input placeholder="书名（可空，按核心创意生成）" value={bookTitle} onChange={(e) => setBookTitle(e.target.value)} />
            {ELEMENTS.map((el) => (
              <label key={el.key} className="t-small">
                {el.label}{el.required ? '（必填）' : '（可留白）'}
                <input
                  style={{ width: '100%', marginTop: 2 }}
                  placeholder={el.placeholder}
                  value={elements[el.key] ?? ''}
                  onChange={(e) => setElements({ ...elements, [el.key]: e.target.value })}
                />
              </label>
            ))}
            <div><button className="primary" disabled={busy} onClick={() => void createBook()}>{busy ? '建书中…' : '按七要素创建小说'}</button></div>
          </div>
        </div>
      )}

      <div className="col" style={{ gap: 8 }}>
        {(q.data?.inspirations ?? []).length === 0 && !q.isLoading && <p className="muted t-small">灵感池还是空的，先记一条吧。</p>}
        {(q.data?.inspirations ?? []).map((insp) => (
          <div key={insp.id} className="panel">
            <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
              <div>
                <strong>{insp.title}</strong>
                <span className="badge ml-2">{insp.status === 'adopted' ? '已建书' : insp.status === 'inbox' ? '收件箱' : insp.status}</span>
                {insp.source === 'reference' && <span className="badge plain ml-2">来自拆书</span>}
                {insp.novelId && <button className="sm ml-2" onClick={() => navigate(`/novels/${insp.novelId}`)}>打开书 #{insp.novelId}</button>}
              </div>
              <div className="row" style={{ gap: 4 }}>
                <button className="sm primary" onClick={() => openWizard(insp)}>七要素建书</button>
                <button className="sm" onClick={() => void campaign4Api.inspirationDelete(insp.id).then(inval)}><Trash2 size={11} /></button>
              </div>
            </div>
            {insp.body && <div className="t-small" style={{ marginTop: 4, whiteSpace: 'pre-wrap' }}>{insp.body}</div>}
            {Object.keys(insp.reference).length > 0 && <div className="muted t-small" style={{ marginTop: 2 }}>出处：{JSON.stringify(insp.reference)}</div>}
          </div>
        ))}
      </div>
    </div>
  )
}
