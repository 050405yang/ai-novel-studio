// P3-7（作者价值闭环）：统一问题清单面板——章节「检查」页签里的可行动清单。
// D162：早期书（少于 N 章）单章视图只展示本章可行动项；全书级项降级折叠进「全书体检」区（写够 N 章后启用）；
// 窄卡片改为「图标 + 短标题 + 证据原句 + 展开改法/技法」，默认收起。
import { useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Info, TriangleAlert } from 'lucide-react'
import { novelApi, studioApi } from '../../api'
import { findUniqueQuote, QUOTE_LOOKUP_HINT } from './hooks/useIssueEditor'

export interface ConsistencyIssueItem {
  id: string
  source: string
  code: string
  level: 'block' | 'warn' | 'info'
  chapter: number | null
  chapterId?: number | null
  message: string
  quote?: string
  fixHint: string
  /** 写后联动：对应的写作技法技能名（写前也注入同一份方法论） */
  skill?: string
  /** D162：全书级问题 */
  bookLevel?: boolean
  /** D162：早期书单章视图里降级折叠 */
  deferred?: boolean
  originalLevel?: 'block' | 'warn' | 'info'
}

interface IssuesMeta {
  earlyBook?: boolean
  earlyBookMinChapters?: number
  chapterCount?: number
}

const SOURCE_LABEL: Record<string, string> = {
  timeline: '时间线',
  lore: '设定',
  relation: '关系',
  foreshadow: '伏笔',
  dialogue: '对白',
  arc: '结构',
  style: '文风',
}

const LEVEL_STYLE: Record<string, { label: string; color: string }> = {
  block: { label: '硬伤', color: 'var(--danger)' },
  warn: { label: '警告', color: 'var(--warn)' },
  info: { label: '提示', color: 'var(--accent-bright)' },
}

export interface ChapterCheckFlow {
  content: string
  blocked: string | null
  nextLabel: string
  onEdit: (quote?: string) => void
  onNext: () => void
}

interface Props {
  flow?: ChapterCheckFlow
  modelBusy?: boolean
  novelId: number
  chapterId: number | null
  /** 把问题交给 AI 修（由页面接到 requestAi('polish', instruction, quote)） */
  onFix: (issue: ConsistencyIssueItem) => void
  /** 全书清单里跳到出问题的章节（由页面接 selectChapter(chapterId)） */
  onJumpToChapter?: (chapterId: number) => void
}

export function ConsistencyIssuesPanel(props: Props): React.JSX.Element {
  return <ChapterIssues key={[props.novelId, props.chapterId].join('/')} {...props} />
}

