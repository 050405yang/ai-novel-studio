// @vitest-environment jsdom
// D159：新建书表单书名输入（可选）→ 提交传书名；留空不传，由服务端用灵感生成临时书名。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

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

afterEach(() => { cleanup(); vi.clearAllMocks() })

function renderPage(): ReturnType<typeof render> {
  apiMock.list.mockResolvedValue({ novels: [] })
  apiMock.jobs.mockResolvedValue({ jobs: [] })
  apiMock.create.mockResolvedValue({ id: 9, title: '临时书名' })
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <Routes>
          <Route path="/" element={<NovelListPage />} />
          <Route path="/novels/:id" element={<p>进入新书</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe('D159 新建书表单', () => {
  it('空书架时新建表单默认展开，有可选书名输入；填写书名后提交带上书名', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('还没有小说')).toBeTruthy())
    const titleInput = screen.getByLabelText('书名（可选）') as HTMLInputElement
    const inspInput = screen.getByPlaceholderText(/^例：/) as HTMLInputElement
    fireEvent.change(titleInput, { target: { value: ' 暗战 ' } })
    fireEvent.change(inspInput, { target: { value: '一个失业程序员的金融暗战' } })
    expect(screen.getByText('书名：暗战')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => expect(apiMock.create).toHaveBeenCalledWith('一个失业程序员的金融暗战', '暗战'))
  })

  it('留空书名时显示临时书名提示，提交时不传 title', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('还没有小说')).toBeTruthy())
    const inspInput = screen.getByPlaceholderText(/^例：/) as HTMLInputElement
    fireEvent.change(inspInput, { target: { value: '雨夜的旧书店里，林晚发现一本会自己续写结局的账本。' } })
    expect(screen.getByText(/临时书名：雨夜的旧书店里林晚发现一…/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await waitFor(() => expect(apiMock.create).toHaveBeenCalledWith('雨夜的旧书店里，林晚发现一本会自己续写结局的账本。', undefined))
  })

  it('两条要求随建书一次提交，输入法选字、长按与连按不会多建书', async () => {
    renderPage()
    await screen.findByText('还没有小说')
    const idea = screen.getByLabelText('一句灵感')
    const req = screen.getByLabelText('硬性要求（每行一条）')
    fireEvent.change(idea, { target: { value: '  故城的灯  ' } })
    fireEvent.change(req, { target: { value: ' 主角必须叫苏青\n\n禁止穿越 ' } })
    fireEvent.keyDown(idea, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(idea, { key: 'Enter', repeat: true })
    fireEvent.keyDown(idea, { key: 'Enter', keyCode: 229 })
    expect(apiMock.create).not.toHaveBeenCalled()
    let complete!: (value: { id: number }) => void
    apiMock.create.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve }))
    const submit = screen.getByRole('button', { name: '创建' })
    fireEvent.keyDown(idea, { key: 'Enter' })
    fireEvent.click(submit)
    await screen.findByText('创建中…')
    expect((req as HTMLTextAreaElement).disabled).toBe(true)
    expect(screen.queryByText('进入新书')).toBeNull()
    expect(apiMock.create).toHaveBeenCalledTimes(1)
    expect(apiMock.create).toHaveBeenCalledWith('故城的灯', undefined, [
      expect.objectContaining({ text: '主角必须叫苏青', enabled: true, level: 'must', keyword: '苏青', replaceWith: '苏青' }),
      expect.objectContaining({ text: '禁止穿越', enabled: true, level: 'must' })
    ])
    complete({ id: 12 })
    await screen.findByText('进入新书')
    expect(apiMock.patch).not.toHaveBeenCalled()
  })

  it('创建失败不离开页面、保留输入，能继续修改后重试', async () => {
    renderPage()
    await screen.findByText('还没有小说')
    apiMock.create.mockRejectedValueOnce(new Error('保存暂时失败'))
    const idea = screen.getByLabelText('一句灵感') as HTMLInputElement
    const req = screen.getByLabelText('硬性要求（每行一条）') as HTMLTextAreaElement
    fireEvent.change(idea, { target: { value: '误入城门' } })
    fireEvent.change(req, { target: { value: '禁用旁白' } })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await screen.findByText(/保存暂时失败/)
    expect(screen.queryByText('进入新书')).toBeNull()
    expect(idea.value).toBe('误入城门')
    expect(req.value).toBe('禁用旁白')
    fireEvent.change(req, { target: { value: '不使用长篇旁白' } })
    fireEvent.click(screen.getByRole('button', { name: '创建' }))
    await screen.findByText('进入新书')
    expect(apiMock.create).toHaveBeenCalledTimes(2)
    expect(apiMock.create).toHaveBeenLastCalledWith('误入城门', undefined, [
      expect.objectContaining({ text: '不使用长篇旁白' })
    ])
  })
})
