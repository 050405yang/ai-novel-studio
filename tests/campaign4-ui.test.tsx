// @vitest-environment jsdom
// 战役四（D170）：资产创建器手动填写可直接保存（无需 AI 草稿）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))
import { AssetCreator } from '../client/src/components/AssetCreator'

afterEach(() => cleanup())

describe('战役四 资产创建器手动保存', () => {
  it('手动模式无 AI 草稿也能保存（反AI 词库拆词）', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    const onSaved = vi.fn()
    render(
      <AssetCreator
        type="anti-ai" typeLabel="反 AI 词库" placeholder="粘贴" maxLen={8000}
        onSave={onSave} onSaved={onSaved}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /手动填写/ }))
    const ta = screen.getByPlaceholderText(/手动填写内容/)
    fireEvent.change(ta, { target: { value: '仿佛 缓缓' } })
    fireEvent.click(screen.getByRole('button', { name: /保存（手动也可直接保存）/ }))
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0]).toMatchObject({ words: ['仿佛', '缓缓'] })
    expect(onSaved).toHaveBeenCalled()
  })
})
