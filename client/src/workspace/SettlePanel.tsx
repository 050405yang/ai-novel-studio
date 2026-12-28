import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { settleApi, type SettleCandidateData } from '../api'
import { ErrorMsg } from '../components/ErrorMsg'
import { SettleExtract } from './SettleExtract'
import { SettleReview } from './SettleReview'
import { chapterLabel, kindLabel, STATUS, STATUS_OPTIONS } from './settleView'
import './settle.css'

type Props = { novelId: number }

export function SettleSection({ novelId }: Props): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <section className="panel settle">
      <div className="settle-row">
        <h2>沉淀提取</h2>
        <button data-testid="settle-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '收起提取与候选' : '提取已写章节设定'}
        </button>
        <span className="muted">从正文整理人物、伏笔和摘要，逐条决定是否收录。</span>
      </div>
      {open && <SettlePanel novelId={novelId} />}
    </section>
  )
}

export function SettlePanel({ novelId }: Props): React.JSX.Element {
  return <SettleBook key={novelId} novelId={novelId} />
}

function SettleBook({ novelId }: Props): React.JSX.Element {
  const [status, setStatus] = useState<SettleCandidateData['status']>('pending')
  const [chapter, setChapter] = useState('')
  const [kind, setKind] = useState('')
  const [refresh, setRefresh] = useState(0)
  const source = useQuery({
    queryKey: ['settle-chapters', novelId], queryFn: () => settleApi.chapters(novelId), refetchOnMount: 'always'
  })
  const chapters = useMemo(() => new Map(source.data?.chapters.map(c => [c.id, c])), [source.data])
  const candidates = useQuery({
    queryKey: ['settle-candidates', novelId], queryFn: () => settleApi.candidates(novelId, {}), refetchOnMount: 'always'
  })
  const list = candidates.data?.candidates ?? []
  const kinds = new Set(list.map(c => c.kind))
  // 只清除已从成功响应中消失的选项，避免下拉显示“所有”时列表仍按旧值过滤。
  if (source.isSuccess && chapter && !chapters.has(Number(chapter))) setChapter('')
  if (candidates.isSuccess && kind && !kinds.has(kind)) setKind('')
  const visible = list.filter(c => c.status === status && (!kind || c.kind === kind) && (!chapter || String(c.chapterId) === chapter))
    .sort((a, b) => b.id - a.id)
  const reset = (): void => {
    setStatus('pending')
    setChapter('')
    setKind('')
    setRefresh(n => n + 1)
  }
  return (
    <div className="settle settle-stack settle-panel" data-testid="settle-panel">
      {source.isPending && <p role="status">正在查找有正文的章节…</p>}
      {source.isError && <ErrorMsg error="暂时无法获取已写章节" onRetry={() => void source.refetch()} />}
      {source.isSuccess && !chapters.size && <p>还没有可提取的章节。先在章节编辑器里写下并保存一段正文。</p>}
      <SettleExtract novelId={novelId} chapters={chapters} readySource={source.isSuccess && !source.isFetching} onSubmit={reset} />
      <div className="settle-row settle-filters">
        <h3>候选资料</h3>
        <select data-testid="settle-status" aria-label="候选状态" value={status}
          onChange={e => setStatus(e.target.value as SettleCandidateData['status'])}>
          {STATUS_OPTIONS.map(s => <option value={s} key={s}>{STATUS[s]}（{list.filter(c => c.status === s).length}）</option>)}
        </select>
        <select aria-label="候选来源章节" value={chapter} onChange={e => setChapter(e.target.value)}>
          <option value="">所有章节</option>
          {Array.from(chapters.values(), c => <option key={c.id} value={c.id}>{chapterLabel(c)}</option>)}
        </select>
        <select aria-label="候选类别" value={kind} onChange={e => setKind(e.target.value)}>
          <option value="">所有类别</option>
          {Array.from(kinds, k => <option key={k} value={k}>{kindLabel(k)}</option>)}
        </select>
        <button className="sm" disabled={source.isFetching || candidates.isFetching} onClick={() => {
          setRefresh(n => n + 1)
          void source.refetch()
          void candidates.refetch()
        }}>刷新</button>
      </div>
      {candidates.isPending && <p role="status">正在读取候选…</p>}
      {candidates.isError && <ErrorMsg error="候选读取失败" onRetry={() => void candidates.refetch()} />}
      {candidates.isSuccess && !visible.length && (
        <div className="muted">
          {!list.length ? '还没有候选。选择已写章节，开始本地提取。' :
            chapter || kind ? '当前筛选条件下没有候选。' : '暂无' + STATUS[status] + '的候选。'}
        </div>
      )}
      {candidates.isSuccess && (
        <SettleReview key={[status, chapter, kind, refresh].join(':')}
          novelId={novelId} chapters={chapters} list={visible} />
      )}
    </div>
  )
}
