// @vitest-environment jsdom
// 热点库页（HotspotsPage）：列表加载 / 联网采集（关键词必填校验）/ 粘贴导入 / 删除
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const apiMock = vi.hoisted(() => ({
  hotspotsAll: vi.fn(),
  hotspotsText: vi.fn(),
  hotspotDelete: vi.fn(),
  hotspotCollect: vi.fn()
}))
vi.mock('../client/src/api', () => ({ materialsApi: apiMock }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { HotspotsPage } from '../client/src/pages/HotspotsPage'

afterEach(() => { cleanup(); vi.clearAllMocks() })

const wrap = (): React.JSX.Element => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={qc}>
      <HotspotsPage />
    </QueryClientProvider>
  )
}

describe('HotspotsPage', () => {
  it('加载列表 → 联网采集（百科源关键词必填）→ 展示采集报告并刷新列表', async () => {
    apiMock.hotspotsAll.mockResolvedValue({
      cards: [
        { id: 'h1', title: '县城文学又火了', source: 'baidu', date: '2026-12-21', category: 'society', url: 'https://example.com/h1', tags: ['社会', '梗'], note: '热度 12345' }
      ]
    })
    apiMock.hotspotCollect.mockResolvedValue({
      ok: true, source: 'baike', fetched: 3, added: 2, skipped: 1, total: 3, report: '百度百科「长安」：抓取 3 条，新增 2，跳过 1'
    })
    render(wrap())
    await waitFor(() => expect(screen.getByText('县城文学又火了')).toBeTruthy())
    expect(screen.getByText('热度 12345')).toBeTruthy()
    expect(screen.getAllByText('百度热搜').length).toBeGreaterThan(0)

    // 默认百度热搜（hot 源）：无需关键词即可采集
    fireEvent.change(screen.getByLabelText('采集源'), { target: { value: 'baike' } })
    const collectBtn = (): HTMLButtonElement => screen.getByRole('button', { name: /联网采集/ }) as HTMLButtonElement
    expect(collectBtn().disabled).toBe(true) // query 源未填关键词
    fireEvent.change(screen.getByLabelText('采集关键词'), { target: { value: '长安' } })
    expect(collectBtn().disabled).toBe(false)
    fireEvent.change(screen.getByLabelText('采集条数'), { target: { value: '99' } })
    fireEvent.click(collectBtn())
    await waitFor(() => expect(screen.getByText(/百度百科「长安」：抓取 3 条/)).toBeTruthy())
    expect(apiMock.hotspotCollect).toHaveBeenCalledWith({ source: 'baike', keyword: '长安', limit: 30 })
    await waitFor(() => expect(apiMock.hotspotsAll).toHaveBeenCalledTimes(2))
  })

  it('粘贴导入文本与删除卡片调用对应接口', async () => {
    apiMock.hotspotsAll.mockResolvedValue({
      cards: [
        { id: 'h1', title: '县城文学又火了', source: 'baidu', date: '2026-12-21', category: 'society', url: '', tags: [], note: '' }
      ]
    })
    apiMock.hotspotsText.mockResolvedValue({ ok: true, imported: 2, problems: [] })
    apiMock.hotspotDelete.mockResolvedValue({ ok: true })
    render(wrap())
    await waitFor(() => expect(screen.getByText('县城文学又火了')).toBeTruthy())

    const importBtn = screen.getByRole('button', { name: /导入文本/ }) as HTMLButtonElement
    expect(importBtn.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('热点文本'), { target: { value: '赛博许愿池 | 小红书 | 2026-12-20 | 梗' } })
    expect(importBtn.disabled).toBe(false)
    fireEvent.click(importBtn)
    await waitFor(() => expect(apiMock.hotspotsText).toHaveBeenCalledWith('赛博许愿池 | 小红书 | 2026-12-20 | 梗'))
    await waitFor(() => expect((screen.getByLabelText('热点文本') as HTMLTextAreaElement).value).toBe(''))

    fireEvent.click(screen.getByLabelText('删除 县城文学又火了'))
    await waitFor(() => expect(apiMock.hotspotDelete).toHaveBeenCalledWith('h1'))
  })
})
