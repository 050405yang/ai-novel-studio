// @vitest-environment jsdom
// P4-UI：账本扩展面板（查看 + 显式同步入账）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({ consistencyLedger: vi.fn(), consistencyLedgerSync: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: apiMock }))
import { LedgerPanel } from '../client/src/components/LedgerPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

const entries = [
  { id: 1, novelId: 5, kind: 'relation', subject: '林昭', object: '苏晚', key: '林昭|苏晚', value: '7章', chapter: 3, note: '共现 5 窗', status: '共现', source: 'relation' }
]

describe('LedgerPanel（账本扩展）', () => {
  it('点击查看账本 → 展示条目与分类计数；按类别筛选传 kind', async () => {
    apiMock.consistencyLedger.mockResolvedValue({ novelId: 5, entries })
    render(<LedgerPanel novelId={5} />)
    expect(apiMock.consistencyLedger).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('查看账本'))
    await waitFor(() => expect(screen.getByText('林昭 × 苏晚')).toBeTruthy())
    expect(apiMock.consistencyLedger).toHaveBeenCalledWith(5, undefined)
    expect(screen.getByText('关系 1')).toBeTruthy()
    expect(screen.getByText('7章')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('账本类别'), { target: { value: 'arc' } })
    fireEvent.click(screen.getByText('查看账本'))
    await waitFor(() => expect(apiMock.consistencyLedger).toHaveBeenLastCalledWith(5, 'arc'))
  })

  it('同步账本 → POST sync 后刷新列表并显示同步结果', async () => {
    apiMock.consistencyLedgerSync.mockResolvedValue({ ok: true, total: 4, byKind: [{ kind: 'relation', count: 2 }, { kind: 'arc', count: 2 }], durationMs: 12 })
    apiMock.consistencyLedger.mockResolvedValue({ novelId: 5, entries })
    render(<LedgerPanel novelId={5} />)
    fireEvent.click(screen.getByText('同步账本'))
    await waitFor(() => expect(screen.getByText('已同步 4 条（关系 2 / 弧线 2）')).toBeTruthy())
    expect(apiMock.consistencyLedger).toHaveBeenCalledWith(5, undefined)
    expect(screen.getByText('林昭 × 苏晚')).toBeTruthy()
  })

  it('空账本提示 + 失败显示错误', async () => {
    apiMock.consistencyLedger.mockResolvedValue({ novelId: 5, entries: [] })
    render(<LedgerPanel novelId={5} />)
    fireEvent.click(screen.getByText('查看账本'))
    await waitFor(() => expect(screen.getByText(/账本为空/)).toBeTruthy())
    cleanup()
    apiMock.consistencyLedger.mockRejectedValue(new Error('boom'))
    render(<LedgerPanel novelId={5} />)
    fireEvent.click(screen.getByText('查看账本'))
    await waitFor(() => expect(screen.getByText('失败：boom')).toBeTruthy())
  })
})
