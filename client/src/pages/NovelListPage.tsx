import { useMemo, useState } from 'react'
import { ErrorMsg } from '../components/ErrorMsg'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { ArrowRight, BookOpen, BookOpenText, Library, PenLine, Plus, Search, TriangleAlert } from 'lucide-react'
import type { NovelSummary } from '../types'
import { novelApi, apiFetch } from '../api'
import { useToast } from '../components/toastGlobal'
import { useConfirm } from '../components/useConfirm'
import { EmptyState } from '../components/EmptyState'
import { PageHeader, SegmentedTabs, StatCard } from '../components/ui'
import { FadeIn } from '../components/ui/motion'
// v0.23.1（批次 B6）：主角名提取统一 utils（此前双实现且正则漂移）
import { useCreateNovel } from './useCreateNovel'
import { deriveTempTitle } from '../utils/novelTitle'

// 批次 B：相对时间（书卡「最近打开」展示——书架扫读时的关键上下文）
function relativeTime(value: string): string {
  const t = new Date(value).getTime()
  if (Number.isNaN(t)) return ''
  const min = Math.floor((Date.now() - t) / 60_000)
  if (min < 1) return '刚刚打开'
  if (min < 60) return `${min} 分钟前打开`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} 小时前打开`
  const d = Math.floor(h / 24)
  if (d < 30) return `${d} 天前打开`
  return `${new Date(t).toLocaleDateString()} 打开`
}

type ShelfFilter = 'all' | 'writing' | 'done' | 'empty'

export function NovelListPage(): React.JSX.Element {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const {
    inspiration, setInspiration, bookTitle, setBookTitle, hardReqs, setHardReqs,
    error, creating, submitCreate, submitOnEnter
  } = useCreateNovel()
  const [deleting, setDeleting] = useState<number | null>(null)
  // v0.24.4（A6）：演示书载入
  const [demoBusy, setDemoBusy] = useState(false)
  // P13 F1：主题化确认框
  const [confirmDelete, deleteDialog] = useConfirm()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ShelfFilter>('all')
  const [showCreate, setShowCreate] = useState(true)

  const novels = useQuery<{ novels: NovelSummary[] }>({
    queryKey: ['novels'],
    queryFn: novelApi.list
  })

  // P12 A2：失败任务徽章（有 failed job 的书显示"需恢复"）
  // v0.23.1（批次 E5）：统一共享 ['jobs'] 缓存（与 AppLayout/TasksPage/跟随页同源，轮询合并）
  const jobs = useQuery({
    queryKey: ['jobs'],
    queryFn: novelApi.jobs,
    refetchInterval: 6000
  })
  const failedNovelIds = new Set(
    (jobs.data?.jobs ?? []).filter((j) => j.status === 'failed').map((j) => Number(j.payload.novelId ?? 0)).filter(Boolean)
  )

  const sorted = useMemo(() => {
    return (novels.data?.novels ?? []).slice().sort((a, b) => {
      const ta = a.lastOpenedAt ? new Date(a.lastOpenedAt).getTime() : 0
      const tb = b.lastOpenedAt ? new Date(b.lastOpenedAt).getTime() : 0
      return tb - ta
    })
  }, [novels.data])

  // D158：完本以服务端目标章数/显式确认判定为准；0 章或未设目标的新书绝不显示「已完本/100%」
  const isDone = (n: NovelSummary): boolean => n.isDone === true
  const statusLabelOf = (n: NovelSummary): string =>
    n.statusLabel ?? (n.chaptersTotal === 0 ? '待规划' : isDone(n) ? '已完本' : '在写')
  const progressLabelOf = (n: NovelSummary): string =>
    n.progressLabel ?? (n.chaptersTotal > 0 ? `已完成 ${n.chaptersDone} 章` : '还没有章节')
  const counts = {
    all: sorted.length,
    writing: sorted.filter((n) => !isDone(n) && n.chaptersTotal > 0).length,
    done: sorted.filter(isDone).length,
    empty: sorted.filter((n) => n.chaptersTotal === 0).length
  }
  const needle = query.trim().toLowerCase()
  const visible = sorted.filter((n) => {
    if (filter === 'writing' && (isDone(n) || n.chaptersTotal === 0)) return false
    if (filter === 'done' && !isDone(n)) return false
    if (filter === 'empty' && n.chaptersTotal !== 0) return false
    if (!needle) return true
    return `${n.title}\n${n.inspiration}`.toLowerCase().includes(needle)
  })
  const recent = sorted[0] ?? null
  const totalWords = sorted.reduce((a, n) => a + n.chaptersDone, 0)

  return (
    <div className="page page-wide">
      <PageHeader
        icon={Library}
        eyebrow="Bookshelf"
        title="我的书架"
        description="从一句灵感开始，或继续手上的书。AI 会按设定、卷纲与写法一路陪你写到完本。"
        actions={
          <>
            {showCreate && <button className="sm" disabled={creating} onClick={() => setShowCreate(false)}>收起新建</button>}
            <button className="primary" disabled={creating} onClick={() => {
              setShowCreate(true)
              requestAnimationFrame(() => document.getElementById('new-book-inspiration')?.focus())
            }}>
              <Plus size={14} className="icon-gap" />
              新建小说
            </button>
          </>
        }
      />

      {showCreate && (
        <FadeIn>
          <div className="new-book-panel">
            <div className="row justify-between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <strong style={{ fontSize: 13 }}>开始新书：输入一句灵感</strong>
              <span className="muted t-small">创建后可随时在书工作区调整设定与写法</span>
            </div>
            <div className="new-book-row">
              <input
                className="flex-1"
                aria-label="书名（可选）"
                placeholder="书名（可选）：留空会用灵感生成临时书名，创建后可在「项目设定」修改"
                value={bookTitle}
                onChange={(e) => setBookTitle(e.target.value)}
                onKeyDown={submitOnEnter}
                disabled={creating}
              />
            </div>
            <div className="new-book-row">
              <input
                className="flex-1"
                placeholder="例：一个失业程序员获得能读取他人欲望的异能，进入金融暗战……"
                id="new-book-inspiration"
                aria-label="一句灵感"
                value={inspiration}
                onChange={(e) => setInspiration(e.target.value)}
                onKeyDown={submitOnEnter}
                disabled={creating}
              />
              <button
                className="primary"
                disabled={creating || !inspiration.trim()}
                onClick={submitCreate}
              >
                {creating ? '创建中…' : '创建'}
              </button>
            </div>
            {/* v0.15.0：硬性要求（每行一条，建书即设为硬约束——全链强制，产出自动校验） */}
            <textarea
              rows={2}
              placeholder="硬性要求（可选，每行一条）：主角必须叫 Jing / 不许虐主 / 系统金手指克制……"
              disabled={creating}
              aria-label="硬性要求（每行一条）"
              value={hardReqs}
              onChange={(e) => setHardReqs(e.target.value)}
              style={{ width: '100%', marginTop: 8, resize: 'vertical' }}
            />
            <div className="muted t-small" style={{ marginTop: 4 }}>
              硬性要求随新书一起保存。你可以在书工作区的「创作约束」里查看和修改。
            </div>
            <div className="muted t-small" style={{ marginTop: 4 }}>
              {bookTitle.trim()
                ? `书名：${bookTitle.trim()}`
                : inspiration.trim() && deriveTempTitle(inspiration)
                  ? `临时书名：${deriveTempTitle(inspiration)}（创建后可在「项目设定」里改）`
                  : '留空书名时会从灵感生成临时书名（最多约 12 字），创建后可在「项目设定」里改。'}
            </div>
            {error && <ErrorMsg error={error} />}
          </div>
        </FadeIn>
      )}

      {novels.isLoading && (
        <div className="col gap-2" aria-label="加载中">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton skeleton-text" style={{ width: `${88 - i * 18}%`, height: 18 }} />
          ))}
        </div>
      )}
      {novels.isError && <ErrorMsg error={`加载失败：${String(novels.error)}`} onRetry={() => void novels.refetch()} />}

      {novels.data?.novels.length === 0 && (
        <EmptyState
          icon={BookOpen}
          title="还没有小说"
          desc="点击「新建小说」，写下一句灵感就能开书。进入工作区后，可自行规划或请 AI 导演协助。也可以先打开演示书。"
          action={
            /* v0.24.4（A6）：演示书——零 LLM 的成品样例（1 卷 3 章 + 角色 + 世界观 + 伏笔） */
            <button
              className="primary"
              disabled={demoBusy}
              onClick={() => void (async () => {
                setDemoBusy(true)
                try {
                  await apiFetch('/novels/import-demo', { method: 'POST' })
                  toast('ok', '演示书已载入，可在「章节执行」浏览')
                  await queryClient.invalidateQueries({ queryKey: ['novels'] })
                } catch (e) {
                  toast('error', e instanceof Error ? e.message : String(e))
                } finally {
                  setDemoBusy(false)
                }
              })()}
            >
              {demoBusy ? '载入中…' : '载入演示书'}
            </button>
          }
        />
      )}

      {sorted.length > 0 && (
        <>
          {recent && (
            <div
              className="continue-card"
              role="button"
              tabIndex={0}
              onClick={() => navigate(`/novels/${recent.id}/chapters`)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/novels/${recent.id}/chapters`) } }}
            >
              <div className="continue-cover" aria-hidden="true">
                <span className="continue-cover-title">{(recent.title || '未').slice(0, 1)}</span>
                <span className="continue-cover-sub">{statusLabelOf(recent)}</span>
              </div>
              <div className="continue-main">
                <div className="continue-eyebrow">继续创作 · 最近打开</div>
                <div className="continue-title">{recent.title || '未命名小说'}</div>
                <div className="continue-desc">{recent.inspiration}</div>
                <div className="continue-meta">
                  <span className="badge">{progressLabelOf(recent)}</span>
                  {recent.characters > 0 && <span className="muted t-small">{recent.characters} 个角色</span>}
                  {recent.lastOpenedAt && <span className="muted t-small">{relativeTime(recent.lastOpenedAt)}</span>}
                </div>
              </div>
              <div className="continue-actions">
                <button className="primary" onClick={(e) => { e.stopPropagation(); navigate(`/novels/${recent.id}/chapters`) }}>
                  <BookOpenText size={14} className="icon-gap" />
                  继续写作
                </button>
                <button className="sm" onClick={(e) => { e.stopPropagation(); navigate(`/novels/${recent.id}`) }}>
                  打开工作台
                </button>
              </div>
            </div>
          )}

          <div className="stat-grid" style={{ marginBottom: 16 }}>
            <StatCard icon={Library} label="书架藏书" value={sorted.length} sub={`${counts.writing} 本在写 · ${counts.done} 本已完本`} />
            <StatCard icon={BookOpenText} label="已写章节合计" value={totalWords} sub="全部书籍已落库章节" tone="ok" />
            <StatCard icon={PenLine} label="最近创作" value={recent ? (recent.title || '未命名') : '—'} sub={recent?.lastOpenedAt ? relativeTime(recent.lastOpenedAt) : '还没有打开记录'} tone="accent" />
          </div>

          <div className="section-head">
            <div className="section-title">
              <BookOpen size={15} />
              全部作品
              <span className="muted t-small" style={{ fontWeight: 400 }}>共 {sorted.length} 本</span>
            </div>
            <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
              <SegmentedTabs
                ariaLabel="按状态筛选书籍"
                value={filter}
                onChange={setFilter}
                options={[
                  { key: 'all', label: '全部', count: counts.all },
                  { key: 'writing', label: '在写', count: counts.writing },
                  { key: 'done', label: '已完本', count: counts.done },
                  { key: 'empty', label: '待规划', count: counts.empty }
                ]}
              />
              <div className="row" style={{ gap: 6 }}>
                <Search size={14} className="muted" />
                <input
                  aria-label="搜索书籍"
                  placeholder="搜索书名 / 灵感"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  style={{ width: 180 }}
                />
              </div>
            </div>
          </div>

          {visible.length === 0 ? (
            <EmptyState icon={Search} title="没有匹配的作品" desc="换一个关键词或切回「全部」看看。" />
          ) : (
            <div className="book-grid ui-stagger">
              {visible.map((n) => {
                const pct = n.progressPct ?? null
                return (
                  <div
                    key={n.id}
                    className="book-card"
                    onClick={() => navigate(`/novels/${n.id}`)}
                  >
                    <div className="book-card-top">
                      <div className="book-cover" aria-hidden="true">{(n.title || '未').slice(0, 1)}</div>
                      <div className="flex-1" style={{ minWidth: 0 }}>
                        <div className="book-title">{n.title || '未命名小说'}</div>
                        <div className="book-desc">{n.inspiration}</div>
                        {pct !== null && (
                          <div className="book-progress-row">
                            <div className="progress flex-1">
                              <div style={{ width: `${pct}%` }} />
                            </div>
                            <span className="book-progress-pct">{pct}%</span>
                          </div>
                        )}
                        <div className="book-meta-line">
                          {progressLabelOf(n)}
                          {n.lastOpenedAt ? ` · ${relativeTime(n.lastOpenedAt)}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="book-card-foot">
                      <div className="row" style={{ gap: 4 }}>
                        <span className="badge">{statusLabelOf(n)}</span>
                        <span className="badge plain">角色 {n.characters}</span>
                        {failedNovelIds.has(n.id) && (
                          <button
                            className="sm"
                            style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
                            onClick={(e) => {
                              e.stopPropagation()
                              navigate(`/novels/${n.id}/director`)
                            }}
                          >
                            <TriangleAlert size={12} className="icon-gap" />
                            需恢复
                          </button>
                        )}
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        {/* v0.17.0（审查 A16）：外层不设 role，键盘进入靠内层按钮 */}
                        <button className="sm" onClick={(e) => { e.stopPropagation(); navigate(`/novels/${n.id}`) }}>
                          进入 <ArrowRight size={11} />
                        </button>
                        <button
                          className="danger sm"
                          disabled={deleting !== null}
                          onClick={(e) => {
                            e.stopPropagation()
                            confirmDelete({
                              title: '删除小说',
                              message: `确定删除《${n.title || '未命名小说'}》？该操作不可恢复。`,
                              confirmText: '删除',
                              danger: true,
                              action: () => {
                                setDeleting(n.id)
                                void novelApi
                                  .remove(n.id)
                                  .then(() => {
                                    toast('ok', '已删除')
                                    void queryClient.invalidateQueries({ queryKey: ['novels'] })
                                  })
                                  .catch((err) => {
                                    const msg = err instanceof Error ? err.message : String(err)
                                    toast('error', msg)
                                  })
                                  .finally(() => setDeleting(null))
                              }
                            })
                          }}
                        >
                          {deleting === n.id ? '删除中…' : '删除'}
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
      {deleteDialog}
    </div>
  )
}
