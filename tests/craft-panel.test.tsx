// @vitest-environment jsdom
// P6-UI：创作辅助面板（场景推演 + 事件规划）的纯展示/交互测试
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({ craftSceneSim: vi.fn(), craftEventPlan: vi.fn(), craftPacing: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: apiMock }))
import { CraftPanel } from '../client/src/components/CraftPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('CraftPanel（创作辅助：场景推演 + 事件规划）', () => {
  it('场景推演点击运行 → 展示场次、诊断与人物；重新推演带章号', async () => {
    apiMock.craftSceneSim.mockResolvedValue({
      ok: true,
      scenes: [
        { index: 1, chapter: 1, sceneInChapter: 1, title: '第1章', startOffset: 0, endOffset: 20, text: '清晨，林昭走进青云山门。', wordCount: 9, timeHint: null, boundaryBy: 'chapter-start', cast: ['林昭'], hasDialogue: false, hasConflict: false, hasTurn: false }
      ],
      byChapter: [{ chapter: 1, scenes: 1, words: 9 }],
      problems: [{ code: 'SCENE_NO_CONFLICT', level: 'info', chapter: 1, scene: 1, detail: '第1章第1场无对话无冲突信号（静场）' }],
      report: '场景推演：共 1 场'
    })
    render(<CraftPanel novelId={7} />)
    expect(apiMock.craftSceneSim).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('运行场景推演'))
    await waitFor(() => expect(screen.getByText('共 1 场 · 1 章 · 1 条诊断')).toBeTruthy())
    expect(screen.getByText('人物：林昭')).toBeTruthy()
    expect(apiMock.craftSceneSim).toHaveBeenCalledWith(7, undefined)
    // 输入章号后重新推演带章号
    fireEvent.change(screen.getByLabelText('场景推演章号'), { target: { value: '3' } })
    fireEvent.click(screen.getByText('重新推演'))
    await waitFor(() => expect(apiMock.craftSceneSim).toHaveBeenLastCalledWith(7, 3))
  })

  it('事件规划点击运行 → 展示事件链、下章建议与诊断', async () => {
    apiMock.craftEventPlan.mockResolvedValue({
      ok: true,
      events: [
        { id: 'te:1', kind: 'timeline', chapter: 1, text: '林昭入青云山', timeRef: '清晨', status: '有时间' },
        { id: 'pl:1', kind: 'pledge', chapter: 2, text: '三日内回宗门复命', timeRef: '3天', status: 'pending' }
      ],
      problems: [{ code: 'EVENT_GAP', level: 'info', chapter: 3, detail: '第3章没有登记事件' }],
      suggestions: ['可处理承诺：三日内回宗门复命（第2章）'],
      report: '事件规划：2 条事件'
    })
    render(<CraftPanel novelId={7} />)
    fireEvent.click(screen.getByText('运行事件规划'))
    await waitFor(() => expect(screen.getByText(/共 2 条事件/)).toBeTruthy())
    expect(screen.getByText('可处理承诺：三日内回宗门复命（第2章）')).toBeTruthy()
    expect(screen.getByText('第3章没有登记事件')).toBeTruthy()
    expect(screen.getByText('林昭入青云山')).toBeTruthy()
  })

  it('失败时显示错误文案', async () => {
    apiMock.craftEventPlan.mockRejectedValue(new Error('boom'))
    render(<CraftPanel novelId={7} />)
    fireEvent.click(screen.getByText('运行事件规划'))
    await waitFor(() => expect(screen.getByText('失败：boom')).toBeTruthy())
  })

  it('节拍板校验点击运行 → 展示判定/峰值/问题/警告/曲线/实测对差', async () => {
    apiMock.craftPacing.mockResolvedValue({
      ok: true,
      volumeId: 1,
      volumeTitle: '第一卷',
      acceptance: 'pass',
      targetChapters: 5,
      coverage: { required: 5, continuous: 5, planned: 5, tolerance: 2, min: 3, max: 7 },
      beats: [],
      curve: [{ chapter: 1, tension: 0.4, payoff: false }, { chapter: 2, tension: 0.7, payoff: true }],
      peak: 0.9,
      avgTension: 0.55,
      problems: [{ code: 'NO_PEAK', level: 'block', detail: '全卷最高张力只有 0.60' }],
      warnings: [{ code: 'END_NOT_FALL', detail: '收尾张力没有回落' }],
      actual: { rows: [], mae: 0.05, worst: { chapter: 1, planned: 0.4, actual: 0.45, delta: 0.05 }, note: '曲线贴合' },
      report: '节拍板校验：通过'
    })
    render(<CraftPanel novelId={7} />)
    fireEvent.click(screen.getByText('运行节拍板校验'))
    await waitFor(() => expect(screen.getByText('通过')).toBeTruthy())
    expect(screen.getByText('卷：第一卷')).toBeTruthy()
    expect(screen.getByText('全卷最高张力只有 0.60')).toBeTruthy()
    expect(screen.getByText('收尾张力没有回落')).toBeTruthy()
    expect(screen.getByText(/1:0.40 2:0.70★/)).toBeTruthy()
    expect(screen.getByText(/MAE 0.05/)).toBeTruthy()
    expect(apiMock.craftPacing).toHaveBeenCalledWith(7)
  })
})
