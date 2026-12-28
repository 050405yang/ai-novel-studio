// @vitest-environment jsdom
// D164：命令面板观感（带边框输入区 + 内嵌结果列表 + 键盘提示；快捷键与行为不变）
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const listMock = vi.hoisted(() => vi.fn(async () => ({ novels: [{ id: 3, title: '雨夜账本' }] })))
vi.mock('../client/src/api', () => ({ novelApi: { list: listMock } }))

import { CommandPalette } from '../client/src/components/CommandPalette'

function Where(): React.JSX.Element {
  const loc = useLocation()
  return <div data-testid="where">{loc.pathname}</div>
}

afterEach(() => { cleanup(); listMock.mockClear() })

describe('CommandPalette（D164）', () => {
  it('单一面板：输入区 + 内嵌结果列表 + 键盘操作提示；搜索并 Enter 跳转', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="*" element={<><CommandPalette open onClose={() => undefined} /><Where /></>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
    expect(screen.getByRole('dialog', { name: '命令面板' })).toBeTruthy()
    expect(container.querySelector('.command-panel .command-input-row input')).toBeTruthy()
    expect(container.querySelector('.command-results')).toBeTruthy()
    expect(container.querySelector('.command-foot')?.textContent).toContain('选择')
    expect(container.querySelector('.command-foot')?.textContent).toContain('打开')
    expect(container.querySelector('.command-foot')?.textContent).toContain('关闭')
    expect(screen.getByText('输入关键字搜索小说、页面与命令')).toBeTruthy()
    const input = screen.getByLabelText('搜索小说或页面')
    fireEvent.change(input, { target: { value: '设置' } })
    const option = await screen.findByRole('option', { name: /设置/ })
    expect(option.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/settings'))
  })

  it('搜索小说命中并显示无结果文案', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route path="*" element={<CommandPalette open onClose={() => undefined} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
    const input = screen.getByLabelText('搜索小说或页面')
    fireEvent.change(input, { target: { value: '雨夜' } })
    await waitFor(() => expect(screen.getByRole('option', { name: /雨夜账本/ })).toBeTruthy())
    fireEvent.change(input, { target: { value: '不存在的词' } })
    expect(screen.getByText('无匹配结果')).toBeTruthy()
  })
})
