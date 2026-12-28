import { useState } from 'react'
import { ErrorMsg } from '../components/ErrorMsg'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { novelApi, resourcesApi, type CharacterRelationData } from '../api'
import { useConfirm } from '../components/useConfirm'
import { useToast } from '../components/toastGlobal'

interface CharForm {
  id?: number
  name: string
  status: string
  roleType: string
  aliases: string
  appearance: string
  personality: string
  goal: string
  weakness: string
  background: string
  voice: string
  firstChapter: string
  importance: string
  tags: string
  arcText: string
}
const EMPTY: CharForm = {
  name: '', status: 'roster', roleType: '', aliases: '', appearance: '', personality: '', goal: '', weakness: '',
  background: '', voice: '', firstChapter: '', importance: '', tags: '', arcText: ''
}
const splitList = (s: string): string[] => s.split(/[、,，]/).map((x) => x.trim()).filter(Boolean)
const arcToText = (arc: unknown[]): string =>
  (arc ?? []).map((a) => {
    const o = a && typeof a === 'object' ? (a as Record<string, unknown>) : {}
    return `${String(o.chapter ?? '')}:${String(o.note ?? '')}`
  }).join('\n')
const textToArc = (text: string): Array<{ chapter: number; note: string }> =>
  text.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => {
    const idx = l.indexOf(':')
    const chapter = idx > 0 ? Number(l.slice(0, idx)) : NaN
    return Number.isFinite(chapter) && chapter > 0 ? { chapter, note: l.slice(idx + 1).trim() } : { chapter: i + 1, note: l }
  })

function charToForm(c: Record<string, unknown>): CharForm {
  return {
    id: Number(c.id), name: String(c.name ?? ''), status: String(c.status ?? 'roster'), roleType: String(c.roleType ?? ''),
    aliases: Array.isArray(c.aliases) ? (c.aliases as string[]).join('、') : '',
    appearance: String(c.appearance ?? ''), personality: String(c.personality ?? ''), goal: String(c.goal ?? ''),
    weakness: String(c.weakness ?? ''), background: String(c.background ?? ''), voice: String(c.voice ?? ''),
    firstChapter: c.firstChapter != null ? String(c.firstChapter) : '', importance: String(c.importance ?? ''),
    tags: Array.isArray(c.tags) ? (c.tags as string[]).join('、') : '', arcText: arcToText(Array.isArray(c.arc) ? c.arc : [])
  }
}

