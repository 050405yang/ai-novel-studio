import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Pencil, Trash2 } from 'lucide-react'
import { bookCoreApi, type WorldEntryData } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'
import { useConfirm } from '../components/useConfirm'

const TYPE_LABEL: Record<string, string> = {
  rule: '世界规则', location: '地点', faction: '势力组织', item: '物品', event: '历史事件',
  character: '角色档案', setting: '核心设定', other: '其他'
}
const TYPES = Object.keys(TYPE_LABEL)

interface FormState {
  id?: number
  name: string
  type: string
  aliases: string
  description: string
  status: string
  firstChapter: string
  tags: string
}
const EMPTY: FormState = { name: '', type: 'setting', aliases: '', description: '', status: 'active', firstChapter: '', tags: '' }

function entryToForm(e: WorldEntryData): FormState {
  return {
    id: e.id, name: e.name, type: e.type, aliases: e.aliases.join('、'), description: e.description,
    status: e.status, firstChapter: e.firstChapter != null ? String(e.firstChapter) : '', tags: e.tags.join('、')
  }
}

export function WorldBookPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [confirmFn, confirmDialog] = useConfirm()
  const [form, setForm] = useState<FormState | null>(null)
  const [factFor, setFactFor] = useState<number | null>(null)
  const [factText, setFactText] = useState('')
  const [factQuote, setFactQuote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const entries = useQuery({ queryKey: ['worldbook', novelId], queryFn: () => bookCoreApi.worldEntries(novelId) })
  const facts = useQuery({ queryKey: ['worldbook-facts', novelId], queryFn: () => bookCoreApi.worldFacts(novelId) })
  const inval = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['worldbook', novelId] })
    void queryClient.invalidateQueries({ queryKey: ['worldbook-facts', novelId] })
    void queryClient.invalidateQueries({ queryKey: ['novel', novelId] })
  }

  const saveEntry = async (): Promise<void> => {
    if (!form || busy) return
    if (!form.name.trim()) { setError('请填写条目名称'); return }
    setBusy(true)
    setError(null)
    try {
      const body = {
        name: form.name.trim(), type: form.type, aliases: form.aliases, description: form.description,
        status: form.status, firstChapter: form.firstChapter ? Number(form.firstChapter) : null, tags: form.tags
      }
      if (form.id) await bookCoreApi.worldEntryPatch(novelId, form.id, body)
      else await bookCoreApi.worldEntryCreate(novelId, body)
      toast('ok', form.id ? '世界书条目已更新' : '世界书条目已新增')
      setForm(null)
      inval()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  const removeEntry = (e: WorldEntryData): void => {
    confirmFn({
      title: '删除世界书条目', message: `确定删除「${e.name}」？已有事实的条目不可删除。`, confirmText: '删除', danger: true,
      action: () => {
        void bookCoreApi.worldEntryDelete(novelId, e.id)
          .then(() => { toast('ok', '已删除'); inval() })
          .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      }
    })
  }

  const addFact = async (): Promise<void> => {
    if (factFor == null || !factText.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      await bookCoreApi.worldFactAdd(novelId, { entryId: factFor, fact: factText.trim(), evidenceQuote: factQuote.trim() })
      toast('ok', '事实已追加')
      setFactText(''); setFactQuote('')
      inval()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  const list = entries.data?.entries ?? []
  return (
    <div className="col">
      {confirmDialog}
      {error && <ErrorMsg error={error} />}
      <div className="row justify-between">
        <span className="muted t-small">世界书条目（{list.length}）：结构化条目 + 逐章事实；空态可直接新增。</span>
        <button className="sm primary" onClick={() => setForm({ ...EMPTY })}><Plus size={12} className="icon-gap" />新增条目</button>
      </div>

      {form && (
        <div className="panel" style={{ background: 'var(--bg-card)' }}>
          <div className="row justify-between"><strong>{form.id ? '编辑条目' : '新增条目'}</strong><button className="sm" onClick={() => setForm(null)}>取消</button></div>
          <div className="col" style={{ gap: 6, marginTop: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <input className="flex-1" placeholder="名称（必填）" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                {TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
              </select>
              <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="active">启用</option><option value="planned">计划</option><option value="archived">归档</option>
              </select>
            </div>
            <input placeholder="别名（顿号/逗号分隔）" value={form.aliases} onChange={(e) => setForm({ ...form, aliases: e.target.value })} />
            <textarea placeholder="描述/设定正文" style={{ minHeight: 80 }} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <div className="row" style={{ gap: 8 }}>
              <input placeholder="首次出现章（可空）" type="number" min={1} value={form.firstChapter} onChange={(e) => setForm({ ...form, firstChapter: e.target.value })} style={{ width: 160 }} />
              <input className="flex-1" placeholder="标签（顿号/逗号分隔）" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
              <button className="sm primary" disabled={busy} onClick={() => void saveEntry()}>{busy ? '保存中…' : '保存条目'}</button>
            </div>
          </div>
        </div>
      )}

      {list.length === 0 && !form && (
        <div className="panel" style={{ textAlign: 'center' }}>
          <p className="muted t-small">还没有世界书条目。</p>
          <button className="sm primary" onClick={() => setForm({ ...EMPTY })}>添加第一条设定</button>
        </div>
      )}

      <div className="col" style={{ gap: 8 }}>
        {list.map((e) => {
          const ef = (facts.data?.facts ?? []).filter((f) => f.entryId === e.id)
          return (
            <div key={e.id} className="panel" style={{ background: 'var(--bg-card)' }}>
              <div className="row justify-between" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <strong>{e.name}</strong>
                  <span className="badge">{TYPE_LABEL[e.type] ?? e.type}</span>
                  <span className="badge plain">{e.status === 'active' ? '启用' : e.status === 'planned' ? '计划' : '归档'}</span>
                  {e.aliases.length > 0 && <span className="muted t-small">别名：{e.aliases.join('、')}</span>}
                </div>
                <div className="row" style={{ gap: 4 }}>
                  <button className="sm" onClick={() => setFactFor(factFor === e.id ? null : e.id)}>+ 事实（{e.factsCount}）</button>
                  <button className="sm" onClick={() => setForm(entryToForm(e))}><Pencil size={11} /></button>
                  <button className="sm danger" onClick={() => removeEntry(e)}><Trash2 size={11} /></button>
                </div>
              </div>
              {e.description && <div className="t-small" style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{e.description}</div>}
              {ef.length > 0 && (
                <div className="col" style={{ gap: 3, marginTop: 6 }}>
                  {ef.map((f) => (
                    <div key={f.id} className="t-small"><span className="badge plain">事实</span> {f.fact}{f.evidenceQuote ? <span className="muted">（引文：{f.evidenceQuote}）</span> : null}</div>
                  ))}
                </div>
              )}
              {factFor === e.id && (
                <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                  <input className="flex-1" placeholder="追加事实（必填）" value={factText} onChange={(ev) => setFactText(ev.target.value)} />
                  <input placeholder="原文引文（可选）" value={factQuote} onChange={(ev) => setFactQuote(ev.target.value)} style={{ width: 200 }} />
                  <button className="sm primary" disabled={busy || !factText.trim()} onClick={() => void addFact()}>追加事实</button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