function ChapterIssues({ novelId, chapterId, onFix, onJumpToChapter, flow, modelBusy }: Props): React.JSX.Element {
  const lock = useRef(false)
  const scanned = useRef<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<ConsistencyIssueItem[] | null>(null)
  const [meta, setMeta] = useState<IssuesMeta>({})
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<'chapter' | 'book'>('chapter')
  // 写后联动：点「技法」看对应技能全文（与写前注入【本章写作技法】同一份）
  const [skillView, setSkillView] = useState<{ name: string; body: string } | null>(null)
  const [skillBusy, setSkillBusy] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [showBookSection, setShowBookSection] = useState(false)

  const openSkill = async (name: string): Promise<void> => {
    if (skillBusy) return
    if (skillView?.name === name) {
      setSkillView(null)
      return
    }
    setSkillBusy(name)
    try {
      const r = await studioApi.skills()
      const hit = (r.skills ?? []).find((s) => String(s.name) === name)
      setSkillView({ name, body: hit ? String(hit.bodyMd ?? '') : '（技能库里没有这个技能）' })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSkillBusy(null)
    }
  }

  const stale = issues !== null && scanned.current !== flow?.content
  const blocked = flow?.blocked || (scope === 'chapter' && !chapterId ? '请先选中要检查的章节' :
    scope === 'chapter' && flow && !flow.content.trim() ? '先写一段正文并保存，再检查本章' : null)
  const visible = !stale && !blocked && !busy ? issues : null

  const reset = (): void => {
    setIssues(null)
    setError(null)
    setExpanded({})
    setShowBookSection(false)
    setSkillView(null)
  }

  const scan = async (): Promise<void> => {
    if (lock.current || busy || novelId <= 0 || blocked || skillBusy !== null) return
    lock.current = true
    setBusy(true)
    reset()
    try {
      const r = await novelApi.consistencyIssues(novelId, scope === 'chapter' && chapterId ? { chapterId } : {})
      scanned.current = flow?.content
      setIssues(r.issues)
      setMeta({ earlyBook: r.earlyBook, earlyBookMinChapters: r.earlyBookMinChapters, chapterCount: r.chapterCount })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  const toggle = (id: string): void => setExpanded((m) => ({ ...m, [id]: !m[id] }))

  const renderIssue = (it: ConsistencyIssueItem, isDeferred = false): React.JSX.Element => {
    const lv = LEVEL_STYLE[it.level] ?? LEVEL_STYLE.info
    const Icon = it.level === 'info' ? Info : TriangleAlert
    const canFix = !isDeferred && it.quote !== undefined && it.quote.length > 0 && !!chapterId && (it.chapterId === chapterId || (scope === 'chapter' && it.chapterId == null))
    const open = expanded[it.id] === true
    const ambiguous = open && canFix && flow !== undefined && !findUniqueQuote(flow.content, it.quote ?? '')
    return (
      <div key={it.id} className={`panel issue-card${open ? ' is-open' : ''}${isDeferred ? ' is-deferred' : ''}`}>
        <div className="issue-head">
          <span className="issue-icon" style={{ color: lv.color }} aria-label={lv.label}>
            <Icon size={14} />
          </span>
          <div className="issue-main">
            <div className="issue-title">{it.message}</div>
            <div className="issue-meta">
              <span className="badge" style={{ color: lv.color }}>{lv.label}</span>
              <span className="badge">{SOURCE_LABEL[it.source] ?? it.source}</span>
              {it.bookLevel && <span className="badge plain">全书</span>}
              {it.chapter !== null && <span className="muted t-small">第 {it.chapter} 章</span>}
            </div>
            {it.quote && <div className="issue-quote">原句：{it.quote}</div>}
          </div>
        </div>
        <div className="issue-foot">
          <button
            className="sm issue-toggle"
            aria-expanded={open}
            onClick={() => toggle(it.id)}
            title={open ? '收起改法与技法' : '展开改法与技法'}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {open ? '收起' : it.skill ? '展开改法/技法' : '展开改法'}
          </button>
          {open && (
            <button
              className="sm"
              style={{ color: 'var(--accent-bright)', borderColor: 'var(--accent)' }}
              onClick={() => void openSkill(it.skill ?? '写前一致性自查')}
              disabled={skillBusy !== null}
              title="查看对应写作技法（写前注入的同一份方法论）"
            >
              {skillBusy === (it.skill ?? '写前一致性自查') ? '加载技法…' : `技法：${it.skill ?? '写前一致性自查'}`}
            </button>
          )}
        </div>
        {open && (
          <div className="issue-detail">
            <div className="issue-fix">改法：{it.fixHint}</div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
              {canFix && flow && <button className="sm" onClick={() => flow.onEdit(it.quote)}>定位原句</button>}
              {canFix && (
                <button
                  className="sm"
                  style={{ color: 'var(--accent-bright)', borderColor: 'var(--accent)' }}
                  disabled={busy || modelBusy || ambiguous}
                  onClick={() => onFix(it)}
                >
                  让 AI 修这句
                </button>
              )}
              {ambiguous && <span className="muted t-small">{QUOTE_LOOKUP_HINT}</span>}
              {!isDeferred && onJumpToChapter && it.chapterId != null && it.chapterId !== chapterId && (
                <button className="sm" onClick={() => onJumpToChapter(it.chapterId as number)}>
                  跳到第 {it.chapter ?? '?'} 章
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    )
  }

  const allIssues = visible ?? []
  const deferredIssues = allIssues.filter((i) => i.deferred === true)
  const activeIssues = allIssues.filter((i) => i.deferred !== true)
  const minChapters = meta.earlyBookMinChapters ?? 3

  return (
    <div className="workspace-section" style={{ background: 'var(--bg-card)', padding: 10 }}>
      <div className="row gap-2" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <strong style={{ fontSize: 12 }}>本地检查 · 一致性问题清单</strong>
        <select
          className="sm"
          style={{ fontSize: 11, width: 70 }}
          aria-label="扫描范围"
          value={scope}
          disabled={busy || skillBusy !== null}
          onChange={(e) => { reset(); setScope(e.target.value as 'chapter' | 'book') }}
        >
          <option value="chapter">本章</option>
          <option value="book">全书</option>
        </select>
      </div>
      <button className={visible || blocked ? 'sm' : 'primary sm'} data-testid="consistency-scan" style={{ width: '100%', marginTop: 6 }} disabled={busy || novelId <= 0 || !!blocked || skillBusy !== null} onClick={() => void scan()}>
        {busy ? '扫描中…' : stale ? '重新扫描' : visible ? `重新扫描（${visible.length} 条）` : '扫描一致性问题'}
      </button>
      <p className="muted t-small" style={{ marginTop: 6 }}>
        仅检查已保存的内容，无需模型。覆盖时间线、设定、关系、伏笔、对白、结构和文风。
      </p>
      {blocked && <p className="muted t-small" role="status">{blocked}</p>}
      {stale && !blocked && <p role="status" className="muted t-small">正文已修改，请重新扫描。</p>}
      {visible && scope === 'chapter' && flow && (
        <div className="col gap-2">
          <div role="status" className="t-small">{activeIssues.length > 0 ? '本章有 ' + activeIssues.length + ' 条建议，可逐条查看。' : '本次检查未发现本章问题，仍建议通读一遍。'}</div>
          <div className="row gap-2" style={{ flexWrap: 'wrap' }}>
            <button className={activeIssues.length ? 'primary sm' : 'sm'} onClick={() => flow.onEdit()}>回到正文修改</button>
            <button className={activeIssues.length ? 'sm' : 'primary sm'} onClick={flow.onNext}>{flow.nextLabel}</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="t-small" style={{ color: 'var(--danger)', marginTop: 6 }}>失败：{error}</p>}
      {visible && visible.length === 0 && (!flow || scope === 'book') && <p className="muted t-small" style={{ marginTop: 6 }}>没有发现问题 ✓</p>}
      {visible && visible.length > 0 && (
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          {activeIssues.map((it) => renderIssue(it))}
          {deferredIssues.length > 0 && (
            <div className="issues-book-block">
              <button
                className="issues-book-toggle"
                aria-expanded={showBookSection}
                onClick={() => setShowBookSection((v) => !v)}
              >
                {showBookSection ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>全书体检（写够 {minChapters} 章后启用）· {deferredIssues.length} 条提示</span>
              </button>
              {showBookSection && (
                <div className="col" style={{ gap: 6, marginTop: 6 }}>
                  <p className="muted t-small" style={{ margin: 0 }}>
                    当前 {meta.chapterCount ?? '?'} 章：全书级项先收在这里，不阻塞单章写作；写够 {minChapters} 章后再行动。
                  </p>
                  {deferredIssues.map((it) => renderIssue(it, true))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      {skillView && (
        <div className="panel" style={{ marginTop: 8, padding: 8, background: 'var(--bg-panel)' }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <strong className="t-small">写作技法：{skillView.name}</strong>
            <button className="sm" onClick={() => setSkillView(null)}>关闭</button>
          </div>
          <pre className="t-small" style={{ whiteSpace: 'pre-wrap', margin: '6px 0 0', maxHeight: 260, overflowY: 'auto' }}>
            {skillView.body}
          </pre>
        </div>
      )}
    </div>
  )
}