export function CharacterPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState<CharForm | null>(null)
  const [genGuidance, setGenGuidance] = useState('')
  const [confirmFn, confirmDialog] = useConfirm()

  const chars = useQuery({ queryKey: ['characters', novelId], queryFn: () => novelApi.characters(novelId) })
  const relations = useQuery({ queryKey: ['relations', novelId], queryFn: async () => (await fetchRelations(novelId)) })
  const list = chars.data?.characters ?? []
  const relList = relations.data ?? []
  const inval = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: ['characters', novelId] })
    await queryClient.invalidateQueries({ queryKey: ['relations', novelId] })
    await queryClient.invalidateQueries({ queryKey: ['novel', novelId] })
  }
  const generate = useMutation({
    mutationFn: (guidance?: string) => novelApi.charactersGenerate(novelId, guidance),
    onSuccess: () => void inval(),
    onError: (err) => setError(err instanceof Error ? err.message : String(err))
  })
  const save = async (): Promise<void> => {
    if (!form || busy) return
    if (!form.name.trim()) { setError('请填写角色名'); return }
    setBusy(true)
    setError(null)
    try {
      const body: Record<string, unknown> = {
        name: form.name.trim(), status: form.status, roleType: form.roleType, aliases: splitList(form.aliases),
        appearance: form.appearance, personality: form.personality, goal: form.goal, weakness: form.weakness,
        background: form.background, voice: form.voice, firstChapter: form.firstChapter ? Number(form.firstChapter) : null,
        importance: form.importance, tags: splitList(form.tags), arc: textToArc(form.arcText)
      }
      if (form.id) await novelApi.characterPatch(novelId, form.id, body)
      else await novelApi.characterCreate(novelId, body as { name: string })
      toast('ok', form.id ? '角色卡已更新' : '角色已建档')
      setForm(null)
      await inval()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }
  const set = (patch: Partial<CharForm>): void => setForm((f) => (f ? { ...f, ...patch } : f))
  const field = (label: string, key: keyof CharForm, placeholder: string, multiline = false): React.JSX.Element => (
    <label className="t-small" style={{ display: 'block' }}>
      {label}
      {multiline ? (
        <textarea style={{ width: '100%', minHeight: 52, marginTop: 3 }} value={String(form?.[key] ?? '')} onChange={(e) => set({ [key]: e.target.value })} placeholder={placeholder} />
      ) : (
        <input style={{ width: '100%', marginTop: 3 }} value={String(form?.[key] ?? '')} onChange={(e) => set({ [key]: e.target.value })} placeholder={placeholder} />
      )}
    </label>
  )

  return (
    <div className="col">
      {confirmDialog}
      {error && <ErrorMsg error={error} />}
      <div className="panel">
        <div className="row justify-between" style={{ gap: 8, flexWrap: 'wrap' }}>
          <h2>角色档案</h2>
          <div className="row" style={{ gap: 6 }}>
            <input style={{ width: 220 }} placeholder="可选：本次生成要求" value={genGuidance} onChange={(e) => setGenGuidance(e.target.value)} />
            <button className="primary" disabled={busy} onClick={() => { setBusy(true); void generate.mutateAsync(genGuidance.trim() || undefined).finally(() => setBusy(false)) }}>
              {busy ? '生成中…' : 'AI 生成角色阵容'}
            </button>
            <button className="sm primary" onClick={() => setForm({ ...EMPTY })}>+ 新建角色</button>
          </div>
        </div>
        <p className="muted t-small" style={{ marginTop: 6 }}>角色卡包含定位/外貌/性格/目标/弱点/背景/弧线/口吻等完整字段，可直接建档与修改。</p>

        {form && (
          <div className="panel" style={{ background: 'var(--bg-card)', marginTop: 10 }}>
            <div className="row justify-between"><strong>{form.id ? `编辑：${form.name}` : '新建角色'}</strong><button className="sm" onClick={() => setForm(null)}>取消</button></div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 8, marginTop: 8 }}>
              {field('角色名（必填）', 'name', '如：林默')}
              <label className="t-small">状态
                <select style={{ width: '100%', marginTop: 3 }} value={form.status} onChange={(e) => set({ status: e.target.value })}>
                  <option value="roster">正式名册</option><option value="pending">待确认</option><option value="confirmed">已确认</option>
                </select>
              </label>
              {field('定位/角色类型', 'roleType', '主角 / 配角 / 反派')}
              {field('别名', 'aliases', '顿号分隔')}
              {field('重要度', 'importance', '核心主角 / 关键配角')}
              {field('首次出场章', 'firstChapter', '如 1')}
              {field('标签', 'tags', '顿号分隔')}
              {field('口吻/说话方式', 'voice', '短句、口头禅')}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
              {field('外貌', 'appearance', '外貌特征', true)}
              {field('性格', 'personality', '性格与行为习惯', true)}
              {field('目标', 'goal', '核心欲望与目标', true)}
              {field('弱点', 'weakness', '弱点/软肋', true)}
              {field('背景', 'background', '身世与经历', true)}
              {field('成长弧线（每行 章号:事件）', 'arcText', '1:被动入局', true)}
            </div>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 8 }}>
              <button className="sm primary" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存角色卡'}</button>
            </div>
          </div>
        )}

        {chars.isLoading && <p className="muted t-small">加载中…</p>}
        {!chars.isLoading && list.length === 0 && !form && (
          <div className="panel" style={{ textAlign: 'center', marginTop: 8 }}>
            <p className="muted t-small">还没有角色。</p>
            <button className="sm primary" onClick={() => setForm({ ...EMPTY })}>建立第一个角色</button>
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10, marginTop: 10 }}>
          {list.map((c) => {
            const extra = c as unknown as Record<string, unknown>
            return (
              <div key={c.id} className="panel" style={{ background: 'var(--bg-card)' }}>
                <div className="row justify-between">
                  <div className="row" style={{ gap: 6 }}>
                    <strong>{c.name}</strong>
                    {Boolean(extra.roleType) && <span className="badge">{String(extra.roleType)}</span>}
                    <span className="badge plain">{c.status === 'pending' ? '待确认' : c.status === 'confirmed' ? '已确认' : '正式'}</span>
                  </div>
                  <div className="row" style={{ gap: 4 }}>
                    <button className="sm" disabled={busy} title="把该角色存为基础角色模板" onClick={() => {
                      void resourcesApi.baseCharacterFromCharacter(novelId, c.id)
                        .then(() => toast('ok', `「${c.name}」已存为基础角色模板`))
                        .catch((e) => setError(e instanceof Error ? e.message : String(e)))
                    }}>存为模板</button>
                    <button className="sm" onClick={() => setForm(charToForm(extra))}>编辑</button>
                    <button className="sm danger" disabled={busy} onClick={() => confirmFn({
                      title: '删除角色', message: `确定删除角色「${c.name || '未命名'}」？`, confirmText: '删除', danger: true,
                      action: () => { void novelApi.characterDelete(novelId, c.id).then(() => inval()).catch((e) => setError(String(e))) }
                    })}>删除</button>
                  </div>
                </div>
                {Boolean(extra.personality) && <div className="t-small" style={{ marginTop: 4 }}>性格：{String(extra.personality)}</div>}
                {Boolean(extra.goal) && <div className="t-small" style={{ marginTop: 2 }}>目标：{String(extra.goal)}</div>}
                {Boolean(extra.background) && <div className="muted t-small" style={{ marginTop: 2 }}>背景：{String(extra.background)}</div>}
                {c.status === 'pending' && (
                  <button className="sm primary" style={{ marginTop: 6 }} disabled={busy} onClick={() => { void novelApi.characterPatch(novelId, c.id, { status: 'roster' }).then(() => inval()) }}>确认入册</button>
                )}
              </div>
            )
          })}
        </div>
      </div>
      <RelationsEditor novelId={novelId} chars={list.map((c) => ({ id: c.id, name: c.name }))} relations={relList} onChanged={() => void inval()} />
    </div>
  )
}

