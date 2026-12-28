// 长期记忆面板（P0 熔炼）：作者级（跨书偏好：文风/决策/对话/灵感）+ 本书级（决定/事实/人物/剧情）。
// 支持手动记录、删除、从已确认事实与账本确定性沉淀（同步，幂等）。
import { useState } from 'react'
import { novelApi, type MemoryEntryData } from '../api'

const KIND_LABEL: Record<string, string> = {
  style: '文风', decision: '决策', dialogue: '对话', idea: '灵感',
  fact: '事实', character: '人物', plot: '剧情'
}
const AUTHOR_KINDS = ['style', 'decision', 'dialogue', 'idea']
const BOOK_KINDS = ['decision', 'fact', 'character', 'plot']

export function MemoryPanel({ novelId }: { novelId: number }): React.JSX.Element {
  const [entries, setEntries] = useState<MemoryEntryData[] | null>(null)
  const [filter, setFilter] = useState<'' | 'author' | 'book'>('')
  const [busy, setBusy] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [deleting, setDeleting] = useState<number | null>(null)
  const [owner, setOwner] = useState<'author' | 'book'>('book')
  const [kind, setKind] = useState('decision')
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async (ownerFilter: '' | 'author' | 'book' = filter): Promise<void> => {
    if (busy || novelId <= 0) return
    setBusy(true)
    setError(null)
    try {
      const r = await novelApi.memoryList(novelId, ownerFilter ? { owner: ownerFilter } : {})
      setEntries(r.entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const add = async (): Promise<void> => {
    if (busy || novelId <= 0) return
    const value = text.trim()
    if (!value) { setError('记忆内容不能为空'); return }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await novelApi.memoryAdd(novelId, { owner, kind, text: value })
      setText('')
      setNotice(`已记录${owner === 'author' ? '作者' : '本书'}记忆（${KIND_LABEL[kind] ?? kind}）`)
      const r = await novelApi.memoryList(novelId, filter ? { owner: filter } : {})
      setEntries(r.entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const sync = async (): Promise<void> => {
    if (syncing || novelId <= 0) return
    setSyncing(true)
    setError(null)
    try {
      const r = await novelApi.memorySync(novelId)
      setNotice(`已沉淀：事实 ${r.facts} 条 / 账本 ${r.ledger} 条（幂等去重）`)
      const list = await novelApi.memoryList(novelId, filter ? { owner: filter } : {})
      setEntries(list.entries)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSyncing(false)
    }
  }

  const remove = async (entry: MemoryEntryData): Promise<void> => {
    if (deleting !== null) return
    setDeleting(entry.id)
    setError(null)
    try {
      await novelApi.memoryDelete(novelId, entry.id)
      setEntries((prev) => (prev ? prev.filter((e) => e.id !== entry.id) : prev))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(null)
    }
  }

  const kinds = owner === 'author' ? AUTHOR_KINDS : BOOK_KINDS

  return (
    <div className="panel" style={{ marginTop: 14, padding: 14 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
        <strong className="t3">长期记忆（作者偏好 · 本书决定）</strong>
        <div className="row gap-2" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <select
            className="sm"
            aria-label="记忆归属筛选"
            style={{ fontSize: 11, width: 92 }}
            value={filter}
            disabled={busy || syncing}
            onChange={(e) => { const v = e.target.value as '' | 'author' | 'book'; setFilter(v); void load(v) }}
          >
            <option value="">全部</option>
            <option value="author">作者级</option>
            <option value="book">本书级</option>
          </select>
          <button className="sm" disabled={busy || syncing || novelId <= 0} onClick={() => void load()}>
            {busy ? '加载中…' : '查看记忆'}
          </button>
          <button className="sm" disabled={busy || syncing || novelId <= 0} onClick={() => void sync()}>
            {syncing ? '沉淀中…' : '同步事实/账本'}
          </button>
        </div>
      </div>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        作者级记忆跨书共享（写前注入「作者偏好」）；本书级记忆随书写前注入「本书决定与事实」（自动从已确认事实/账本沉淀，幂等去重；写前在上下文【长期记忆】段，可关）。
      </p>
      <div className="row gap-2" style={{ marginTop: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <select className="sm" aria-label="记忆归属" style={{ fontSize: 11, width: 82 }} value={owner} disabled={busy}
          onChange={(e) => { const v = e.target.value as 'author' | 'book'; setOwner(v); setKind(v === 'author' ? 'style' : 'decision') }}>
          <option value="book">本书级</option>
          <option value="author">作者级</option>
        </select>
        <select className="sm" aria-label="记忆类别" style={{ fontSize: 11, width: 72 }} value={kind} disabled={busy}
          onChange={(e) => setKind(e.target.value)}>
          {kinds.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
        <input
          className="sm"
          aria-label="记忆内容"
          placeholder={owner === 'author' ? '例如：文风偏好——少用四字套语，多用短句与动作' : '例如：本书决定——主角不能暴露重生秘密'}
          style={{ fontSize: 12, flex: '1 1 240px', minWidth: 160 }}
          value={text}
          disabled={busy || syncing}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void add() }}
        />
        <button className="sm" disabled={busy || syncing || novelId <= 0} onClick={() => void add()}>记录</button>
      </div>
      {error && <p className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {notice && <p className="t-small" style={{ color: 'var(--ok)', marginTop: 6 }}>{notice}</p>}
      {entries && entries.length === 0 && <p className="muted t-small" style={{ marginTop: 6 }}>还没有长期记忆——可手动记录，或点「同步事实/账本」。</p>}
      {entries && entries.length > 0 && (
        <div className="col" style={{ gap: 5, marginTop: 8 }}>
          {entries.slice(0, 40).map((e) => (
            <div key={e.id} className="panel" style={{ padding: '6px 8px' }}>
              <div className="row" style={{ gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="badge" style={{ color: e.owner === 'author' ? 'var(--accent-bright)' : 'var(--ok)' }}>
                  {e.owner === 'author' ? '作者' : '本书'} · {KIND_LABEL[e.kind] ?? e.kind}
                </span>
                {e.source && e.source !== 'manual' && <span className="muted t-small">{e.source}</span>}
                <button className="sm" style={{ marginLeft: 'auto' }} disabled={deleting !== null} onClick={() => void remove(e)}>
                  {deleting === e.id ? '删除中…' : '删除'}
                </button>
              </div>
              <div className="t-small" style={{ marginTop: 3, wordBreak: 'break-word' }}>{e.text}</div>
            </div>
          ))}
          {entries.length > 40 && <p className="muted t-small">… 还有 {entries.length - 40} 条</p>}
        </div>
      )}
    </div>
  )
}
