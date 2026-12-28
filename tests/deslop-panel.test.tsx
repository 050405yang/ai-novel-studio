// @vitest-environment jsdom
// P6-UI：去 AI 味工作台面板（只读诊断 + 改写 brief）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({ consistencyDeslop: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: apiMock }))
import { DeslopPanel } from '../client/src/pages/chapter/DeslopPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

const sample = {
  ok: true,
  checkedChapters: 2,
  chapters: 2,
  families: { template: { hits: 3, chapters: 2 } },
  instructions: [
    { family: 'template', label: '模板腔', loss: '句式像套子', fix: '删标记词', example: '他感到一阵紧张→他攥紧纸杯', hits: 3, chapters: 2, evidence: '第1章 模板句「否定-修正」×2' }
  ],
  passes: [{ no: 1, name: '去泛化', rule: '删抽象情绪总结' }],
  protect: ['人名/地名/数字原样保留'],
  level: { key: 'medium', label: '中度', maxDelete: 25, pass: '第 1 遍 + 第 2 遍（去书面化）' },
  brief: '# 去 AI 味改写 brief\n- 范围：2 章',
  report: '去味工作台：2 章'
}

describe('DeslopPanel（去 AI 味工作台）', () => {
  it('点击扫描 → 展示强度/指令/护清单；查看 brief 并复制', async () => {
    apiMock.consistencyDeslop.mockResolvedValue(sample)
    const onCopy = vi.fn()
    render(<DeslopPanel novelId={5} chapterId={9} onCopy={onCopy} />)
    expect(apiMock.consistencyDeslop).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('扫描 AI 味'))
    await waitFor(() => expect(screen.getByText('模板腔')).toBeTruthy())
    expect(apiMock.consistencyDeslop).toHaveBeenCalledWith(5, 'medium')
    expect(screen.getByText('建议强度：中度')).toBeTruthy()
    expect(screen.getByText('删除上限 ≤25%')).toBeTruthy()
    expect(screen.getByText('第1章 模板句「否定-修正」×2')).toBeTruthy()
    expect(screen.getByText('最小改法：删标记词')).toBeTruthy()
    // 强度切换后重新扫描传 light
    fireEvent.change(screen.getByLabelText('去 AI 味强度'), { target: { value: 'light' } })
    fireEvent.click(screen.getByText('重新扫描（1 条指令）'))
    await waitFor(() => expect(apiMock.consistencyDeslop).toHaveBeenLastCalledWith(5, 'light'))
    // 查看 brief / 复制
    fireEvent.click(screen.getByText('查看改写 brief'))
    expect(screen.getByText(/范围：2 章/)).toBeTruthy()
    fireEvent.click(screen.getByText('复制 brief'))
    expect(onCopy).toHaveBeenCalledWith(sample.brief)
  })

  it('无命中时提示 + 失败显示错误', async () => {
    apiMock.consistencyDeslop.mockResolvedValue({ ...sample, instructions: [], families: {} })
    render(<DeslopPanel novelId={5} />)
    fireEvent.click(screen.getByText('扫描 AI 味'))
    await waitFor(() => expect(screen.getByText(/确定性预检无命中/)).toBeTruthy())
    cleanup()
    apiMock.consistencyDeslop.mockRejectedValue(new Error('boom'))
    render(<DeslopPanel novelId={5} />)
    fireEvent.click(screen.getByText('扫描 AI 味'))
    await waitFor(() => expect(screen.getByText('失败：boom')).toBeTruthy())
  })
})