async function fetchRelations(novelId: number): Promise<CharacterRelationData[]> {
  const { bookCoreApi } = await import('../api')
  return (await bookCoreApi.relations(novelId)).relations
}

function RelationsEditor({ novelId, chars, relations, onChanged }: {
  novelId: number
  chars: Array<{ id: number; name: string }>
  relations: CharacterRelationData[]
  onChanged: () => void
}): React.JSX.Element {
  const { toast } = useToast()
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [relation, setRelation] = useState('')
  const [note, setNote] = useState('')
  const [since, setSince] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async (): Promise<void> => {
    if (!fromId || !toId || !relation.trim() || busy) return
    setBusy(true)
    try {
      const { bookCoreApi } = await import('../api')
      await bookCoreApi.relationCreate(novelId, { fromId: Number(fromId), toId: Number(toId), relation: relation.trim(), note: note.trim(), sinceChapter: since ? Number(since) : null })
      toast('ok', '关系已添加')
      setRelation(''); setNote(''); setSince('')
      onChanged()
    } catch (err) {
      toast('error', err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }
  const del = async (id: number): Promise<void> => {
    const { bookCoreApi } = await import('../api')
    await bookCoreApi.relationDelete(novelId, id)
    onChanged()
  }
  return (
    <div className="panel">
      <h2>角色关系</h2>
      {relations.length === 0 && <p className="muted t-small">还没有关系边。</p>}
      <div className="col" style={{ gap: 4, marginTop: 6 }}>
        {relations.map((r) => (
          <div key={r.id} className="row justify-between t-small" style={{ background: 'var(--bg-card)', padding: '4px 8px', borderRadius: 6 }}>
            <span>{r.fromName ?? r.fromId} → {r.toName ?? r.toId}：<strong>{r.relation}</strong>{r.note ? <span className="muted">（{r.note}）</span> : null}{r.sinceChapter ? <span className="muted"> · 第 {r.sinceChapter} 章起</span> : null}</span>
            <button className="sm" onClick={() => void del(r.id)}>删除</button>
          </div>
        ))}
      </div>
      <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
        <select value={fromId} onChange={(e) => setFromId(e.target.value)}><option value="">从…</option>{chars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select value={toId} onChange={(e) => setToId(e.target.value)}><option value="">到…</option>{chars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <input placeholder="关系（如 师徒/对手）" value={relation} onChange={(e) => setRelation(e.target.value)} style={{ width: 150 }} />
        <input placeholder="备注" value={note} onChange={(e) => setNote(e.target.value)} style={{ width: 160 }} />
        <input placeholder="起始章" type="number" min={1} value={since} onChange={(e) => setSince(e.target.value)} style={{ width: 80 }} />
        <button className="sm primary" disabled={busy || !fromId || !toId || !relation.trim()} onClick={() => void add()}>添加关系</button>
      </div>
    </div>
  )
}
