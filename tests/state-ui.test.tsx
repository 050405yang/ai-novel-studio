// @vitest-environment jsdom
// 战役八（D177）：next-action 条 / 状态投影 / 写后轻检 / 别名候选队列（已有页签内，不占 main 槽）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

const mocks = vi.hoisted(() => ({
  nextAction: vi.fn(), stateProjection: vi.fn(), lightCheck: vi.fn(),
  aliasQueue: vi.fn(), adoptAlias: vi.fn(), dismissAlias: vi.fn()
}))
vi.mock('../client/src/api', () => ({ stateApi: mocks }))

import { NextActionBar, StateProjectionPanel, LightCheckPanel, AliasQueuePanel } from '../client/src/components/StoryStatePanels'

function wrap(ui: React.JSX.Element): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('战役八 前端面板（挂在已有工作台/统计页签内）', () => {
  it('next-action 条：显示唯一主行动、阶段、阻塞项与前往按钮', async () => {
    mocks.nextAction.mockResolvedValue({
      stage: 'review', totalChapters: 2, settledChapters: 1, activeChapterId: 2, activeChapterTitle: '第二章', warningCount: 1,
      nextAction: { key: 'review', label: '审读本章（确定性 + 8 维）', reason: '已有正文，下一步审读', tab: 'check', chapterId: 2 },
      blockers: [{ code: 'UNRESOLVED_BLOCKING', message: '有 1 条未裁决阻断项', fixHint: '到检查页处置', tab: 'check', chapterId: 2 }],
      command: { name: 'review', chapterId: 2, tab: 'check', note: '' }
    })
    wrap(<NextActionBar novelId={7} />)
    await waitFor(() => expect(screen.getByTestId('next-action-bar')).toBeTruthy())
    expect(screen.getByTestId('next-action-bar').textContent).toContain('审读本章')
    expect(screen.getByTestId('next-action-bar').textContent).toContain('已沉淀 1/2 章')
    expect(screen.getByTestId('next-action-blockers').textContent).toContain('未裁决阻断项')
    expect(screen.getByTestId('next-action-go')).toBeTruthy()
  })
  it('状态投影 + 轻检：显示截至章号、六类计数、告警；空实体有明确空态', async () => {
    mocks.stateProjection.mockResolvedValue({
      chapterNo: 2, counts: { character_state: 1, world_rule: 1, foreshadowing: 1, relationship: 0, timeline: 0, countdown_clock: 0 },
      entities: [{ kind: 'character_state', id: 'char:1', name: '林默', summary: '位置=青云宗', sourceChapter: 2, status: 'active' }],
      unknown: ['relationship'], warnings: ['伏笔 #3 回收早于埋设']
    })
    mocks.lightCheck.mockResolvedValue({ chapterId: 2, count: 1, note: '', issues: [{ code: 'ITEM_NOT_HELD', message: '「玉佩」不在已登记持有物中', evidence: '他拿出玉佩' }] })
    wrap(<><StateProjectionPanel novelId={7} /><LightCheckPanel novelId={7} /></>)
    await waitFor(() => expect(screen.getByTestId('state-projection-panel').textContent).toContain('截至第 2 章'))
    expect(screen.getByTestId('projection-count-character_state').textContent).toContain('1')
    expect(screen.getByTestId('state-projection-panel').textContent).toContain('林默')
    expect(screen.getByTestId('state-projection-panel').textContent).toContain('回收早于埋设')
    await waitFor(() => expect(screen.getByTestId('light-check-panel').textContent).toContain('ITEM_NOT_HELD'))
    expect(screen.getByTestId('light-check-panel').textContent).toContain('只警告')
  })
  it('别名候选队列：列出候选并点击采纳调用 API 后刷新', async () => {
    mocks.aliasQueue.mockResolvedValue({ pending: 1, candidates: [{ id: 3, name: '林默', targets: ['角色:林默', '角色:苏晚'], status: 'pending', adoptedTarget: '' }] })
    mocks.adoptAlias.mockResolvedValue({ ok: true })
    wrap(<AliasQueuePanel novelId={7} />)
    await waitFor(() => expect(screen.getByTestId('alias-candidate-3')).toBeTruthy())
    expect(screen.getByTestId('alias-queue-panel').textContent).toContain('林默')
    fireEvent.click(screen.getByTestId('alias-adopt-3'))
    await waitFor(() => expect(mocks.adoptAlias).toHaveBeenCalledWith(7, 3))
  })
})
