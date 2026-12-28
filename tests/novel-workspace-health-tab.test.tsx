// @vitest-environment jsdom
// P3-11：书内工作台「体检」入口（并入既有步骤导航，不新增导航爆炸）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const detailMock = vi.hoisted(() => vi.fn())
const consistencyIssuesMock = vi.hoisted(() => vi.fn())

vi.mock('../client/src/api', () => ({
  novelApi: {
    detail: detailMock,
    consistencyIssues: consistencyIssuesMock,
    consistencyTimeline: vi.fn(async () => ({ report: 'tl-report' })),
    consistencyLore: vi.fn(async () => ({ report: 'lore-report' })),
    consistencyRelation: vi.fn(async () => ({ report: 'rel-report' })),
    consistencyForeshadow: vi.fn(async () => ({ report: 'fs-report' })),
    consistencyDialogue: vi.fn(async () => ({ report: 'dlg-report' })),
    consistencyArc: vi.fn(async () => ({ report: 'arc-report' })),
    consistencyStyle: vi.fn(async () => ({ report: 'sty-report' }))
  },
  automationApi: { novelStatus: vi.fn(async () => ({ nextSteps: undefined })) },
  assetsApi: { convertBook: vi.fn() }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { NovelWorkspacePage } from '../client/src/pages/NovelWorkspacePage'

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('NovelWorkspacePage 体检入口（P3-11）', () => {
  it('步骤导航含「体检」，点击后显示 ConsistencyPanel 并可运行全书体检', async () => {
    detailMock.mockResolvedValue({
      novel: {
        id: 7, title: '体检书', status: 'working', framing: {}, constraints: [],
        charactersCount: 1, volumesCount: 1, chaptersCount: 2, analysesCount: 0, stylesCount: 0, agentsCount: 0
      }
    })
    consistencyIssuesMock.mockResolvedValue({ total: 0, issues: [], summary: { total: 0, byLevel: {}, bySource: {} } })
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
    await waitFor(() => expect(screen.getAllByText('体检').length).toBeGreaterThan(0))
    const navButtons = screen.getAllByText('体检')
    fireEvent.click(navButtons[0])
    await waitFor(() => expect(screen.getByText('运行全书体检')).toBeTruthy())
    fireEvent.click(screen.getByText('运行全书体检'))
    await waitFor(() => expect(screen.getByText('tl-report')).toBeTruthy())
  })
})
