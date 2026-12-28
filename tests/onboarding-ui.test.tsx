// @vitest-environment jsdom
// D160：首启引导重做——默认选中推荐项、单一主 CTA、跳过入口、真实连接测试保留
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => vi.fn())
vi.mock('../client/src/api', () => ({ apiFetch: apiMock }))
import { Onboarding } from '../client/src/pages/Onboarding'

afterEach(() => { cleanup(); apiMock.mockReset() })

describe('Onboarding（D160）', () => {
  it('默认选中「推荐」的 OpenCode Go 网关；步骤1只有一个主 CTA，无重叠按钮', () => {
    render(<Onboarding onDone={() => undefined} />)
    const select = screen.getByLabelText(/步骤 1 \/ 3：选择模型供应商/) as HTMLSelectElement
    expect(select.value).toBe('opencode-go')
    expect(select.options[0].textContent).toContain('推荐')
    const primary = document.querySelectorAll('.onboarding-card button.primary')
    expect(primary.length).toBe(1)
    expect(primary[0].textContent).toContain('下一步')
    expect(screen.queryByText('先配置 API Key')).toBeNull()
    expect(screen.getByText('先跳过，稍后在设置里配')).toBeTruthy()
    // 步骤指示
    expect(document.querySelectorAll('.onboarding-step').length).toBe(3)
    expect(document.querySelector('.onboarding-step.active')?.textContent).toContain('选择模型供应商')
  })

  it('点击「先跳过，稍后在设置里配」调用持久化接口并回调 onSkip', async () => {
    apiMock.mockResolvedValue({ ok: true })
    const onSkip = vi.fn()
    render(<Onboarding onDone={() => undefined} onSkip={onSkip} />)
    fireEvent.click(screen.getByText('先跳过，稍后在设置里配'))
    await waitFor(() => expect(onSkip).toHaveBeenCalled())
    expect(apiMock).toHaveBeenCalledWith('/settings/onboarding/skip', { method: 'POST' })
  })

  it('保留真实连接测试：填写 Key → 保存并测试连接 → 连接成功', async () => {
    apiMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path === '/settings/providers' && !init?.method) return { providers: [] }
      if (path === '/settings/providers' && init?.method === 'POST') return { id: 7 }
      if (path === '/settings/test-connection') return { ok: true, reply: 'pong' }
      return {}
    })
    const onDone = vi.fn()
    render(<Onboarding onDone={onDone} />)
    fireEvent.change(screen.getByLabelText(/选择模型供应商/), { target: { value: 'deepseek' } })
    fireEvent.click(screen.getByRole('button', { name: /下一步：填写 API Key/ }))
    expect(screen.getByLabelText(/步骤 2 \/ 3：输入 API Key/)).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(screen.getByRole('button', { name: '保存并测试连接' }))
    await waitFor(() => expect(screen.getByText('✓ 连接测试通过')).toBeTruthy())
    expect(apiMock).toHaveBeenCalledWith('/settings/test-connection', expect.objectContaining({ method: 'POST' }))
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }))
    expect(onDone).toHaveBeenCalled()
  })
})
