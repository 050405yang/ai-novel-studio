// book-scoped skills panel: lists skills active for this novel (builtin + book override)
// data: GET /skills returns skills with novelId (0 = builtin); book skill overrides same-name builtin
import { useState } from 'react'
import { studioApi } from '../api'

interface SkillItem {
  id: number
  name: string
  description: string
  bodyMd?: string
  novelId?: number
  tags?: string
}

export function BookSkillsPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [rows, setRows] = useState<SkillItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [openName, setOpenName] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [fName, setFName] = useState('')
  const [fDesc, setFDesc] = useState('')
  const [fBody, setFBody] = useState('')

  const create = async (): Promise<void> => {
    const name = fName.trim()
    if (!name || busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      await studioApi.skillCreate({ name, description: fDesc, body_md: fBody, novel_id: novelId })
      setShowForm(false)
      setFName('')
      setFDesc('')
      setFBody('')
      await load(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const load = async (force = false): Promise<void> => {
    if ((busy && !force) || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const r = await studioApi.skills()
      const all = (r.skills ?? []) as unknown as SkillItem[]
      const viewed = new Map<string, SkillItem>()
      for (const s of all) {
        const owner = Number(s.novelId ?? 0)
        if (owner !== 0 && owner !== novelId) continue
        const prev = viewed.get(s.name)
        if (!prev) {
          viewed.set(s.name, s)
          continue
        }
        if (owner === novelId && Number(prev.novelId ?? 0) === 0) viewed.set(s.name, s)
      }
      setRows([...viewed.values()])
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  if (rows === null) {
    return (
      <div className="panel" style={{ padding: 12 }}>
        <button className="btn" disabled={busy || novelId <= 0} onClick={() => void load()}>
          {busy ? '...' : '\u67e5\u770b\u672c\u4e66\u6280\u80fd'}
        </button>
        {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>{error}</p>}
      </div>
    )
  }

  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <strong className="t-small">{'\u672c\u4e66\u6280\u6cd5\u6280\u80fd'}{rows.length}</strong>
        <div className="row gap-2" style={{ alignItems: 'center' }}>
          <button className="sm" onClick={() => setShowForm((v) => !v)}>
            {'\u65b0\u5efa\u672c\u4e66\u6280\u80fd'}
          </button>
          <button className="sm" onClick={() => void load()}>
            {'\u5237\u65b0'}
          </button>
        </div>
      </div>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>{error}</p>}
      {showForm && (
        <div className="col" style={{ gap: 4, marginTop: 8 }}>
          <input aria-label="skill-name" placeholder="\u540c\u540d\u5373\u8986\u76d6\u5185\u7f6e\u6280\u80fd\u540d" value={fName} onChange={(e) => setFName(e.target.value)} />
          <input aria-label="skill-desc" placeholder="\u89e6\u53d1\u63cf\u8ff0\uff08\u4ec0\u4e48\u65f6\u5019\u7528\uff09" value={fDesc} onChange={(e) => setFDesc(e.target.value)} />
          <textarea aria-label="skill-body" rows={4} placeholder="\u6280\u6cd5\u6b63\u6587" value={fBody} onChange={(e) => setFBody(e.target.value)} />
          <button className="sm" disabled={busy || !fName.trim()} onClick={() => void create()}>
            {'\u4fdd\u5b58\u672c\u4e66\u6280\u80fd'}
          </button>
        </div>
      )}
      <div className="col" style={{ gap: 6, marginTop: 8 }}>
        {rows.map((s) => {
          const mine = Number(s.novelId ?? 0) === novelId
          const open = openName === s.name
          return (
            <div key={`${s.id}`} className="panel" style={{ padding: '6px 8px' }}>
              <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                <strong className="t-small">{s.name}</strong>
                {mine && <span className="badge" style={{ color: 'var(--accent-bright)' }}>{'\u672c\u4e66\u81ea\u5b9a\u4e49'}</span>}
                <button className="sm" style={{ marginLeft: 'auto' }} onClick={() => setOpenName(open ? null : s.name)}>
                  {open ? '\u6536\u8d77' : '\u770b\u6b63\u6587'}
                </button>
              </div>
              <div className="muted t-small" style={{ marginTop: 3 }}>{s.description}</div>
              {open && s.bodyMd && (
                <pre className="t-small" style={{ whiteSpace: 'pre-wrap', marginTop: 6, marginBottom: 0, maxHeight: 260, overflow: 'auto' }}>
                  {s.bodyMd}
                </pre>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
