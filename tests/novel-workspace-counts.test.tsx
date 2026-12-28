// @vitest-environment jsdom
// D166：工作台「已写 N 章」用 chaptersDone（不含 planned），步骤状态按已写章判断。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const detailMock = vi.hoisted(() => vi.fn())
const patchMock = vi.hoisted(() => vi.fn())
vi.mock('../client/src/api', () => ({
  novelApi: {
    detail: detailMock,
    patch: patchMock,
    genres: vi.fn(async () => ({ genres: [] })),
    titles: vi.fn(async () => ({ titles: [] })),
    framing: vi.fn(async () => ({ framing: {} })),
    macro: vi.fn(async () => ({ macro: {} })),
    framingField: vi.fn(async () => ({ framing: {} })),
    consistencyIssues: vi.fn(async () => ({ total: 0, issues: [], summary: { total: 0, byLevel: {}, bySource: {} } })),
    consistencyTimeline: vi.fn(async () => ({ report: '' })),
    consistencyLore: vi.fn(async () => ({ report: '' })),
    consistencyRelation: vi.fn(async () => ({ report: '' })),
    consistencyForeshadow: vi.fn(async () => ({ report: '' })),
    consistencyDialogue: vi.fn(async () => ({ report: '' })),
    consistencyArc: vi.fn(async () => ({ report: '' })),
    consistencyStyle: vi.fn(async () => ({ report: '' }))
  },
  automationApi: { novelStatus: vi.fn(async () => ({ nextSteps: undefined })) },
  assetsApi: { convertBook: vi.fn() }
}))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { NovelWorkspacePage } from '../client/src/pages/NovelWorkspacePage'

afterEach(() => { cleanup(); vi.clearAllMocks() })

function renderWorkspace(novel: Record<string, unknown>): ReturnType<typeof render> {
  detailMock.mockResolvedValue({ novel })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/novels/7']}>
        <Routes>
          <Route path="/novels/:novelId" element={<NovelWorkspacePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function stepButton(label: string): HTMLElement {
  const el = screen.getAllByText(label)[0]?.closest('button')
  if (!el) throw new Error(`找不到步骤 ${label}`)
  return el
}

describe('D166 工作台已写章节口径', () => {
  it('5 章仅 1 章 written：显示「已写 1 章」「共 5 章」，不出现「已写 5 章」；质量步骤已完成', async () => {
    renderWorkspace({
      id: 7, title: '混合书', status: 'working', framing: {}, constraints: [],
      charactersCount: 0, volumesCount: 1, chaptersCount: 5, chaptersDone: 1, analysesCount: 0, stylesCount: 0, agentsCount: 0
    })
    await waitFor(() => expect(screen.getByText('已写 1 章')).toBeTruthy())
    expect(screen.getByText('共 5 章')).toBeTruthy()
    expect(screen.queryByText('已写 5 章')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /质量/ }))
    await waitFor(() => expect(stepButton('体检')).toBeTruthy())
    expect(stepButton('体检').textContent).toContain('已完成')
    // D167：步骤完成态按真实产物判定——mock 中 analysesCount=0（无拆书/分析产物），创作辅助不再假完成
    expect(stepButton('创作辅助').textContent).toContain('待推进')
    expect(stepButton('关系图').textContent).toContain('已完成')
  })

  it('全部 planned（chaptersDone=0, chaptersCount=5）：不显示「已写」，质量步骤待推进', async () => {
    renderWorkspace({
      id: 7, title: '计划书', status: 'working', framing: {}, constraints: [],
      charactersCount: 0, volumesCount: 1, chaptersCount: 5, chaptersDone: 0, analysesCount: 0, stylesCount: 0, agentsCount: 0
    })
    await waitFor(() => expect(screen.getByText('共 5 章')).toBeTruthy())
    expect(screen.queryByText(/^已写 \d+ 章$/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /质量/ }))
    await waitFor(() => expect(stepButton('体检')).toBeTruthy())
    expect(stepButton('体检').textContent).toContain('待推进')
    expect(stepButton('创作辅助').textContent).toContain('待推进')
    expect(stepButton('关系图').textContent).toContain('待推进')
  })
})
