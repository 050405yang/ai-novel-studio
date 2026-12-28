// @vitest-environment jsdom
// D163：设置页补 PageHeader（h1 + eyebrow）与供应商卡片式版式
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../client/src/api', () => ({ apiFetch: apiMock, getApiBaseUrl: () => '', setApiBaseUrl: () => undefined }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('../client/src/pages/settings/ModelRoutesPanel', () => ({ ModelRoutesPanel: () => null }))
vi.mock('../client/src/pages/settings/UsagePanel', () => ({ UsagePanel: () => null }))
vi.mock('../client/src/pages/settings/WritingPanel', () => ({ WritingPanel: () => null }))
vi.mock('../client/src/pages/settings/AppearancePanel', () => ({ AppearancePanel: () => null }))
vi.mock('../client/src/pages/settings/UpdatePanel', () => ({ UpdatePanel: () => null }))

import { SettingsPage } from '../client/src/pages/SettingsPage'

afterEach(() => { cleanup(); apiMock.mockReset() })

describe('SettingsPage（D163）', () => {
  it('有统一 PageHeader（h1 设置 + Settings eyebrow），供应商以卡片呈现且功能保留', async () => {
    apiMock.mockImplementation(async (path: string) => {
      if (path === '/settings/providers') {
        return { providers: [{ id: 1, name: '测试供应商', baseUrl: 'https://api.example.com/v1', hasKey: true }] }
      }
      return {}
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={qc}>
        <SettingsPage />
      </QueryClientProvider>
    )
    expect(screen.getByRole('heading', { level: 1, name: '设置' })).toBeTruthy()
    expect(screen.getByText('Settings')).toBeTruthy()
    expect(container.querySelector('.page-header')).toBeTruthy()
    expect(container.querySelector('.settings-layout')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('测试供应商')).toBeTruthy())
    const card = container.querySelector('.provider-card')
    expect(card).toBeTruthy()
    expect(card?.textContent).toContain('已配置 Key')
    expect(screen.getByRole('button', { name: '测试连接' })).toBeTruthy()
    expect(screen.getByLabelText('测试供应商 新 API Key')).toBeTruthy()
    expect(screen.getByRole('button', { name: /导入 OpenCode Go 网关/ })).toBeTruthy()
  })
})
