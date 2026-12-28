import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpenText, Users, Map, Scale, Plus } from 'lucide-react'
import { novelApi, bookCoreApi, type WorldEntryData } from '../../api'
import type { ChapterSummary } from '../../types'
import { BookSearchPanel } from './BookSearchPanel'
import { ChapterListItem } from './ChapterListItem'
import { Loading } from '../../components/Loading'
import { ResourceRules } from './ResourceRules'
import type { ResourceDetail, ResourceTabKey } from './types'

// 战役二（D168）：左栏资源（章节/角色/设定/规则）可增改并写库；空态给可执行按钮；规则拆红线与写法
const TABS: Array<[ResourceTabKey, string, typeof BookOpenText]> = [
  ['chapters', '章节', BookOpenText],
  ['characters', '角色', Users],
  ['world', '设定', Map],
  ['rules', '规则', Scale]
]

export function ResourcePanel({
  novelId, hidden, chapters, loading, error, onRetry, selectedChapter, onSelectChapter,
  onShowDetail, onNewChapter, createBlocked, onOpenWorkspace, pendingChapterIds = []
}: {
  novelId: number
  hidden: boolean
  chapters: ChapterSummary[]
  loading: boolean
  error: unknown
  onRetry?: () => void
  selectedChapter: number | null
  onSelectChapter: (id: number) => void
  onShowDetail: (detail: ResourceDetail) => void
  createBlocked?: boolean
  onNewChapter: (defaultTitle?: string) => void
  onOpenWorkspace: () => void
  pendingChapterIds?: number[]
}): React.JSX.Element {
  const queryClient = useQueryClient()
  const [resourceTab, setResourceTab] = useState<ResourceTabKey>('chapters')
  const [error2, setError2] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const chars = useQuery({ queryKey: ['characters', novelId], queryFn: () => novelApi.characters(novelId), enabled: resourceTab === 'characters' })
  const world = useQuery({ queryKey: ['worldbook', novelId], queryFn: () => bookCoreApi.worldEntries(novelId), enabled: resourceTab === 'world' })

  // 角色新增/编辑
  const [newCharName, setNewCharName] = useState('')
  const [editCharId, setEditCharId] = useState<number | null>(null)
  const [editRole, setEditRole] = useState('')
  const [editPersonality, setEditPersonality] = useState('')
  // 设定新增/编辑
  const [newEntry, setNewEntry] = useState({ name: '', type: 'setting', description: '' })
  const [editEntryId, setEditEntryId] = useState<number | null>(null)
  const [editEntry, setEditEntry] = useState({ name: '', description: '' })

  const invalChars = (): void => { void queryClient.invalidateQueries({ queryKey: ['characters', novelId] }); void queryClient.invalidateQueries({ queryKey: ['novel', novelId] }) }
  const invalWorld = (): void => { void queryClient.invalidateQueries({ queryKey: ['worldbook', novelId] }); void queryClient.invalidateQueries({ queryKey: ['novel', novelId] }) }

  const addCharacter = async (): Promise<void> => {
    if (!newCharName.trim() || busy) return
    setBusy(true); setError2(null)
    try { await novelApi.characterCreate(novelId, { name: newCharName.trim(), status: 'roster' }); setNewCharName(''); invalChars() }
    catch (err) { setError2(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const saveCharacter = async (id: number): Promise<void> => {
    setBusy(true); setError2(null)
    try { await novelApi.characterPatch(novelId, id, { roleType: editRole, personality: editPersonality }); setEditCharId(null); invalChars() }
    catch (err) { setError2(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const addWorld = async (): Promise<void> => {
    if (!newEntry.name.trim() || busy) return
    setBusy(true); setError2(null)
    try { await bookCoreApi.worldEntryCreate(novelId, newEntry); setNewEntry({ name: '', type: 'setting', description: '' }); invalWorld() }
    catch (err) { setError2(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const saveWorld = async (id: number): Promise<void> => {
    setBusy(true); setError2(null)
    try { await bookCoreApi.worldEntryPatch(novelId, id, editEntry); setEditEntryId(null); invalWorld() }
    catch (err) { setError2(err instanceof Error ? err.message : String(err)) } finally { setBusy(false) }
  }
  const openEntry = (e: WorldEntryData): void => {
    setEditEntryId(e.id); setEditEntry({ name: e.name, description: e.description })
  }

  return (
    <div className="workspace-resource" style={{ borderRight: '1px solid var(--border)', padding: 12, overflowY: 'auto', background: 'var(--bg-panel)', display: hidden ? 'none' : undefined }}>
      <div style={{ marginBottom: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 4, marginBottom: 12 }}>
          {TABS.map(([k, label, Icon]) => (
            <button key={k} className={`nav-tab${resourceTab === k ? ' active' : ''}`} onClick={() => { setResourceTab(k); setError2(null) }}>
              <Icon size={12} className="icon-gap" />{label}
            </button>
          ))}
        </div>
        <div className="resource-actions">
          <button className="sm" disabled={createBlocked} title="手动新建空章节" onClick={() => onNewChapter(chapters.length === 0 ? '第一章' : `第${chapters.length + 1}章`)}>
            <Plus size={13} className="icon-gap" />新建章节
          </button>
          <button className="sm" onClick={onOpenWorkspace}>工作台</button>
        </div>
      </div>
      {error2 && <p className="t-small" style={{ color: 'var(--danger)' }}>{error2}</p>}

      {resourceTab === 'chapters' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <BookSearchPanel novelId={novelId} onSelectChapter={(cid) => onSelectChapter(cid)} />
          {chapters.map((c) => (
            <ChapterListItem key={c.id} c={c} selected={selectedChapter === c.id} pendingAi={pendingChapterIds.includes(c.id)} onSelect={() => onSelectChapter(c.id)} />
          ))}
          {loading && <Loading label="章节加载中…" lines={3} />}
          {error !== undefined && error !== null && <p className="muted" style={{ fontSize: 12, color: 'var(--danger)' }}>加载失败：{String(error)} {onRetry && <button className="sm" onClick={onRetry}>重试</button>}</p>}
          {!loading && !error && chapters.length === 0 && <p className="muted t-small">还没有章节，可直接新建第一章。</p>}
        </div>
      )}

      {resourceTab === 'characters' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {chars.isLoading && <p className="muted t-small">加载中…</p>}
          {(chars.data?.characters ?? []).length === 0 && !chars.isLoading && (
            <div className="panel" style={{ textAlign: 'center', padding: 10 }}>
              <p className="muted t-small">还没有角色。</p>
              <button className="sm primary" onClick={() => { setNewCharName('新角色'); }}>填入新角色名</button>
            </div>
          )}
          {(chars.data?.characters ?? []).map((c) => {
            const ex = c as unknown as Record<string, unknown>
            return (
              <div key={c.id} style={{ background: 'var(--bg-card)', borderRadius: 6, padding: '4px 8px' }}>
                <div className="row justify-between">
                  <button className="sm ghost" style={{ padding: 0 }} onClick={() => onShowDetail({ title: c.name, body: Object.entries(c.profile).map(([k, v]) => `${k}：${String(v)}`).join('\n') || String(ex.personality ?? '') })}>
                    {c.name} <span className="muted t-small">{String(ex.roleType ?? '')}</span>
                  </button>
                  <button className="sm" onClick={() => { setEditCharId(editCharId === c.id ? null : c.id); setEditRole(String(ex.roleType ?? '')); setEditPersonality(String(ex.personality ?? '')) }}>编辑</button>
                </div>
                {editCharId === c.id && (
                  <div className="col" style={{ gap: 3, marginTop: 4 }}>
                    <input placeholder="定位/角色类型" value={editRole} onChange={(e) => setEditRole(e.target.value)} />
                    <input placeholder="性格/人设" value={editPersonality} onChange={(e) => setEditPersonality(e.target.value)} />
                    <button className="sm primary" disabled={busy} onClick={() => void saveCharacter(c.id)}>保存角色</button>
                  </div>
                )}
              </div>
            )
          })}
          <div className="row" style={{ gap: 4, marginTop: 4 }}>
            <input className="flex-1" placeholder="新增角色名" value={newCharName} onChange={(e) => setNewCharName(e.target.value)} />
            <button className="sm primary" disabled={busy || !newCharName.trim()} onClick={() => void addCharacter()}>添加</button>
          </div>
        </div>
      )}

      {resourceTab === 'world' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {world.isLoading && <p className="muted t-small">加载中…</p>}
          {(world.data?.entries ?? []).length === 0 && !world.isLoading && (
            <div className="panel" style={{ textAlign: 'center', padding: 10 }}>
              <p className="muted t-small">还没有设定条目。</p>
              <button className="sm primary" onClick={() => setNewEntry({ ...newEntry, name: '新设定' })}>开始新增设定</button>
            </div>
          )}
          {(world.data?.entries ?? []).map((e) => (
            <div key={e.id} style={{ background: 'var(--bg-card)', borderRadius: 6, padding: '4px 8px' }}>
              <div className="row justify-between">
                <button className="sm ghost" style={{ padding: 0, textAlign: 'left' }} onClick={() => onShowDetail({ title: e.name, body: e.description })}>
                  <strong>{e.name}</strong> <span className="muted t-small">{e.type}</span>
                </button>
                <button className="sm" onClick={() => (editEntryId === e.id ? setEditEntryId(null) : openEntry(e))}>编辑</button>
              </div>
              {editEntryId === e.id && (
                <div className="col" style={{ gap: 3, marginTop: 4 }}>
                  <input value={editEntry.name} onChange={(ev) => setEditEntry({ ...editEntry, name: ev.target.value })} />
                  <textarea value={editEntry.description} onChange={(ev) => setEditEntry({ ...editEntry, description: ev.target.value })} style={{ minHeight: 46 }} />
                  <button className="sm primary" disabled={busy} onClick={() => void saveWorld(e.id)}>保存设定</button>
                </div>
              )}
            </div>
          ))}
          <div className="col" style={{ gap: 3, marginTop: 4 }}>
            <div className="row" style={{ gap: 3 }}>
              <input className="flex-1" placeholder="新设定/地点/势力名" value={newEntry.name} onChange={(e) => setNewEntry({ ...newEntry, name: e.target.value })} />
              <select value={newEntry.type} onChange={(e) => setNewEntry({ ...newEntry, type: e.target.value })} aria-label="条目类型">
                <option value="setting">设定</option><option value="rule">规则</option><option value="location">地点</option>
                <option value="faction">势力</option><option value="item">物品</option><option value="event">事件</option><option value="character">角色档案</option>
              </select>
            </div>
            <textarea placeholder="描述" value={newEntry.description} onChange={(e) => setNewEntry({ ...newEntry, description: e.target.value })} style={{ minHeight: 40 }} />
            <button className="sm primary" disabled={busy || !newEntry.name.trim()} onClick={() => void addWorld()}>新增设定</button>
          </div>
        </div>
      )}

      {resourceTab === 'rules' && <ResourceRules novelId={novelId} />}
    </div>
  )
}
