import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { bookCoreApi } from '../api'
import { useToast } from '../components/toastGlobal'

const LOCATOR_FIELDS: Array<[string, string]> = [
  ['sourceWindow', '来源窗口项及拆并关系'], ['chapterFunction', '章节功能'], ['povFocus', '视角与焦点'],
  ['timePlace', '时空锚定'], ['boundary', '起止边界'], ['threadAllocation', '故事线与承诺分配'],
  ['informationBoundary', '信息边界'], ['emotionRhythm', '情绪与节奏目标'], ['preconditions', '前置条件核对结果']
]
const UNIT_FIELDS: Array<[string, string]> = [
  ['goal', '目标'], ['characters', '人物'], ['timePlace', '时空'], ['action', '行动·冲突'], ['disclosure', '信息披露'], ['stateChange', '状态变化']
]

export function ChapterOutlineEditor({ novelId, chapterId, title }: { novelId: number; chapterId: number; title: string }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const outline = useQuery({ queryKey: ['outline', novelId, chapterId], queryFn: () => bookCoreApi.outline(novelId, chapterId) })
  const [locator, setLocator] = useState<Record<string, string>>({})
  const [units, setUnits] = useState<Array<Record<string, string>>>([])
  const [state, setState] = useState('draft')
  const [hydrated, setHydrated] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!hydrated && outline.data) {
      setLocator(outline.data.outline.locator)
      setUnits(outline.data.outline.units.length > 0 ? outline.data.outline.units : [{}])
      setState(outline.data.outline.state || 'draft')
      setHydrated(true)
    }
  }, [outline.data, hydrated])

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await bookCoreApi.saveOutline(novelId, chapterId, { locator, units, state })
      toast('ok', '章细纲已保存')
      await queryClient.invalidateQueries({ queryKey: ['outline', novelId, chapterId] })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }
  const patchUnit = (idx: number, key: string, value: string): void => {
    setUnits((prev) => prev.map((u, i) => (i === idx ? { ...u, [key]: value } : u)))
  }

  return (
    <div className="panel" style={{ background: 'var(--bg-panel)', marginTop: 8 }}>
      <div className="row justify-between" style={{ gap: 6 }}>
        <strong className="t3">章细纲 · {title || `#${chapterId}`}</strong>
        <div className="row" style={{ gap: 4 }}>
          <button className={`sm${state === 'draft' ? ' primary' : ''}`} onClick={() => setState('draft')}>草稿</button>
          <button className={`sm${state === 'confirmed' ? ' primary' : ''}`} onClick={() => setState('confirmed')}>已确认</button>
          <button className="sm primary" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存细纲'}</button>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 6, marginTop: 8 }}>
        {LOCATOR_FIELDS.map(([key, label]) => (
          <label key={key} className="t-small">
            {label}
            <input
              style={{ width: '100%', marginTop: 2 }}
              value={locator[key] ?? ''}
              onChange={(e) => setLocator((l) => ({ ...l, [key]: e.target.value }))}
            />
          </label>
        ))}
      </div>
      <div className="col" style={{ gap: 8, marginTop: 10 }}>
        {units.map((u, idx) => (
          <div key={idx} style={{ background: 'var(--bg-card)', borderRadius: 8, padding: 8 }}>
            <div className="row justify-between">
              <span className="t-small muted">单元 {idx + 1}</span>
              <button className="sm" onClick={() => setUnits((prev) => prev.filter((_, i) => i !== idx))}>移除</button>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 6, marginTop: 4 }}>
              {UNIT_FIELDS.map(([key, label]) => (
                <label key={key} className="t-small">
                  {label}
                  <input style={{ width: '100%', marginTop: 2 }} value={u[key] ?? ''} onChange={(e) => patchUnit(idx, key, e.target.value)} />
                </label>
              ))}
            </div>
          </div>
        ))}
        <button className="sm" onClick={() => setUnits((prev) => [...prev, {}])}>+ 添加单元</button>
      </div>
      {error && <p className="t-small" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  )
}
