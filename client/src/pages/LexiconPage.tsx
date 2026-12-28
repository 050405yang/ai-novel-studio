import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BookMarked, FileText, Trash2 } from 'lucide-react'
import { materialsApi, type LexiconRow } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'
import { PageHeader } from '../components/ui'

// 全局素材：词料库（浏览 / 筛选 / 粘贴导入 / 删除）
const KIND_LABEL: Record<string, string> = {
  word: '词',
  phrase: '短语',
  sentence: '句',
  name: '名物',
  idea: '灵感'
}

export function LexiconPage(): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [error, setError] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [importing, setImporting] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [kind, setKind] = useState('')
  const [q, setQ] = useState('')

  const entries = useQuery({
    queryKey: ['lexicon'],
    queryFn: materialsApi.lexiconAll
  })

  const invalidate = (): void => void queryClient.invalidateQueries({ queryKey: ['lexicon'] })

  const importText = async (): Promise<void> => {
    if (importing || !text.trim()) return
    setImporting(true)
    setError(null)
    try {
      const r = await materialsApi.lexiconText(text)
      if (!r.ok) {
        const msg = `校验失败：${JSON.stringify(r.problems).slice(0, 200)}`
        setError(msg)
        toast('error', msg)
      } else {
        toast('ok', `已导入 ${r.imported} 条`)
        setText('')
      }
      invalidate()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      toast('error', msg)
    } finally {
      setImporting(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    if (busyId) return
    setBusyId(id)
    setError(null)
    try {
      await materialsApi.lexiconDelete(id)
      toast('ok', '已删除')
      invalidate()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      toast('error', msg)
    } finally {
      setBusyId(null)
    }
  }

  const needle = q.trim().toLowerCase()
  const rows: LexiconRow[] = (entries.data?.entries ?? []).filter((e) => {
    if (kind && e.kind !== kind) return false
    if (!needle) return true
    return [e.text, e.note, e.source, ...e.tags].join('\n').toLowerCase().includes(needle)
  })

  return (
    <div className="library-page">
      <PageHeader
        icon={BookMarked}
        eyebrow="Materials · Lexicon"
        title="词料库"
        description="全局素材：收录词 / 短语 / 句 / 名物 / 灵感等摘录级短条目（每条 ≤ 200 字），写章节时按命中自动进入上下文【素材参考】。"
      />
      <p className="library-intro">
        全局素材（不隶属某一本书）：收录词 / 短语 / 句 / 名物 / 灵感等摘录级短条目（每条 ≤ 200 字）。写章节时，标签或词条原文出现在本章标题/摘要/目标里的条目
        会自动进入上下文【素材参考】段（没命中不注入），也可经检索接口
        <code> GET /api/materials/lexicon?query=&amp;tags=&amp;kind= </code>
        按标签 / 类型 / 关键词手动取用。
      </p>
      {error && <ErrorMsg error={error} />}

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <strong className="t-small">
            粘贴导入（每行一条：词条 | 类型（词/短语/句/名物/灵感） | 标签（逗号分隔） | 来源 | 备注；后四项可省略）
          </strong>
          <button className="sm" disabled={importing || !text.trim()} onClick={() => void importText()}>
            <FileText size={13} className="icon-gap" />
            {importing ? '导入中…' : '导入文本'}
          </button>
        </div>
        <textarea
          aria-label="词料文本"
          style={{ width: '100%', minHeight: 96, marginTop: 8 }}
          placeholder={'例如：\n山雨欲来 | 短语 | 雨,氛围 | 古诗 | 出自「山雨欲来风满楼」\n锈迹斑斑的铜钥匙 | 名物 | 钥匙,道具'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={importing}
        />
      </div>

      <div className="filter-bar">
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="词料类型筛选">
          <option value="">全部类型</option>
          {Object.entries(KIND_LABEL).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <input
          style={{ width: 220 }}
          placeholder="筛选：词条 / 标签 / 备注 / 来源"
          aria-label="词料筛选"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {entries.data && (
          <span className="muted t-small">
            共 {entries.data.entries.length} 条{rows.length !== entries.data.entries.length ? `，显示 ${rows.length} 条` : ''}
          </span>
        )}
      </div>

      {entries.isLoading && <p className="muted">加载中…</p>}
      {entries.isError && <ErrorMsg error={entries.error instanceof Error ? entries.error.message : String(entries.error)} />}
      {entries.data && entries.data.entries.length === 0 && (
        <p className="muted t-small">还没有词条：粘贴文本导入一批（也可走 POST /api/materials/lexicon 传 JSON entries）。</p>
      )}
      {entries.data && entries.data.entries.length > 0 && rows.length === 0 && (
        <p className="muted t-small">当前筛选无命中。</p>
      )}
      <div className="asset-list ui-stagger">
        {rows.map((e) => (
          <div key={e.id} className="asset-card">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <strong className="asset-card-title">{e.text}</strong>
                <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                  <span className="badge">{KIND_LABEL[e.kind] ?? e.kind}</span>
                  {e.source && <span className="muted t-small">来源：{e.source}</span>}
                  {e.tags.map((t) => (
                    <span key={t} className="chip">
                      {t}
                    </span>
                  ))}
                </div>
                {e.note && (
                  <p className="muted t-small" style={{ margin: '6px 0 0' }}>
                    {e.note}
                  </p>
                )}
              </div>
              <button
                className="ghost sm"
                aria-label={`删除 ${e.text}`}
                disabled={busyId !== null}
                onClick={() => void remove(e.id)}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
