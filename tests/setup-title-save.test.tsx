// @vitest-environment jsdom
// D166：候选书名点选即 PATCH 落库；点选后 blur 不重复保存；手输 blur 保存不变；失败提示并可重试。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const apiMock = vi.hoisted(() => ({
  detail: vi.fn(),
  patch: vi.fn(),
  genres: vi.fn(),
  titles: vi.fn(),
  framing: vi.fn(),
  macro: vi.fn(),
  framingField: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: apiMock }))

import { SetupPanel } from '../client/src/workspace/SetupPanel'

const baseNovel = {
  id: 1,
  title: '临时书名',
  inspiration: '灵感',
  status: 'draft',
  genre: '',
  direction: [{ id: 'd1', scheme: { title: '方案甲', sellingPoint: '', genre: '', coreSetting: '', mainline: '', first30: '', readerFeeling: '' } }],
  titleGroup: [],
  framing: {}
}

function renderPanel(): ReturnType<typeof render> {
  apiMock.detail.mockResolvedValue({ novel: baseNovel })
  apiMock.patch.mockResolvedValue({ ok: true })
  apiMock.genres.mockResolvedValue({ genres: [] })
  apiMock.titles.mockResolvedValue({ titles: ['候选甲', '候选乙'] })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <SetupPanel novelId={1} />
    </QueryClientProvider>
  )
}

async function openTitles(): Promise<HTMLInputElement> {
  const input = await screen.findByPlaceholderText('确认书名')
  await waitFor(() => expect((input as HTMLInputElement).value).toBe('临时书名'))
  fireEvent.click(screen.getByText('方案甲'))
  await screen.findByRole('button', { name: '候选甲' })
  return input as HTMLInputElement
}

afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('D166 候选书名点选即保存', () => {
  it('点选候选立即 PATCH 一次并显示候选；随后 blur 不重复发', async () => {
    renderPanel()
    const input = await openTitles()
    const detailCallsBefore = apiMock.detail.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: '候选甲' }))
    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledTimes(1))
    expect(apiMock.patch).toHaveBeenCalledWith(1, { title: '候选甲' })
    expect(input.value).toBe('候选甲')
    await waitFor(() => expect(apiMock.detail.mock.calls.length).toBeGreaterThan(detailCallsBefore))
    fireEvent.blur(input)
    await new Promise((r) => setTimeout(r, 20))
    expect(apiMock.patch).toHaveBeenCalledTimes(1)
  })

  it('手输书名 blur 保存行为不变：第一次 blur 保存，第二次不重复', async () => {
    renderPanel()
    const input = await openTitles()
    fireEvent.change(input, { target: { value: '手输书名' } })
    fireEvent.blur(input)
    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledTimes(1))
    expect(apiMock.patch).toHaveBeenCalledWith(1, { title: '手输书名' })
    fireEvent.blur(input)
    await new Promise((r) => setTimeout(r, 20))
    expect(apiMock.patch).toHaveBeenCalledTimes(1)
  })

  it('保存失败显示错误并保留输入，可重试成功', async () => {
    renderPanel()
    const input = await openTitles()
    apiMock.patch.mockRejectedValueOnce(new Error('保存失败'))
    fireEvent.click(screen.getByRole('button', { name: '候选乙' }))
    await waitFor(() => expect(screen.getByText('保存失败')).toBeTruthy())
    expect(input.value).toBe('候选乙')
    fireEvent.click(screen.getByRole('button', { name: '候选乙' }))
    await waitFor(() => expect(apiMock.patch).toHaveBeenCalledTimes(2))
    expect(apiMock.patch).toHaveBeenLastCalledWith(1, { title: '候选乙' })
    await waitFor(() => expect(screen.queryByText('保存失败')).toBeNull())
  })
})
