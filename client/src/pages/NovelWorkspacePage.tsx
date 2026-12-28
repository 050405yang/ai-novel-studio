import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { novelApi, automationApi, assetsApi, bookCoreApi } from '../api'
import { ArrowRight, BookOpenText, Brain, ChevronDown, ChevronRight, Clapperboard, PenLine, RefreshCw } from 'lucide-react'
import { useConfirm } from '../components/useConfirm'
import { useToast } from '../components/toastGlobal'
import { ErrorMsg } from '../components/ErrorMsg'
import { SetupPanel } from '../workspace/SetupPanel'
import { ContractPanel } from '../workspace/ContractPanel'
import { BookBriefPanel } from '../components/BookBriefPanel'
import { NextActionBar } from '../components/StoryStatePanels'
import { ConstraintPanel } from '../workspace/ConstraintPanel'
import { WorldPanel } from '../workspace/WorldPanel'
import { CharacterPanel } from '../workspace/CharacterPanel'
import { VolumePanel } from '../workspace/VolumePanel'
import { AnalysisPanel } from '../workspace/AnalysisPanel'
import { StylePanel } from '../workspace/StylePanel'
import { AgentPanel } from '../workspace/AgentPanel'
import { ConsistencyPanel } from '../components/ConsistencyPanel'
import { CraftPanel } from '../components/CraftPanel'
import { RelationGraphPanel } from '../components/RelationGraphPanel'
import { AiStatusBar } from '../components/AiStatusBar'
import { STEPS, TOOL_TABS, STEP_GROUPS, groupOfTab, isKnownTab, type StepDef, type Tab } from '../utils/workspaceSteps'

type StepStatus = 'done' | 'current' | 'todo'

// v0.22.2：书级"下一步"引导卡——从 /status 取 nextSteps（服务端规则引擎），
// 解决"点进书本不知道该干什么"（书 25 命中：正文未写完 → 继续生产）
function NextStepCard({ novelId }: { novelId: number }): React.JSX.Element | null {
  const navigate = useNavigate()
  const status = useQuery({
    queryKey: ['novel-status', novelId],
    queryFn: () => automationApi.novelStatus(novelId),
    refetchInterval: 15000
  })
  const next = (status.data?.nextSteps as
    | { title: string; description: string; action?: { label: string; to: string } }
    | undefined)
  if (!next) return null
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 14px',
        marginBottom: 16,
        borderRadius: 'var(--radius-m)',
        border: '1px solid var(--accent)',
        background: 'var(--accent-soft)'
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <strong style={{ fontSize: 13 }}>{next.title}</strong>
        <span className="muted t-small" style={{ display: 'block', marginTop: 2 }}>
          {next.description}
        </span>
      </div>
      {next.action && (
        <button className="primary sm" onClick={() => navigate(next.action!.to)}>
          {next.action.label} <ArrowRight size={12} />
        </button>
      )}
    </div>
  )
}

