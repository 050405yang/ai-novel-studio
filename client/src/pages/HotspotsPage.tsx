import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Flame, DownloadCloud, FileText, Trash2 } from 'lucide-react'
import { materialsApi, type HotspotRow } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { useToast } from '../components/toastGlobal'
import { PageHeader } from '../components/ui'

// 全局素材：热点库（联网采集 / 粘贴导入 / 删除）
const CATEGORY_LABEL: Record<string, string> = {
  title: '标题',
  society: '社会',
  meme: '梗',
  history: '历史',
  other: '其他'
}

const SOURCES: Array<{ key: string; label: string; kind: 'hot' | 'query' }> = [
  { key: 'baidu', label: '百度热搜', kind: 'hot' },
  { key: 'toutiao', label: '头条热榜', kind: 'hot' },
  { key: 'zhihu', label: '知乎热榜', kind: 'hot' },
  { key: 'bilibili', label: 'B站热搜', kind: 'hot' },
  { key: 'tieba', label: '贴吧热议', kind: 'hot' },
  { key: 'baike', label: '百度百科', kind: 'query' },
  { key: 'meme', label: 'cnmeme热梗', kind: 'query' }
]

export function HotspotsPage(): React.JSX.Element {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [error, setError] = useState<string | null>(null)
  const [source, setSource] = useState('baidu')
  const [keyword, setKeyword] = useState('')
  const [limit, setLimit] = useState('10')
  const [collecting, setCollecting] = useState(false)
  const [report, setReport] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [importing, setImporting] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)

  const cards = useQuery({
    queryKey: ['hotspots'],
    queryFn: materialsApi.hotspotsAll
  })

  const invalidate = (): void => void queryClient.invalidateQueries({ queryKey: ['hotspots'] })

  const collect = async (): Promise<void> => {
    if (collecting) return
    setCollecting(true)
    setError(null)
    setReport(null)
    try {
      const n = Number.parseInt(limit, 10)
      const r = await materialsApi.hotspotCollect({
        source,
        keyword: keyword.trim() || undefined,
        limit: Number.isFinite(n) && n > 0 ? Math.min(n, 30) : undefined
      })
      setReport(r.report || `抓取 ${r.fetched} 条，新增 ${r.added}，跳过 ${r.skipped}`)
      toast('ok', `采集完成：新增 ${r.added} 条`)
      invalidate()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      toast('error', msg)
    } finally {
      setCollecting(false)
    }
  }

  const importText = async (): Promise<void> => {
    if (importing || !text.trim()) return
    setImporting(true)
    setError(null)
    try {
      const r = await materialsApi.hotspotsText(text)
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
      await materialsApi.hotspotDelete(id)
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

  const sourceLabel = (key: string): string => SOURCES.find((s) => s.key === key)?.label ?? key
  const needKeyword = SOURCES.find((s) => s.key === source)?.kind === 'query'

  return (
    <div className="library-page">
      <PageHeader
        icon={Flame}
        eyebrow="Materials · Hotspots"
        title="热点库"
        description="全局素材（不隶属某一本书）：联网采集只访问固定白名单源，只保存卡片摘要；也可粘贴纯文本每行一条导入。"
      />
      <p className="library-intro">
        全局素材（不隶属某一本书）：联网采集只访问固定白名单源（百度热搜 / 头条 / 知乎 / B站 / 贴吧 / 百度百科 / cnmeme），
        只保存卡片摘要不抓正文；也可粘贴纯文本每行一条导入。本页负责采集、导入与删除；写章节时，标签出现在本章标题/摘要/目标里的卡片
        会自动进入上下文【素材参考】段（没命中不注入），也可经检索接口
        <code> GET /api/materials/hotspots?query=&amp;tags=&amp;category= </code>
        按标签 / 关键词 / 分类 / 日期手动取用。
      </p>
      {error && <ErrorMsg error={error} />}

      <div className="panel" style={{ marginBottom: 12 }}>
        <div className="row" style={{ alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong className="t-small">联网采集</strong>
          <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="采集源" disabled={collecting}>
            {SOURCES.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
          <input
            style={{ width: 200 }}
            placeholder={needKeyword ? '关键词（必填：百科词条 / 热梗检索）' : '关键词（可选）'}
            value={keyword}
            aria-label="采集关键词"
            onChange={(e) => setKeyword(e.target.value)}
            disabled={collecting}
          />
          <input
            style={{ width: 80 }}
            aria-label="采集条数"
            value={limit}
            onChange={(e) => setLimit(e.target.value.replace(/[^0-9]/g, ''))}
            disabled={collecting}
          />
          <button className="primary sm" disabled={collecting || (needKeyword && !keyword.trim())} onClick={() => void collect()}>
            <DownloadCloud size={13} className="icon-gap" />
            {collecting ? '采集中…' : '联网采集'}
          </button>
        </div>
        {report && (
          <pre className="t-small muted" style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>
            {report}
          </pre>
        )}
      </div>

      <div className="panel" style={{ marginBottom: 14 }}>
        <div className="row" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <strong className="t-small">粘贴导入（每行一条：标题 | 来源 | 日期 | 标签（逗号分隔） | 备注；后四项可省略）</strong>
          <button className="sm" disabled={importing || !text.trim()} onClick={() => void importText()}>
            <FileText size={13} className="icon-gap" />
            {importing ? '导入中…' : '导入文本'}
          </button>
        </div>
        <textarea
          aria-label="热点文本"
          style={{ width: '100%', minHeight: 96, marginTop: 8 }}
          placeholder={'例如：\n县城文学又火了 | 微博 | 2026-12-21 | 社会,梗 | 话题热度高\n赛博许愿池 | 小红书 | 2026-12-20 | 梗'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={importing}
        />
      </div>

      {cards.isLoading && <p className="muted">加载中…</p>}
      {cards.isError && <ErrorMsg error={cards.error instanceof Error ? cards.error.message : String(cards.error)} />}
      {cards.data && cards.data.cards.length === 0 && (
        <p className="muted t-small">还没有热点卡片：先联网采集一批，或粘贴导入。</p>
      )}
      <div className="asset-list ui-stagger">
        {cards.data?.cards.map((c: HotspotRow) => (
          <div key={c.id} className="asset-card">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                {c.url ? (
                  <a href={c.url} target="_blank" rel="noreferrer" className="asset-card-title">
                    {c.title}
                  </a>
                ) : (
                  <strong className="asset-card-title">{c.title}</strong>
                )}
                <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                  <span className="badge">{sourceLabel(c.source)}</span>
                  <span className="badge">{CATEGORY_LABEL[c.category] ?? c.category}</span>
                  {c.date && <span className="muted t-small">{c.date}</span>}
                  {c.tags.map((t) => (
                    <span key={t} className="chip">
                      {t}
                    </span>
                  ))}
                </div>
                {c.note && (
                  <p className="muted t-small" style={{ margin: '6px 0 0' }}>
                    {c.note}
                  </p>
                )}
              </div>
              <button
                className="ghost sm"
                aria-label={`删除 ${c.title}`}
                disabled={busyId !== null}
                onClick={() => void remove(c.id)}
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
