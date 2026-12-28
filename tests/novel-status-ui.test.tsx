// @vitest-environment jsdom
// D158：书架状态文案（0 章待规划 / 1 章无目标在写不显示已完本 100%）+ 空章节页主 CTA。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'

const apiMock = vi.hoisted(() => ({
  list: vi.fn(),
  jobs: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: apiMock, apiFetch: vi.fn() }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('../client/src/components/useConfirm', () => ({ useConfirm: () => [vi.fn(), null] }))

import { NovelListPage } from '../client/src/pages/NovelListPage'
import { EmptyChapterGuide } from '../client/src/pages/chapter/EmptyChapterGuide'

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('D158 书架状态', () => {
  it('1 章新书显示「在写 / 已完成 1 章」，0 章显示「待规划」，均不显示已完本/100%', async () => {
    apiMock.list.mockResolvedValue({
      novels: [
        {
          id: 1, title: '一章书', inspiration: '灵感一', status: 'draft', chaptersDone: 1, chaptersTotal: 1, characters: 0, lastOpenedAt: null,
          targetChapters: null, isDone: false, progressPct: null, progressLabel: '已完成 1 章', statusLabel: '在写'
        },
        {
          id: 2, title: '空书', inspiration: '灵感二', status: 'draft', chaptersDone: 0, chaptersTotal: 0, characters: 0, lastOpenedAt: null,
          targetChapters: null, isDone: false, progressPct: null, progressLabel: '还没有章节', statusLabel: '待规划'
        }
      ]
    })
    apiMock.jobs.mockResolvedValue({ jobs: [] })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NovelListPage />
        </MemoryRouter>
      </QueryClientProvider>
    )
    await waitFor(() => expect(screen.getAllByText('一章书').length).toBeGreaterThan(0))
    const cards = Array.from(container.querySelectorAll('.book-card')).map((el) => el.textContent ?? '')
    const oneCard = cards.find((t) => t.includes('一章书')) ?? ''
    const emptyCard = cards.find((t) => t.includes('空书')) ?? ''
    expect(oneCard).toContain('在写')
    expect(oneCard).toContain('已完成 1 章')
    expect(oneCard).not.toContain('已完本')
    expect(oneCard).not.toContain('100%')
    expect(emptyCard).toContain('待规划')
    expect(emptyCard).toContain('还没有章节')
    expect(emptyCard).not.toContain('已完本')
    expect(emptyCard).not.toContain('100%')
  })
})

describe('D158 空章节页主 CTA', () => {
  it('0 章：主 CTA「新建第一章」；有卷纲时出现「按卷纲生成章节清单」次按钮', () => {
    const onNew = vi.fn()
    const onVolumes = vi.fn()
    const { rerender } = render(
      <EmptyChapterGuide hasChapters={false} hasVolumes={false} busy={false} onNewChapter={onNew} onGenerateFromVolumes={onVolumes} />
    )
    fireEvent.click(screen.getByRole('button', { name: /新建第一章/ }))
    expect(onNew).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /按卷纲生成章节清单/ })).toBeNull()
    rerender(<EmptyChapterGuide hasChapters={false} hasVolumes busy={false} onNewChapter={onNew} onGenerateFromVolumes={onVolumes} />)
    fireEvent.click(screen.getByRole('button', { name: /按卷纲生成章节清单/ }))
    expect(onVolumes).toHaveBeenCalledTimes(1)
  })

  it('已有章但未选中：提示「选择左侧章节开始写作」并给「新建章节」', () => {
    const onNew = vi.fn()
    render(<EmptyChapterGuide hasChapters hasVolumes={false} busy={false} onNewChapter={onNew} onGenerateFromVolumes={vi.fn()} />)
    expect(screen.getByText('选择左侧章节开始写作')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /新建章节/ }))
    expect(onNew).toHaveBeenCalledTimes(1)
  })
})
