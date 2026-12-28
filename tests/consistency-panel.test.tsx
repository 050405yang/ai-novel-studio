// @vitest-environment jsdom
// P3-1：一致性体检面板——点击才跑 7 路只读体检；成功/部分失败都正常展示；busy 时防重
// P3-8：跑完 7 路后并拉「可行动问题清单」（issues）展示（严重度/来源/章号/原句/改法提示）
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({
  consistencyTimeline: vi.fn(),
  consistencyLore: vi.fn(),
  consistencyRelation: vi.fn(),
  consistencyForeshadow: vi.fn(),
  consistencyDialogue: vi.fn(),
  consistencyArc: vi.fn(),
  consistencyStyle: vi.fn(),
  consistencyIssues: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: apiMock }))

import { ConsistencyPanel } from '../client/src/components/ConsistencyPanel'

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('ConsistencyPanel（一致性体检）', () => {
  it('初始不跑任何分析；点击「运行全书体检」后并发跑 7 路并展示报告', async () => {
    for (const k of Object.keys(apiMock) as Array<keyof typeof apiMock>) {
      if (k === 'consistencyIssues') continue
      apiMock[k].mockResolvedValue({ report: `${k}-report` })
    }
    apiMock.consistencyIssues.mockResolvedValue({ total: 0, issues: [], summary: { total: 0, byLevel: {}, bySource: {} } })
    render(<ConsistencyPanel novelId={7} />)
    expect(apiMock.consistencyTimeline).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('运行全书体检'))
    await waitFor(() => expect(screen.getByText(/✓ 时间线一致性/)).toBeTruthy())
    expect(apiMock.consistencyTimeline).toHaveBeenCalledWith(7)
    expect(apiMock.consistencyLore).toHaveBeenCalledWith(7)
    expect(apiMock.consistencyStyle).toHaveBeenCalledWith(7)
    expect(screen.getByText('consistencyTimeline-report')).toBeTruthy()
  })

  it('单路失败不影响其他路，显示失败行', async () => {
    for (const k of Object.keys(apiMock) as Array<keyof typeof apiMock>) {
      if (k === 'consistencyIssues') continue
      apiMock[k].mockResolvedValue({ report: 'ok-report' })
    }
    apiMock.consistencyIssues.mockResolvedValue({ total: 0, issues: [], summary: { total: 0, byLevel: {}, bySource: {} } })
    apiMock.consistencyTimeline.mockRejectedValue(new Error('绿路失败'))
    render(<ConsistencyPanel novelId={7} />)
    fireEvent.click(screen.getByText('运行全书体检'))
    await waitFor(() => expect(screen.getByText(/✗ 时间线一致性/)).toBeTruthy())
    expect(screen.getByText(/失败：绿路失败/)).toBeTruthy()
    expect(screen.getAllByText(/✓ 设定一致性/).length).toBeGreaterThan(0)
  })

  it('novelId 无效时按钮禁用', () => {
    render(<ConsistencyPanel novelId={0} />)
    const btn = screen.getByText('运行全书体检') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
  })

  it('展示可行动问题清单：条数 + 每条消息/来源/章号/原句/改法', async () => {
    for (const k of Object.keys(apiMock) as Array<keyof typeof apiMock>) {
      if (k === 'consistencyIssues') continue
      apiMock[k].mockResolvedValue({ report: 'ok-report' })
    }
    apiMock.consistencyIssues.mockResolvedValue({
      total: 2,
      issues: [
        { id: 'lore:BRIEF_NEVER:1', source: 'lore', code: 'BRIEF_NEVER', level: 'warn', chapter: 3, chapterId: 333, message: '「青云门」未交代', quote: '青云门立于天南。', fixHint: '补一句解释' },
        { id: 'foreshadow:OVERDUE:2', source: 'foreshadow', code: 'OVERDUE', level: 'block', chapter: null, chapterId: null, message: '伏笔超期未收', fixHint: '补回收章' }
      ],
      summary: { total: 2, byLevel: { block: 1, warn: 1, info: 0 }, bySource: { lore: 1, foreshadow: 1 } }
    })
    render(<ConsistencyPanel novelId={7} />)
    fireEvent.click(screen.getByText('运行全书体检'))
    await waitFor(() => expect(screen.getByText(/可行动问题清单/)).toBeTruthy())
    expect(apiMock.consistencyIssues).toHaveBeenCalledWith(7)
    expect(screen.getByText('「青云门」未交代')).toBeTruthy()
    expect(screen.getByText('伏笔超期未收')).toBeTruthy()
    expect(screen.getByText(/原句：青云门立于天南。/)).toBeTruthy()
    expect(screen.getByText(/改法：补一句解释/)).toBeTruthy()
  })

  it('带 chapterId 的问题显示「跳到第 N 章」并回调 onJump(chapterId)', async () => {
    for (const k of Object.keys(apiMock) as Array<keyof typeof apiMock>) {
      if (k === 'consistencyIssues') continue
      apiMock[k].mockResolvedValue({ report: 'ok-report' })
    }
    apiMock.consistencyIssues.mockResolvedValue({
      total: 2,
      issues: [
        { id: 'a', source: 'lore', code: 'X', level: 'warn', chapter: 3, chapterId: 333, message: 'm1', fixHint: 'h1' },
        { id: 'b', source: 'arc', code: 'Y', level: 'warn', chapter: null, chapterId: null, message: 'm2', fixHint: 'h2' }
      ],
      summary: { total: 2, byLevel: { block: 0, warn: 2, info: 0 }, bySource: { lore: 1, arc: 1 } }
    })
    const onJump = vi.fn()
    render(<ConsistencyPanel novelId={7} onJump={onJump} />)
    fireEvent.click(screen.getByText('运行全书体检'))
    await waitFor(() => expect(screen.getByText('跳到第 3 章')).toBeTruthy())
    expect(screen.getAllByText(/^跳到第/).length).toBe(1)
    fireEvent.click(screen.getByText('跳到第 3 章'))
    expect(onJump).toHaveBeenCalledWith(333)
  })
})