// P19 ⑦：卡片化创作向导（横排卡片；全部完成后自动折叠，可手动展开）
function GuideStrip({
  steps,
  statusOf,
  onPick
}: {
  steps: StepDef[]
  statusOf: (key: Tab) => StepStatus
  onPick: (key: Tab) => void
}): React.JSX.Element {
  // v0.26.0（批次 B，审查 P2「三套引导冗余」）：默认收起——左侧步骤导航已是常驻层级，
  // 横排卡片仅按需展开查看，避免与步骤导航/NextStepCard 三层同屏
  const allDone = steps.every((s) => statusOf(s.key) === 'done')
  const [collapsed, setCollapsed] = useState<boolean>(true)
  if (collapsed) {
    const doneCount = steps.filter((s) => statusOf(s.key) === 'done').length
    return (
      <button
        className="sm"
        style={{ marginBottom: 16, color: allDone ? 'var(--ok)' : 'var(--text-dim)', borderColor: allDone ? 'var(--ok)' : 'var(--border)' }}
        onClick={() => setCollapsed(false)}
        title="点击展开流程卡片"
      >
        {allDone ? '✓ ' : ''}本书创作流程 {doneCount}/{steps.length} 步 · 点击展开
      </button>
    )
  }
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fit, minmax(120px, 1fr))`,
        gap: 8,
        marginBottom: 16
      }}
    >
      {steps.map((s, i) => {
        const st = statusOf(s.key)
        const Icon = s.icon
        return (
          <button
            key={s.key}
            onClick={() => onPick(s.key)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-start',
              gap: 4,
              padding: '10px 12px',
              borderRadius: 'var(--radius-m)',
              background: 'var(--bg-card)',
              border: `1px solid ${st === 'current' ? 'var(--accent)' : st === 'done' ? 'color-mix(in srgb, var(--ok) 35%, transparent)' : 'var(--border)'}`,
              cursor: 'pointer',
              textAlign: 'left'
            }}
          >
            <div className="row" style={{ gap: 6, width: '100%', justifyContent: 'space-between' }}>
              <span
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: 10,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 11,
                  flexShrink: 0,
                  background: st === 'done' ? 'color-mix(in srgb, var(--ok) 15%, transparent)' : st === 'current' ? 'var(--accent-soft)' : 'var(--bg-card)',
                  border: `1px solid ${st === 'done' ? 'var(--ok)' : st === 'current' ? 'var(--accent)' : 'var(--border)'}`
                }}
              >
                {st === 'done' ? '✓' : <Icon size={11} />}
              </span>
              <span className="muted" style={{ fontSize: 'var(--fs-11)' }}>{i + 1}/{steps.length}</span>
            </div>
            <strong style={{ fontSize: 12, color: st === 'done' ? 'var(--ok)' : 'var(--text)' }}>{s.label}</strong>
            <span className="muted t-small">{s.desc}</span>
          </button>
        )
      })}
    </div>
  )
}

export function NovelWorkspacePage(): React.JSX.Element {
  const { novelId } = useParams()
  const navigate = useNavigate()
  const id = Number(novelId)
  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState<Tab>(() => {
    const requested = searchParams.get('tab')
    return requested && isKnownTab(requested) ? requested : 'design'
  })
  // v0.22.0（审查 ALOW）：themed confirm 统一
  const [confirmFn, confirmDialog] = useConfirm()
  // D161：步骤分组默认只展开当前步所在组（写前/规划/质量）
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>(() => ({ [groupOfTab(tab)]: true }))

  const detail = useQuery({
    queryKey: ['novel', id],
    queryFn: () => novelApi.detail(id)
  })

  // P12 B4：tab 脏检查（未保存输入切换确认）
  const [dirty, setDirty] = useState(false)
  const switchTab = (next: Tab): void => {
    setOpenGroups((m) => ({ ...m, [groupOfTab(next)]: true }))
    if (dirty && next !== tab) {
      confirmFn({ title: '切换面板', message: '当前面板有未保存的输入，切换将丢弃。继续？', confirmText: '切换', danger: true, action: () => { setDirty(false); setTab(next) } })
      return
    }
    setTab(next)
  }

  const n = detail.data?.novel
  const queryClient = useQueryClient()
  const { toast } = useToast()
  // B3（D125）：外部书 → 工作书转换（卷结构 + 方向 + 激活）
  const [converting, setConverting] = useState(false)
  const [completing, setCompleting] = useState(false)

  const toggleComplete = (): void => {
    if (completing || !n) return
    const isDone = n.status === 'done' || Boolean(n.completedAt)
    confirmFn({
      title: isDone ? '取消完本' : '确认完本',
      message: isDone ? '取消完本后本书恢复为写作中，可继续编辑与生成。继续？' : '确认将本书标记为已完本？之后可随时取消完本。',
      confirmText: isDone ? '取消完本' : '确认完本',
      danger: isDone,
      action: () => {
        setCompleting(true)
        void (isDone ? bookCoreApi.uncomplete(id) : bookCoreApi.complete(id))
          .then(() => {
            toast('ok', isDone ? '已取消完本' : '已确认完本')
            void queryClient.invalidateQueries({ queryKey: ['novel', id] })
            void queryClient.invalidateQueries({ queryKey: ['novels'] })
          })
          .catch((err) => toast('error', err instanceof Error ? err.message : String(err)))
          .finally(() => setCompleting(false))
      }
    })
  }

  const convertToWorkingBook = (): void => {
    if (converting || !n) return
    confirmFn({
      title: '转为工作书',
      message: '将基于已导入正文自动划分卷结构、提炼方向与梗概，并激活为可续写的工作书（章节转为已写而可被整书直塞）。世界观/角色/写法可在工作区各面板按需补充。继续？',
      confirmText: '转换',
      danger: true,
      action: () => {
        setConverting(true)
        void assetsApi
          .convertBook(id, ['volume', 'direction', 'activate'])
          .then(() => {
            toast('ok', '已转为工作书：卷结构/方向已生成，章节已视为已写')
            void queryClient.invalidateQueries({ queryKey: ['novel', id] })
          })
          .catch((err) => toast('error', err instanceof Error ? err.message : String(err)))
          .finally(() => setConverting(false))
      }
    })
  }

  // 步骤状态推断（done: 已有产物；current: 当前 tab；todo: 未就绪）
  const statusOf = (key: Tab): StepStatus => {
    if (key === tab) return 'current'
    if (!n) return 'todo'
    switch (key) {
      case 'design':
        return n.contractsReadiness ? (n.contractsReadiness.ready ? 'done' : 'todo') : (Object.keys(n.framing ?? {}).length > 0 ? 'done' : 'todo')
      case 'setup':
        return Object.keys(n.framing ?? {}).length > 0 ? 'done' : 'todo'
      case 'constraints':
        return (n.constraints ?? []).some((c) => c.level === 'must') ? 'done' : 'todo'
      case 'world':
        return n.worldDone ? 'done' : 'todo'
      case 'characters':
        return (n.charactersCount ?? 0) > 0 ? 'done' : 'todo'
      case 'volumes':
        return (n.volumesCount ?? 0) > 0 ? 'done' : 'todo'
      case 'analysis':
        return (n.analysesCount ?? 0) > 0 ? 'done' : 'todo'
      case 'style':
        return (n.stylesCount ?? 0) > 0 ? 'done' : 'todo'
      case 'agents':
        return (n.agentsCount ?? 0) > 0 ? 'done' : 'todo'
      case 'health':
        return n.reviewRoundsCount !== undefined ? (n.reviewRoundsCount > 0 ? 'done' : 'todo') : ((n.chaptersDone ?? 0) > 0 ? 'done' : 'todo')
      case 'craft':
        return (n.analysesCount ?? 0) > 0 ? 'done' : 'todo'
      case 'relations':
        return n.relationsCount !== undefined ? (n.relationsCount > 0 ? 'done' : 'todo') : ((n.chaptersDone ?? 0) > 0 ? 'done' : 'todo')
    }
  }

  const metaOf = (key: Tab): string => {
    if (!n) return ''
    switch (key) {
      case 'characters':
        return n.charactersCount ? `${n.charactersCount} 名` : ''
      case 'design':
        return n.contractsReadiness ? `${n.contractsReadiness.confirmed}/${n.contractsReadiness.total} 已确认` : ''
      case 'volumes':
        return n.volumesCount ? `${n.volumesCount} 卷 · 共 ${n.chaptersCount ?? 0} 章` : ''
      case 'analysis':
        return n.analysesCount ? `${n.analysesCount} 次` : ''
      case 'style':
        return n.stylesCount ? `${n.stylesCount} 个` : ''
      case 'agents':
        return n.agentsCount ? `${n.agentsCount} 个` : ''
      default:
        return ''
    }
  }

  const stepByKey = new Map(STEPS.map((s) => [s.key, s] as const))
  return (
    <div className="workspace-shell">
      {/* 左：步骤导航（分组·状态点·当前竖条） */}
      <aside className="workspace-side">
        <div className="workspace-side-card">
          <div className="workspace-side-title">本书创作流程</div>
          {STEP_GROUPS.map((group) => {
            const open = openGroups[group.title] === true
            const hasCurrent = group.keys.includes(tab)
            const doneInGroup = group.keys.filter((k) => statusOf(k) === 'done').length
            return (
            <div key={group.title} className={`workspace-group${hasCurrent ? ' active-group' : ''}`}>
              <button
                className="workspace-group-head"
                aria-expanded={open}
                onClick={() => setOpenGroups((m) => ({ ...m, [group.title]: !open }))}
                title={open ? '收起分组' : '展开分组'}
              >
                <span>{group.title}</span>
                <span className="workspace-group-meta">{doneInGroup}/{group.keys.length}</span>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {open && group.keys.map((key) => {
                const s = stepByKey.get(key)
                if (!s) return null
                const st = statusOf(s.key)
                const Icon = s.icon
                return (
                  <button
                    key={s.key}
                    className={`workspace-step${st === 'current' ? ' active' : ''}${st === 'done' ? ' done' : ''}`}
                    onClick={() => switchTab(s.key)}
                    title={s.desc}
                  >
                    <span className="workspace-step-icon">{st === 'done' ? '✓' : <Icon size={12} />}</span>
                    <span className="workspace-step-label">{s.label}</span>
                    <span className="workspace-step-state">
                      {st === 'done' ? '已完成' : st === 'current' ? '当前' : '待推进'}
                      {metaOf(s.key) ? ` · ${metaOf(s.key)}` : ''}
                    </span>
                  </button>
                )
              })}
            </div>
            )
          })}
          <div className="workspace-tools">
            <div className="workspace-side-title" style={{ padding: '6px 8px 4px' }}>工具 / 参考</div>
            {TOOL_TABS.map((s) => {
              const Icon = s.icon
              const state = s.key === 'agents'
                ? (n?.agentsCount ? `${n.agentsCount} 个` : '未配置')
                : (n?.analysesCount ? `${n.analysesCount} 次` : '未拆书')
              return (
                <button
                  key={s.key}
                  className={`workspace-step${tab === s.key ? ' active' : ''}`}
                  onClick={() => switchTab(s.key)}
                  title={s.desc}
                >
                  <span className="workspace-step-icon"><Icon size={12} /></span>
                  <span className="workspace-step-label">{s.label}</span>
                  <span className="workspace-step-state">{state}</span>
                </button>
              )
            })}
          </div>
          <div className="workspace-side-quick">
            <button className="sm" onClick={() => navigate(`/novels/${id}/chapters`)}><BookOpenText size={13} /> 章节执行</button>
            <button className="sm" onClick={() => navigate(`/novels/${id}/director`)}><Clapperboard size={13} /> 自动导演</button>
            <button className="sm" onClick={() => navigate(`/novels/${id}/hub`)}><Brain size={13} /> 创作中枢</button>
          </div>
        </div>
      </aside>

      {/* 右：主工作区 */}
      <div className="workspace-main">
        <AiStatusBar novelId={id} />
        <div className="workspace-book-head">
          <div style={{ minWidth: 0 }}>
            {detail.isLoading && <h1 className="muted">加载中…</h1>}
            {detail.isError && (
              <ErrorMsg error={`加载失败：${String(detail.error)}`} onRetry={() => void detail.refetch()} />
            )}
            {n && <h1 className="workspace-book-title">{n.title || '未命名小说'}</h1>}
            {n && (
              <div className="workspace-book-meta">
                <span className="badge">{n.status === 'done' || n.completedAt ? '已完本' : (n.status ?? '...')}</span>
                {n.genre && <span className="badge plain">流派 · {n.genre}</span>}
                {n.chaptersDone ? <span>已写 {n.chaptersDone} 章</span> : null}
                {n.chaptersCount ? <span>共 {n.chaptersCount} 章</span> : null}
                {n.volumesCount ? <span>· {n.volumesCount} 卷</span> : null}
                {n.charactersCount ? <span>· {n.charactersCount} 角色</span> : null}
                {n.isExternal && <span className="badge warn">外部导入书（未转为工作书）</span>}
              </div>
            )}
          </div>
          <div className="workspace-book-actions">
            {n && (
              <button className="sm" onClick={toggleComplete} disabled={completing}>
                {n.status === 'done' || n.completedAt ? '取消完本' : '确认完本'}
              </button>
            )}
            {n?.isExternal && (
              <button className="sm primary" onClick={convertToWorkingBook} disabled={converting}>
                <RefreshCw size={12} className="icon-gap" />
                {converting ? '转换中…' : '转为工作书'}
              </button>
            )}
            <button className="sm primary" onClick={() => navigate(`/novels/${id}/chapters`)}>
              <PenLine size={13} className="icon-gap" />
              写下一章
            </button>
          </div>
        </div>

        {/* P19 ⑦：卡片化创作向导（默认折叠为进度；展开可横排点选） */}
        {n && (
          <GuideStrip
            steps={STEPS}
            statusOf={statusOf}
            onPick={switchTab}
          />
        )}

        {/* v0.22.2：书级"下一步"引导卡（用户进书不知道该干什么——指向当前最该做的动作） */}
        {n && <NextStepCard novelId={id} />}
        {/* 战役八（D177）：整本书 next-action 聚合（唯一主行动 + 阻塞项；不占 main 槽） */}
        <NextActionBar novelId={id} />

        {/* 三区导航（设计面 / 写作面 / 书内工具）：旧步骤入口全部保留 */}
        <div className="row" style={{ gap: 6, marginBottom: 12, flexWrap: 'wrap' }} role="tablist" aria-label="工作台三区">
          {([
            ['设计面', 'design'],
            ['写作面', 'health'],
            ['书内工具', 'style']
          ] as Array<[string, Tab]>).map(([label, target]) => (
            <button
              key={label}
              className={`sm${(['design', 'setup', 'constraints', 'world', 'characters', 'volumes'].includes(tab) && label === '设计面') || (['health', 'craft', 'relations'].includes(tab) && label === '写作面') || (['style', 'analysis', 'agents'].includes(tab) && label === '书内工具') ? ' primary' : ''}`}
              onClick={() => label === '写作面' ? navigate(`/novels/${id}/chapters`) : switchTab(target)}
            >
              {label}
            </button>
          ))}
          {n?.contractsReadiness && (
            <span className="muted t-small" style={{ alignSelf: 'center' }}>
              设计就绪度 {n.contractsReadiness.pct}%（已确认 {n.contractsReadiness.confirmed}/{n.contractsReadiness.total}，留白 {n.contractsReadiness.blank}）
            </span>
          )}
        </div>

        {tab === 'design' && (
          <>
            <ContractPanel novelId={id} />
            <BookBriefPanel novelId={id} />
          </>
        )}
        {tab === 'setup' && <SetupPanel novelId={id} onDirtyChange={setDirty} />}
        {tab === 'constraints' && <ConstraintPanel novelId={id} />}
        {tab === 'world' && <WorldPanel novelId={id} onDirtyChange={setDirty} />}
        {tab === 'characters' && <CharacterPanel novelId={id} />}
        {tab === 'volumes' && <VolumePanel novelId={id} />}
        {tab === 'analysis' && <AnalysisPanel novelId={id} />}
        {tab === 'style' && <StylePanel novelId={id} />}
        {tab === 'agents' && <AgentPanel novelId={id} />}
        {tab === 'health' && (
          <ConsistencyPanel novelId={id} onJump={(chapterId) => navigate(`/novels/${id}/chapters?chapter=${chapterId}`)} />
        )}
        {tab === 'craft' && <CraftPanel novelId={id} />}
        {tab === 'relations' && <RelationGraphPanel novelId={id} />}
      </div>
      {confirmDialog}
    </div>
  )
}
