import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { styleSampleApi } from '../api'
import { useToast } from '../components/toastGlobal'

const SCENE_FALLBACK = [
  { key: 'dialogue', label: '对话' }, { key: 'battle', label: '战斗' }, { key: 'environment', label: '环境' },
  { key: 'psychology', label: '心理' }, { key: 'narrative', label: '叙事推进' }, { key: 'emotional', label: '情感爆发' }, { key: 'suspense', label: '悬疑' }
]

// 战役三（D169）：风格样本（7 场景）管理——生成时按场景抽样 3–5 条注入上下文（材料包可见）
export function StyleSamplesPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [sceneType, setSceneType] = useState('narrative')
  const [text, setText] = useState('')
  const [score, setScore] = useState('60')
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const q = useQuery({ queryKey: ['style-samples', novelId, filter], queryFn: () => styleSampleApi.list(novelId, filter || undefined) })
  const types = q.data?.sceneTypes ?? SCENE_FALLBACK
  const labelOf = (k: string): string => types.find((t) => t.key === k)?.label ?? k
  const inval = (): void => { void queryClient.invalidateQueries({ queryKey: ['style-samples', novelId] }) }
  const add = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true); setError(null)
    try {
      await styleSampleApi.add(novelId, { sceneType, text: text.trim(), score: Number(score) || 0 })
      toast('ok', '风格样本已保存')
      setText('')
      inval()
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const rate = async (id: number, value: number): Promise<void> => {
    try { await styleSampleApi.rate(novelId, id, value); inval() } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }
  const remove = async (id: number): Promise<void> => {
    try { await styleSampleApi.remove(novelId, id); inval() } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
  }
  const counts: Record<string, number> = {}
  for (const s of q.data?.samples ?? []) counts[s.sceneType] = (counts[s.sceneType] ?? 0) + 1
  return (
    <div className="panel">
      <h2>风格样本（7 场景）</h2>
      <p className="muted t-small">每个场景 0–N 条；生成正文时按本章场景自动抽样 3–5 条注入【风格样本】段，可在章节「本章材料」看到。</p>
      <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 6 }}>
        {types.map((t) => (
          <button key={t.key} className={`sm${filter === t.key ? ' primary' : ''}`} onClick={() => setFilter(filter === t.key ? '' : t.key)}>
            {t.label}{counts[t.key] ? `（${counts[t.key]}）` : ''}
          </button>
        ))}
      </div>
      {error && <p className="t-small" style={{ color: 'var(--danger)' }}>{error}</p>}
      <div className="col" style={{ gap: 6, marginTop: 8 }}>
        <div className="row" style={{ gap: 6 }}>
          <select value={sceneType} onChange={(e) => setSceneType(e.target.value)} aria-label="样本场景">
            {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
          <input type="number" min={0} max={100} value={score} onChange={(e) => setScore(e.target.value)} style={{ width: 80 }} aria-label="样本评分" />
          <input className="flex-1" placeholder="样本段落（作者手选/高分片段）" value={text} onChange={(e) => setText(e.target.value)} />
          <button className="sm primary" disabled={busy || !text.trim()} onClick={() => void add()}>添加样本</button>
        </div>
        {(q.data?.samples ?? []).length === 0 && <p className="muted t-small">还没有风格样本。</p>}
        {(q.data?.samples ?? []).map((s) => (
          <div key={s.id} style={{ background: 'var(--bg-card)', borderRadius: 6, padding: '6px 8px' }}>
            <div className="row justify-between" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span className="badge">{labelOf(s.sceneType)}</span>
                <span className="muted t-small">评分 {s.score}</span>
              </div>
              <div className="row" style={{ gap: 4 }}>
                <button className="sm" onClick={() => void rate(s.id, 90)}>评 90</button>
                <button className="sm" onClick={() => void rate(s.id, 50)}>评 50</button>
                <button className="sm" onClick={() => void remove(s.id)}>删除</button>
              </div>
            </div>
            <div className="t-small" style={{ marginTop: 3 }}>{s.text}</div>
          </div>
        ))}
      </div>
    </div>
  )
}
