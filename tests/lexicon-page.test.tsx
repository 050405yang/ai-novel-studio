// @vitest-environment jsdom
// 词料库页（LexiconPage）：列表加载 / 类型与文本筛选 / 粘贴导入 / 删除
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const apiMock = vi.hoisted(() => ({
  lexiconAll: vi.fn(),
  lexiconText: vi.fn(),
  lexiconDelete: vi.fn()
}))
vi.mock('../client/src/api', () => ({ materialsApi: apiMock }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

import { LexiconPage } from '../client/src/pages/LexiconPage'

afterEach(() => { cleanup(); vi.clearAllMocks() })

const wrap = (): React.JSX.Element => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <QueryClientProvider client={qc}>
      <LexiconPage />
    </QueryClientProvider>
  )
}

const rows = [
  { id: 'lex-0001', text: '山雨欲来', kind: 'phrase', tags: ['雨', '氛围'], source: '古诗', note: '出自「山雨欲来风满楼」' },
  { id: 'lex-0002', text: '锈迹斑斑的铜钥匙', kind: 'name', tags: ['钥匙', '道具'], source: '', note: '' }
]

describe('LexiconPage', () => {
  it('加载列表 → 类型/文本筛选', async () => {
    apiMock.lexiconAll.mockResolvedValue({ entries: rows })
    render(wrap())
    await waitFor(() => expect(screen.getByText('山雨欲来')).toBeTruthy())
    expect(screen.getByText('锈迹斑斑的铜钥匙')).toBeTruthy()
    expect(screen.getByText('共 2 条')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('词料类型筛选'), { target: { value: 'name' } })
    expect(screen.queryByText('山雨欲来')).toBeNull()
    expect(screen.getByText('锈迹斑斑的铜钥匙')).toBeTruthy()
    expect(screen.getByText('共 2 条，显示 1 条')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('词料类型筛选'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('词料筛选'), { target: { value: '风满楼' } })
    expect(screen.getByText('山雨欲来')).toBeTruthy()
    expect(screen.queryByText('锈迹斑斑的铜钥匙')).toBeNull()
  })

  it('粘贴导入走 /lexicon/text，失败展示校验问题；删除调用删除接口并刷新', async () => {
    apiMock.lexiconAll.mockResolvedValue({ entries: rows })
    apiMock.lexiconText.mockResolvedValue({ ok: true, imported: 1, problems: [] })
    apiMock.lexiconDelete.mockResolvedValue({ ok: true })
    render(wrap())
    await waitFor(() => expect(screen.getByText('山雨欲来')).toBeTruthy())

    const btn = (): HTMLButtonElement => screen.getByRole('button', { name: /导入文本/ }) as HTMLButtonElement
    expect(btn().disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('词料文本'), { target: { value: '剑光如雪 | 短语 | 剑,雪' } })
    expect(btn().disabled).toBe(false)
    fireEvent.click(btn())
    await waitFor(() => expect(apiMock.lexiconText).toHaveBeenCalledWith('剑光如雪 | 短语 | 剑,雪'))
    await waitFor(() => expect(apiMock.lexiconAll).toHaveBeenCalledTimes(2))

    // 校验失败：展示错误、不清空输入
    apiMock.lexiconText.mockResolvedValue({ ok: false, imported: 0, problems: [{ code: 'LEXICON_TEXT_REQUIRED', id: 'lex-0001' }] })
    fireEvent.change(screen.getByLabelText('词料文本'), { target: { value: ' | 短语' } })
    fireEvent.click(btn())
    await waitFor(() => expect(screen.getByText(/校验失败.*LEXICON_TEXT_REQUIRED/)).toBeTruthy())
    // 校验失败也会刷新列表（invalidate 在 if/else 之后统一调用）
    await waitFor(() => expect(apiMock.lexiconAll).toHaveBeenCalledTimes(3))

    fireEvent.click(screen.getByRole('button', { name: '删除 山雨欲来' }))
    await waitFor(() => expect(apiMock.lexiconDelete).toHaveBeenCalledWith('lex-0001'))
    await waitFor(() => expect(apiMock.lexiconAll).toHaveBeenCalledTimes(4))
  })
})
