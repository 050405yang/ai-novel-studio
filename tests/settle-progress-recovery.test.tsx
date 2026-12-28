// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SettlePanel } from '../client/src/workspace/SettlePanel'

const api = vi.hoisted(() => ({
  chapters: vi.fn(), candidates: vi.fn(), runs: vi.fn(), run: vi.fn(), runDetail: vi.fn(), settings: vi.fn()
}))
vi.mock('../client/src/api', () => ({ settleApi: api }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const chapter = { id: 10, title: '秋水', seq: 1, volumeId: 7, volumeTitle: '上卷' }
const row = { id: 41, chapterId: 10, evidenceQuote: '船来了。', result: { origin: 'local' }, kind: 'chapter_summary', status: 'pending' }
const done = { id: 5, status: 'done', total: 1, done: 1, scope: {}, progress: { created: 1 } }
const active = { ...done, status: 'running', done: 0, progress: {} }
const get = screen.getByTestId
const disabled = (id: string): boolean => (get(id) as HTMLButtonElement).disabled
const click = (id: string): void => { fireEvent.click(get(id)) }

function deferred() {
  let resolve!: (data: unknown) => void
  const promise = new Promise<unknown>(res => { resolve = res })
  return { promise, resolve }
}

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 1, gcTime: Infinity } } })
  const tree = (id: number) => <QueryClientProvider client={qc}><SettlePanel novelId={id} /></QueryClientProvider>
  const view = render(tree(1))
  return (id: number) => view.rerender(tree(id))
}

beforeEach(() => {
  vi.resetAllMocks()
  api.chapters.mockResolvedValue({ chapters: [chapter] })
  api.candidates.mockResolvedValue({ candidates: [row] })
  api.runs.mockResolvedValue({ runs: [] })
  api.settings.mockResolvedValue({ autoSettle: false })
})
afterEach(cleanup)

describe('中断后的提取进度和候选同步', () => {
  it('提交后切书，旧书的迟到响应不触发新书轮询或刷新', async () => {
    const pending = deferred()
    api.run.mockReturnValueOnce(pending.promise)
    api.candidates.mockImplementation(async id => ({ candidates: [{ ...row, id: 40 + id }] }))
    const book = mount()
    await screen.findByTestId('settle-chapter-10')
    click('settle-chapter-10')
    click('settle-llm-chapter_summary')
    await waitFor(() => expect(disabled('settle-run')).toBe(false))
    click('settle-run')
    await waitFor(() => expect(api.run).toHaveBeenCalledTimes(1))
    book(2)
    await screen.findByTestId('settle-item-42')
    await act(async () => pending.resolve({ run: done }))
    expect(screen.queryByTestId('settle-progress')).toBeNull()
    expect(screen.queryByTestId('settle-item-41')).toBeNull()
    expect(api.runDetail).not.toHaveBeenCalled()
    expect(api.candidates.mock.calls.map(args => args[0])).toEqual([1, 2])
    expect(api.run).toHaveBeenCalledTimes(1)
  })

  it('进度暂时不可读时保持锁定，手动重试只读详情，完成后刷新候选', async () => {
    api.runs.mockResolvedValue({ runs: [active] })
    api.candidates.mockResolvedValueOnce({ candidates: [] })
    api.runDetail.mockRejectedValueOnce(new Error('连接中断')).mockRejectedValueOnce(new Error('连接中断'))
      .mockResolvedValue({ run: done })
    mount()
    await screen.findByText(/暂时无法读取进度/)
    expect(disabled('settle-chapter-10')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByTestId('settle-item-41')
    expect(api.runDetail).toHaveBeenCalledTimes(3)
    expect(api.run).not.toHaveBeenCalled()
    expect(disabled('settle-chapter-10')).toBe(false)
  })

  it('旧候选先返回，最近任务随后已结束时能看到新候选', async () => {
    const pending = deferred()
    api.runs.mockReturnValueOnce(pending.promise)
    api.candidates.mockResolvedValueOnce({ candidates: [] })
    mount()
    await screen.findByText(/还没有候选/)
    await act(async () => pending.resolve({ runs: [done] }))
    await screen.findByTestId('settle-progress')
    await waitFor(() => expect(screen.queryByTestId('settle-item-41')).toBeTruthy())
    expect(api.run).not.toHaveBeenCalled()
  })

  it('首批候选迟于任务完成才返回，旧空列表不能覆盖刚完成的候选', async () => {
    const pending = deferred()
    api.runs.mockResolvedValue({ runs: [active] })
    api.candidates.mockReturnValueOnce(pending.promise)
    api.runDetail.mockResolvedValue({ run: done })
    mount()
    await waitFor(() => expect(get('settle-progress').getAttribute('data-status')).toBe('done'))
    await act(async () => pending.resolve({ candidates: [] }))
    await waitFor(() => expect(screen.queryByTestId('settle-item-41')).toBeTruthy())
    expect(api.run).not.toHaveBeenCalled()
  })

  it('中断项说明未自动重发，其他失败不承诺已经生成本地候选，也不泄露模型报错', async () => {
    api.runs.mockResolvedValue({ runs: [{ ...done, progress: {
      degraded: [
        { chapterId: 10, kind: 'chapter_summary', reason: 'interrupted' },
        { chapterId: 10, kind: 'character_relation', reason: 'gateway rejected：原文片段' }
      ]
    } }] })
    api.candidates.mockResolvedValue({ candidates: [] })
    mount()
    await waitFor(() => expect(get('settle-progress').textContent).toContain('未自动重发'))
    const text = get('settle-progress').textContent
    expect(text).toContain('中断')
    expect(text).not.toContain('AI 未能提取，已保留本地结果')
    expect(text).not.toContain('gateway')
    expect(text).not.toContain('原文片段')
    expect(api.run).not.toHaveBeenCalled()
  })
})
