import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { bookCoreApi } from '../api'
import { useToast } from '../components/toastGlobal'

const SECTIONS = [
  ['narrativeStructure', '叙事结构'],
  ['arc', '弧线'],
  ['threads', '线索推进'],
  ['payoff', '卷末兑现']
] as const

export function VolumePlanEditor({ novelId, volumeId }: { novelId: number; volumeId: number }): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const plan = useQuery({ queryKey: ['volume-plan', novelId, volumeId], queryFn: () => bookCoreApi.volumePlan(novelId, volumeId) })
  const [sections, setSections] = useState<Record<string, string>>({})
  const [timelineText, setTimelineText] = useState('')
  const [state, setState] = useState('draft')
  const [hydrated, setHydrated] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!hydrated && plan.data) {
      setSections(plan.data.plan.sections)
      setTimelineText(plan.data.plan.timeline.map((t) => `${String(t.chapter ?? '')}: ${String(t.time ?? '')} | ${String(t.event ?? '')}`).join('\n'))
      setState(plan.data.plan.state || 'draft')
      setHydrated(true)
    }
  }, [plan.data, hydrated])

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const timeline = timelineText.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const [head, ...rest] = l.split('|')
        const event = rest.join('|').trim()
        const m = head.match(/^(\d+)\s*[:：]\s*(.*)$/)
        return m ? { chapter: Number(m[1]), time: m[2].trim(), event } : { chapter: null, time: '', event: l }
      })
      await bookCoreApi.saveVolumePlan(novelId, volumeId, { sections, timeline, state })
      toast('ok', '卷纲已保存')
      await queryClient.invalidateQueries({ queryKey: ['volume-plan', novelId, volumeId] })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally { setBusy(false) }
  }

  return (
    <div className="panel" style={{ background: 'var(--bg-panel)', marginTop: 8 }}>
      <div className="row justify-between">
        <strong className="t3">卷纲四段</strong>
        <div className="row" style={{ gap: 4 }}>
          <button className={`sm${state === 'draft' ? ' primary' : ''}`} onClick={() => setState('draft')}>草稿</button>
          <button className={`sm${state === 'confirmed' ? ' primary' : ''}`} onClick={() => setState('confirmed')}>已确认</button>
          <button className="sm primary" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存卷纲'}</button>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
        {SECTIONS.map(([key, label]) => (
          <label key={key} className="t-small">
            {label}
            <textarea
              style={{ width: '100%', minHeight: 56, marginTop: 3 }}
              value={sections[key] ?? ''}
              onChange={(e) => setSections((s) => ({ ...s, [key]: e.target.value }))}
              placeholder={`填写${label}…`}
            />
          </label>
        ))}
      </div>
      <label className="t-small" style={{ display: 'block', marginTop: 8 }}>
        计划时间线（每行：章号: 时间 | 事件）
        <textarea
          style={{ width: '100%', minHeight: 50, marginTop: 3 }}
          value={timelineText}
          onChange={(e) => setTimelineText(e.target.value)}
          placeholder="1: 黄昏 | 苏晚送楠木盒"
        />
      </label>
      {error && <p className="t-small" style={{ color: 'var(--danger)' }}>{error}</p>}
    </div>
  )
}
