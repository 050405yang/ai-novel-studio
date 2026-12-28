// @vitest-environment jsdom
// P3-7：统一问题清单面板——扫描后展示带证据/改法提示的问题；有原句的可「让 AI 修这句」
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const apiMock = vi.hoisted(() => ({ consistencyIssues: vi.fn() }))
const skillsMock = vi.hoisted(() => vi.fn())
vi.mock('../client/src/api', () => ({
  novelApi: apiMock,
  studioApi: { skills: skillsMock }
}))
import { ConsistencyIssuesPanel, type ConsistencyIssueItem } from '../client/src/pages/chapter/ConsistencyIssuesPanel'

afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('ConsistencyIssuesPanel（一致性问题清单）', () => {
  it('默认本章范围扫描；问题带级别/来源/章号/原句/改法；有原句的可让 AI 修', async () => {
    const issues: ConsistencyIssueItem[] = [
      { id: 'lore:BRIEF_NEVER:1', source: 'lore', code: 'BRIEF_NEVER', level: 'warn', chapter: 3, message: '「青云门」未交代', quote: '青云门立于天南。', fixHint: '补一句解释' },
      { id: 'foreshadow:OVERDUE:2', source: 'foreshadow', code: 'OVERDUE', level: 'block', chapter: null, message: '伏笔超期未收', fixHint: '补回收章' },
    ]
    apiMock.consistencyIssues.mockResolvedValue({ total: 2, issues, summary: { total: 2, byLevel: { block: 1, warn: 1, info: 0 }, bySource: { lore: 1, foreshadow: 1 } } })
    const onFix = vi.fn()
    render(<ConsistencyIssuesPanel novelId={5} chapterId={9} onFix={onFix} />)
    expect(apiMock.consistencyIssues).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await waitFor(() => expect(screen.getByText('「青云门」未交代')).toBeTruthy())
    // D170：面板改传章节 DB id（chapterId），由服务端按卷/章序映射章号，避免把 DB id 当章号过滤丢本章告警
    expect(apiMock.consistencyIssues).toHaveBeenCalledWith(5, { chapterId: 9 })
    expect(screen.getByText('原句：青云门立于天南。')).toBeTruthy()
    // D162：卡片默认收起，改法与操作在展开后出现
    expect(screen.queryByText('改法：补一句解释')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: /展开改法/ })[0])
    expect(screen.getByText('改法：补一句解释')).toBeTruthy()
    // 只有带原句的那条有「让 AI 修这句」按钮
    const fixButtons = screen.getAllByText('让 AI 修这句')
    expect(fixButtons.length).toBe(1)
    fireEvent.click(fixButtons[0])
    expect(onFix).toHaveBeenCalledWith(issues[0])
  })

  it('切到全书范围后扫描不传 chapter；空清单显示 ✓', async () => {
    apiMock.consistencyIssues.mockResolvedValue({ total: 0, issues: [], summary: { total: 0, byLevel: {}, bySource: {} } })
    render(<ConsistencyIssuesPanel novelId={5} chapterId={9} onFix={() => undefined} />)
    fireEvent.change(screen.getByDisplayValue('本章'), { target: { value: 'book' } })
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await waitFor(() => expect(screen.getByText('没有发现问题 ✓')).toBeTruthy())
    expect(apiMock.consistencyIssues).toHaveBeenCalledWith(5, {})
  })

  it('扫描失败显示错误文案', async () => {
    apiMock.consistencyIssues.mockRejectedValue(new Error('boom'))
    render(<ConsistencyIssuesPanel novelId={5} chapterId={9} onFix={() => undefined} />)
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await waitFor(() => expect(screen.getByText('失败：boom')).toBeTruthy())
  })

  it('全书清单里别的章节问题显示「跳到第 N 章」并回调 onJumpToChapter；本章的不显示', async () => {
    const issues: ConsistencyIssueItem[] = [
      { id: 'a', source: 'lore', code: 'X', level: 'warn', chapter: 3, chapterId: 33, message: '别章问题 m', quote: '别章原句', fixHint: 'h1' },
      { id: 'b', source: 'arc', code: 'Y', level: 'warn', chapter: 9, chapterId: 9, message: '本章问题 m', quote: '本章原句', fixHint: 'h2' }
    ]
    apiMock.consistencyIssues.mockResolvedValue({ total: 2, issues, summary: { total: 2, byLevel: { block: 0, warn: 2, info: 0 }, bySource: { lore: 1, arc: 1 } } })
    const onJump = vi.fn()
    render(<ConsistencyIssuesPanel novelId={5} chapterId={9} onFix={() => undefined} onJumpToChapter={onJump} />)
    fireEvent.change(screen.getByDisplayValue('本章'), { target: { value: 'book' } })
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await waitFor(() => expect(screen.getByText('别章问题 m')).toBeTruthy())
    // D162：卡片默认收起，展开后才出现跳章与改法
    fireEvent.click(screen.getAllByRole('button', { name: /展开改法/ })[0])
    fireEvent.click(screen.getAllByRole('button', { name: /展开改法/ })[0])
    await waitFor(() => expect(screen.getByText('跳到第 3 章')).toBeTruthy())
    expect(screen.queryByText('跳到第 9 章')).toBeNull()
    fireEvent.click(screen.getByText('跳到第 3 章'))
    expect(onJump).toHaveBeenCalledWith(33)
    // 别章的「让 AI 修这句」不出现（AI 修只对当前章；别章先跳过去）；本章的有
    expect(screen.getAllByText('让 AI 修这句').length).toBe(1)
    expect(screen.getByText('本章问题 m')).toBeTruthy()
  })

  it('写后联动：带 skill 的问题显示「技法：xx」，点击从技能库取全文展示', async () => {
    const issues: ConsistencyIssueItem[] = [
      { id: 'c', source: 'dialogue', code: 'DIA_X', level: 'warn', chapter: 1, message: '说话人不清', fixHint: '补标签', skill: '对话与潜台词' }
    ]
    apiMock.consistencyIssues.mockResolvedValue({ total: 1, issues, summary: { total: 1, byLevel: { block: 0, warn: 1, info: 0 }, bySource: { dialogue: 1 } } })
    skillsMock.mockResolvedValue({ skills: [{ id: 1, name: '对话与潜台词', description: 'd', bodyMd: '## 对话\n- 说话人有目的' }] })
    render(<ConsistencyIssuesPanel novelId={5} chapterId={9} onFix={() => undefined} />)
    fireEvent.click(screen.getByText('扫描一致性问题'))

    await waitFor(() => expect(screen.getByText('说话人不清')).toBeTruthy())
    fireEvent.click(screen.getAllByRole('button', { name: /展开改法/ })[0])
    await waitFor(() => expect(screen.getByText('技法：对话与潜台词')).toBeTruthy())
    fireEvent.click(screen.getByText('技法：对话与潜台词'))
    await waitFor(() => expect(screen.getByText('写作技法：对话与潜台词')).toBeTruthy())
    expect(screen.getByText(/说话人有目的/)).toBeTruthy()
    expect(skillsMock).toHaveBeenCalled()
    // 再点收起
    fireEvent.click(screen.getByText('关闭'))
    expect(screen.queryByText('写作技法：对话与潜台词')).toBeNull()
  })

  it('D162 早期书：单章视图里全书级项降级并折叠进「全书体检（写够 3 章后启用）」区，默认不可见', async () => {
    const issues: ConsistencyIssueItem[] = [
      { id: 'd1', source: 'timeline', code: 'TIME_NO_MARKER', level: 'info', originalLevel: 'warn', bookLevel: true, deferred: true, chapter: 1, chapterId: 9, message: '全书没有识别到任何时间标记', quote: '某个时间', fixHint: '补时间提示' },
      { id: 'd2', source: 'arc', code: 'ARC_PEAK', level: 'info', originalLevel: 'warn', bookLevel: true, deferred: true, chapter: null, message: '全书 1 章没有一个峰', fixHint: '补峰' },
      { id: 'n1', source: 'style', code: 'FLAVOR_TEMPLATE', level: 'info', chapter: 1, chapterId: 9, message: '本章可行动：套话', quote: '不禁', fixHint: '改写套话' }
    ]
    apiMock.consistencyIssues.mockResolvedValue({
      total: 3,
      issues,
      summary: { total: 3, byLevel: { block: 0, warn: 0, info: 3 }, bySource: { timeline: 1, arc: 1, style: 1 } },
      earlyBook: true,
      earlyBookMinChapters: 3,
      chapterCount: 1
    })
    render(<ConsistencyIssuesPanel novelId={5} chapterId={9} onFix={() => undefined} />)
    fireEvent.click(screen.getByText('扫描一致性问题'))
    await waitFor(() => expect(screen.getByText('本章可行动：套话')).toBeTruthy())
    expect(screen.getByText('原句：不禁')).toBeTruthy()
    // 默认只显示本章可行动项；全书级提示折叠且不在 DOM
    expect(screen.queryByText('全书没有识别到任何时间标记')).toBeNull()
    expect(screen.queryByText('全书 1 章没有一个峰')).toBeNull()
    const toggle = screen.getByRole('button', { name: /全书体检（写够 3 章后启用）· 2 条提示/ })
    fireEvent.click(toggle)
    await waitFor(() => expect(screen.getByText('全书没有识别到任何时间标记')).toBeTruthy())
    expect(screen.getByText('全书 1 章没有一个峰')).toBeTruthy()
    // 折叠区内不提供让 AI 修（单章视图只展示本章可行动项）
    fireEvent.click(screen.getAllByRole('button', { name: /展开改法/ })[1])
    expect(screen.queryAllByText('让 AI 修这句').length).toBe(0)
  })
})
