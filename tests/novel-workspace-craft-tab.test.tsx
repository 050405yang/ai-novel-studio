// @vitest-environment jsdom
// P6-UI：书内工作台新增「创作辅助」tab（场景推演 + 事件规划）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const detailMock = vi.hoisted(() => vi.fn())
const sceneSimMock = vi.hoisted(() => vi.fn())
const eventPlanMock = vi.hoisted(() => vi.fn())

vi.mock('../client/src/api', () => ({
  novelApi: {
    detail: detailMock,
    craftSceneSim: sceneSimMock,
    craftEventPlan: eventPlanMock
  },
  automationApi: { novelStatus: vi.fn(async () => ({ nextSteps: undefined })) },
  assetsApi: { convertBook: vi.fn() }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { NovelWorkspacePage } from '../client/src/pages/NovelWorkspacePage'

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('NovelWorkspacePage 创作辅助 tab（P6-UI）', () => {
  it('步骤导航含「创作辅助」，点击后显示场景推演与事件规划并可运行', async () => {
    detailMock.mockResolvedValue({
      novel: {
        id: 7, title: '创作书', status: 'working', framing: {}, constraints: [],
        charactersCount: 1, volumesCount: 1, chaptersCount: 2, analysesCount: 0, stylesCount: 0, agentsCount: 0
      }
    })
    sceneSimMock.mockResolvedValue({
      ok: true,
      scenes: [{ index: 1, chapter: 1, sceneInChapter: 1, title: '第1章', startOffset: 0, endOffset: 10, text: '开头', wordCount: 2, timeHint: null, boundaryBy: 'chapter-start', cast: [], hasDialogue: false, hasConflict: false, hasTurn: false }],
      byChapter: [{ chapter: 1, scenes: 1, words: 2 }],
      problems: [],
      report: '场景推演'
    })
    eventPlanMock.mockResolvedValue({ ok: true, events: [], problems: [], suggestions: [], report: '事件规划' })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/novels/7']}>
          <Routes>
            <Route path="/novels/:novelId" element={<NovelWorkspacePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
    // D161：步骤按组收拢，先展开「质量」组
    const qualityHead = await screen.findByRole('button', { name: /质量/ })
    fireEvent.click(qualityHead)
    await waitFor(() => expect(screen.getAllByText('创作辅助').length).toBeGreaterThan(0))
    fireEvent.click(screen.getAllByText('创作辅助')[0])
    await waitFor(() => expect(screen.getByText('运行场景推演')).toBeTruthy())
    expect(screen.getByText('运行事件规划')).toBeTruthy()
    fireEvent.click(screen.getByText('运行场景推演'))
    await waitFor(() => expect(screen.getByText('共 1 场 · 1 章 · 无诊断')).toBeTruthy())
    fireEvent.click(screen.getByText('运行事件规划'))
    await waitFor(() => expect(screen.getByText(/共 0 条事件/)).toBeTruthy())
  })
})
