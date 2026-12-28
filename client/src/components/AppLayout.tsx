import { useEffect, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  House, BookOpenText, Brain, Clapperboard, Feather, Tags, Search, Settings,
  ChevronLeft, ChevronRight, ChevronDown, PanelLeft, ListChecks, Type, CircleHelp,
  Workflow, ShieldCheck, UsersRound, Gauge, Globe2, Database, Braces, WandSparkles,
  Bot, BarChart3, Hammer, Flame, BookMarked, Sparkles, KeyRound
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { novelApi, apiFetch } from '../api'
import { useToast } from './toastGlobal'
import { THEMES, applyTheme, getStoredTheme, type ThemePreference } from '../utils/theme'

// P11-2：全局侧栏（数据驱动 navGroups + 激活指示条 + 折叠持久化）
// UI 优化（2026-12-22）：标题栏品牌/当前书 chip/搜索入口、侧栏当前书卡/可折叠分组/主题快切。

interface NavItem {
  to: string
  label: string
  icon: LucideIcon
  requiresNovel?: boolean
  disabled?: boolean
  badge?: string
  /** 仅精确匹配该路径时高亮（工作台用：/novels/:id 的子路由由各自条目高亮） */
  exact?: boolean
}

interface NavGroup {
  title: string
  items: NavItem[]
}

const SIDEBAR_KEY = 'ai-novel.sidebar.collapsed'

function bookPath(novelId: number | null, path: string): string {
  return novelId ? `/novels/${novelId}${path}` : path
}

export function AppLayout(): React.JSX.Element {
  const navigate = useNavigate()
  const location = useLocation()
  const { toast } = useToast()
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === '1'
    } catch {
      return false
    }
  })
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({})
  const [themePref, setThemePref] = useState<ThemePreference>(() => getStoredTheme())

  const novelMatch = location.pathname.match(/\/novels\/(\d+)/)
  const novelId = novelMatch ? Number(novelMatch[1]) : null

  const [badgeReady, setBadgeReady] = useState(false)
  const [jobsOpen, setJobsOpen] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setBadgeReady(true), 500)
    return () => clearTimeout(timer)
  }, [])

  const jobsQuery = useQuery({
    queryKey: ['jobs'],
    queryFn: novelApi.jobs,
    enabled: badgeReady,
    refetchInterval: (query) => {
      const jobs = query.state.data?.jobs
      const active = jobs?.some((j) => j.status === 'running' || j.status === 'queued') ?? true
      return active ? 4000 : 15000
    }
  })
  const allJobs = jobsQuery.data?.jobs ?? []
  const failedCount = allJobs.filter((j) => j.status === 'failed').length
  const runningJobs = allJobs
    .filter((j) => j.status === 'running' || j.status === 'queued')
    .map((j) => ({ id: Number(j.id), type: String(j.type), progress: Number(j.progress ?? 0) }))

  // 当前书卡（标题/进度）——复用 ['novels'] 共享缓存，无书时不请求
  const novelsQuery = useQuery({
    queryKey: ['novels'],
    queryFn: novelApi.list,
    enabled: novelId !== null
  })
  // D160：跳过首启引导后，在侧栏给一条柔和提示（不弹窗轰炸），随时可去设置配置 Key
  const bootstrapQuery = useQuery({
    queryKey: ['bootstrap'],
    queryFn: async () => (await apiFetch('/settings/bootstrap')) as { hasApiKey?: boolean },
    staleTime: 30_000
  })
  const keyMissing = bootstrapQuery.data?.hasApiKey === false
  const currentBook = novelId ? (novelsQuery.data?.novels ?? []).find((n) => n.id === novelId) ?? null : null
  const bookPct = currentBook?.progressPct ?? null

  const navGroups: NavGroup[] = [
    {
      title: '创作',
      items: [
        { to: '/', label: '小说列表', icon: House },
        { to: '/help', label: '创作向导', icon: CircleHelp },
        { to: '/tasks', label: '任务中心', icon: ListChecks, badge: failedCount > 0 ? `F${failedCount}` : undefined },
        { to: '/follow-ups', label: '导演跟进', icon: Workflow },
        { to: bookPath(novelId, '/stats'), label: '写作统计', icon: BarChart3, requiresNovel: true },
        { to: bookPath(novelId, '/hub'), label: '创作中枢', icon: Brain },
        { to: bookPath(novelId, '/director'), label: '自动导演', icon: Clapperboard },
        { to: bookPath(novelId, '/chapters'), label: '章节执行', icon: BookOpenText }
      ]
    },
    {
      title: '提示词与技能',
      items: [
        { to: '/prompt-workbench', label: '提示词工作台', icon: Braces },
        { to: '/studio', label: '创造工坊', icon: WandSparkles },
        { to: '/forge', label: '要素工坊', icon: Hammer }
      ]
    },
    {
      title: '智能体',
      items: [
        { to: '/agents-library', label: '智能体库', icon: Bot },
        { to: '/titles', label: '标题工坊', icon: Type }
      ]
    },
    {
      title: '知识卡与题材',
      items: [
        { to: '/craft-cards', label: '知识卡库', icon: BookMarked },
        { to: '/genres', label: '流派管理', icon: Tags },
        { to: '/knowledge', label: '知识库', icon: Database },
        { to: '/book-analysis', label: '拆书', icon: Search },
        { to: '/reference', label: '参考书拆书', icon: Search }
      ]
    },
    {
      title: '角色与写法模板',
      items: [
        { to: novelId ? `/novels/${novelId}` : '/', label: '工作台（设定/世界/角色）', icon: PanelLeft, requiresNovel: true, exact: true },
        { to: '/base-characters', label: '基础角色库', icon: UsersRound },
        { to: '/style-engine', label: '写法引擎', icon: Feather },
        { to: '/story-modes', label: '推进模式库', icon: Gauge },
        { to: '/worlds', label: '世界样本库', icon: Globe2 },
        { to: '/anti-ai', label: '反 AI 规则', icon: ShieldCheck }
      ]
    },
    {
      title: '素材',
      items: [
        { to: '/inspirations', label: '灵感池', icon: Sparkles },
        { to: '/hotspots', label: '热点库', icon: Flame },
        { to: '/lexicon', label: '词料库', icon: BookMarked }
      ]
    },
    {
      title: '系统',
      items: [{ to: '/settings', label: '设置', icon: Settings }]
    }
  ]

  const toggleCollapsed = (): void => {
    setCollapsed((c) => {
      const next = !c
      try {
        localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }


  const openPalette = (): void => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
  }

  const pickTheme = (key: ThemePreference): void => {
    applyTheme(key)
    setThemePref(key)
  }

  const width = collapsed ? 64 : 232

  return (
    <div className="app-shell">
      <div className="titlebar">
        <span className="tb-brand">
          <span className="tb-brand-mark" aria-hidden="true"><Sparkles size={12} /></span>
          AI 小说创作工作台
        </span>
        <span className="tb-version">v{__APP_VERSION__}</span>
        {novelId && currentBook && (
          <button
            className="tb-book-chip"
            onClick={() => navigate(`/novels/${novelId}`)}
            title="返回本书工作台"
          >
            <BookOpenText size={12} />
            <span className="ellipsis">{currentBook.title || '未命名小说'}</span>
          </button>
        )}
        <button className="tb-search" onClick={openPalette} title="打开命令面板（Ctrl+K）">
          <Search size={13} />
          <span className="tb-search-text">搜索小说、页面与命令</span>
          <kbd>Ctrl K</kbd>
        </button>
        <span className="tb-spacer" />
        {runningJobs.length > 0 && (
          <div style={{ marginRight: 12, position: 'relative' }}>
            <button className="tb-job-pill" onClick={() => setJobsOpen((v) => !v)} title="查看运行中任务">
              <span className="dot" />
              AI 运行中{runningJobs.length > 1 ? `（${runningJobs.length}）` : ''} · {runningJobs[0].type === 'director' ? '自动导演' : runningJobs[0].type}
            </button>
            {jobsOpen && (
              <div className="panel" style={{ position: 'absolute', right: 0, top: 34, width: 270, zIndex: 'var(--z-dropdown)' as unknown as number, background: 'var(--bg-elevated)', padding: 12, boxShadow: 'var(--shadow-lg)' }}>
                <div className="row justify-between mb-2">
                  <strong className="t-small">运行中任务</strong>
                  <button className="sm" onClick={() => navigate('/tasks')}>任务中心 →</button>
                </div>
                {runningJobs.map((j) => (
                  <div key={j.id} className="mb-2">
                    <div className="row justify-between t-small">
                      <span>{j.type === 'director' ? '自动导演' : j.type} #{j.id}</span>
                      <span className="muted">{Math.round((j.progress ?? 0) * 100)}%</span>
                    </div>
                    <div className="progress" style={{ marginTop: 4 }}>
                      <div style={{ width: `${Math.min(100, (j.progress ?? 0) * 100)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="app-body">
        <aside className="sidebar" style={{ '--sidebar-w': `${width}px` } as React.CSSProperties}>
          <div className="sidebar-head">
            {!collapsed && (
              <button className="sm ghost" onClick={() => navigate('/')} title="返回小说列表" style={{ fontSize: 11 }}>
                {failedCount > 0 ? `任务中心有 ${failedCount} 条失败` : '墨砚工作台'}
              </button>
            )}
            <button className="sm ghost" onClick={toggleCollapsed} title={collapsed ? '展开侧栏' : '折叠侧栏'} aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}>
              {collapsed ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
            </button>
          </div>

          {!collapsed && novelId && (
            <button className="sidebar-book" onClick={() => navigate(`/novels/${novelId}`)} title="打开本书工作台">
              <span className="sidebar-book-cover">{(currentBook?.title || '书').slice(0, 1)}</span>
              <span className="sidebar-book-meta">
                <span className="sidebar-book-title" style={{ display: 'block' }}>{currentBook?.title || `当前书 #${novelId}`}</span>
                <span className="sidebar-book-sub" style={{ display: 'block' }}>
                  {currentBook
                    ? `${currentBook.progressLabel ?? `已完成 ${currentBook.chaptersDone} 章`}${currentBook.characters ? ` · ${currentBook.characters} 角色` : ''}`
                    : '正在载入…'}
                </span>
                {currentBook && bookPct !== null && (
                  <span className="progress" style={{ display: 'block', marginTop: 6, height: 3 }}>
                    <span style={{ display: 'block', height: '100%', width: `${bookPct}%`, background: 'var(--accent)', borderRadius: 2 }} />
                  </span>
                )}
              </span>
            </button>
          )}
          {!collapsed && !novelId && (
            <button className="sidebar-book sidebar-book-empty" onClick={() => navigate('/')}>
              未选择书籍 · 去书架
            </button>
          )}

          <div className="sidebar-scroll">
            {navGroups.map((g) => {
              const closed = !collapsed && closedGroups[g.title] === true
              const visibleItems = g.items
              return (
                <div key={g.title} className="nav-group">
                  {!collapsed && (
                    <button
                      className="nav-group-head"
                      onClick={() => setClosedGroups((m) => ({ ...m, [g.title]: !m[g.title] }))}
                      aria-expanded={!closed}
                      title={closed ? '展开分组' : '折叠分组'}
                    >
                      <span>{g.title}</span>
                      {closed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    </button>
                  )}
                  {collapsed && <div style={{ height: 1, background: 'var(--line-subtle)', margin: '6px 10px' }} />}
                  {!closed && visibleItems.map((item) => {
                    const active =
                      item.to === '/'
                        ? location.pathname === '/'
                        : item.exact
                          ? location.pathname === item.to
                          : location.pathname === item.to || location.pathname.startsWith(item.to + '/')
                    const needsNovel = item.requiresNovel && !novelId
                    const Icon = item.icon
                    return (
                      <button
                        key={item.label}
                        className={`nav-item${active ? ' active' : ''}${collapsed ? ' is-collapsed' : ''}`}
                        onClick={() => {
                          if (needsNovel) {
                            toast('info', '请先创建或选择一本小说')
                            navigate('/')
                            return
                          }
                          navigate(item.to)
                        }}
                        title={collapsed ? item.label : undefined}
                      >
                        <Icon size={15} />
                        <span className="nav-label">{item.label}</span>
                        {item.badge && <span className="nav-badge">{item.badge}</span>}
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>

          <div className="sidebar-foot">
            {!collapsed ? (
              <>
                {keyMissing && (
                  <button className="key-hint" onClick={() => navigate('/settings')} title="配置 API Key 后即可使用 AI 生成">
                    <KeyRound size={12} />
                    <span>未配置 API Key · 去设置</span>
                  </button>
                )}
                <div className="theme-dots" role="group" aria-label="快速切换主题">
                  {THEMES.map((t) => (
                    <button
                      key={t.key}
                      className={`theme-dot${themePref === t.key ? ' active' : ''}`}
                      style={{ background: `linear-gradient(135deg, ${t.preview[0]} 52%, ${t.preview[1]} 52%)` }}
                      title={`主题：${t.label}`}
                      aria-label={`主题 ${t.label}`}
                      onClick={() => pickTheme(t.key)}
                    />
                  ))}
                </div>
                <button className="sm ghost" onClick={() => navigate('/settings')} title="外观设置" style={{ padding: '2px 6px', fontSize: 11 }}>
                  <Settings size={12} />
                </button>
              </>
            ) : (
              <>
                {keyMissing && (
                  <button className="sm ghost" onClick={() => navigate('/settings')} title="未配置 API Key · 去设置" style={{ margin: '0 auto 4px' }}>
                    <KeyRound size={14} />
                  </button>
                )}
                <button className="sm ghost" onClick={() => navigate('/settings')} title="设置" style={{ margin: '0 auto' }}>
                  <Settings size={14} />
                </button>
              </>
            )}
          </div>
        </aside>

        <main className="main-scroll">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
