// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ExecutionPanel } from '../client/src/pages/chapter/ExecutionPanel'

const api = vi.hoisted(() => ({ consistencyIssues: vi.fn() }))
vi.mock('../client/src/api', () => ({ novelApi: api, studioApi: {} }))
vi.mock('../client/src/components/HubChat', () => ({ HubChat: () => null }))
vi.mock('../client/src/components/WritingPracticeCard', () => ({ WritingPracticeCard: () => null }))
vi.mock('../client/src/pages/chapter/AiDraftsPanel', () => ({ AiDraftsPanel: () => null }))
vi.mock('../client/src/pages/chapter/DebtFixBadge', () => ({ DebtFixBadge: () => null }))
vi.mock('../client/src/pages/chapter/MaterialPanel', () => ({ MaterialPanel: () => null }))
vi.mock('../client/src/pages/chapter/PrewritePanel', () => ({ PrewritePanel: () => null }))
vi.mock('../client/src/pages/chapter/DeslopPanel', () => ({ DeslopPanel: () => null }))
vi.mock('../client/src/pages/chapter/PolishPanel', () => ({ PolishPanel: () => null }))
vi.mock('../client/src/pages/chapter/PublishKitPanel', () => ({ PublishKitPanel: () => null }))

afterEach(() => { cleanup(); vi.resetAllMocks() })
const cases = [
  ['AI 审核', 'runReview', /已保存/],
  ['辅助校对', 'runProofread', /未保存/],
  ['修复 + 重审', 'fix', /替换|改写/],
  ['状态回灌', 'backfill', /待确认/],
  ['让 AI 修这句', 'onFixConsistencyIssue', /版本|采用/]
] as const

type Props = React.ComponentProps<typeof ExecutionPanel>
function setup() {
  const calls = { runReview: vi.fn(), runProofread: vi.fn(), fix: vi.fn(), backfill: vi.fn(), onFixConsistencyIssue: vi.fn() }
  const confirmFn = vi.fn()
  const actions = { ...calls, actionBusy: null as string | null, solutions: [], proofreadIssues: null, setActionError: vi.fn(),
    withBusy: vi.fn(async (_key: string, run: () => void) => { run() }) }
  const props = {
    novelId: 2, selectedChapter: 3, tab: 'check', guidance: '', onGuidanceChange: vi.fn(),
    content: '甲账本乙', streaming: false, confirmFn, ai: { running: null }, actions,
    signals: {}, candidates: {}, artifacts: { backfill: calls.backfill }, onFixConsistencyIssue: calls.onFixConsistencyIssue,
    checkFlow: { content: '甲账本乙', onEdit: vi.fn(), onNext: vi.fn(), nextLabel: '下一章', blocked: null }
  } as unknown as Props
  const { rerender } = render(<ExecutionPanel {...props} />)
  const update = (delta: Partial<Props>) => { Object.assign(props, delta); rerender(<ExecutionPanel {...props} />) }
  const expand = async () => {
    api.consistencyIssues.mockResolvedValue({ total: 1, issues: [
      { id: 'a', source: 'lore', level: 'warn', chapter: 3, message: '证据', quote: '账本', fixHint: '补一句解释' }
    ] })
    fireEvent.click(screen.getByText('扫描一致性问题'))
    fireEvent.click(await screen.findByRole('button', { name: /展开改法/ }))
  }
  return { calls, confirmFn, update, expand, props, actions }
}

describe('检查助手的模型入口', () => {
  it.each(['跑方案', '以方案生产'])('%s 核对本章和所选方案，并拒绝重复确认', label => {
    const { update, props, confirmFn } = setup()
    const run = vi.fn()
    const actions = { ...props.actions, solutionId: 5, runSolutionOnChapter: run, produceWithSolution: run }
    update({ tab: 'write', actions, content: label === '跑方案' ? '已有正文' : '' })
    fireEvent.click(screen.getByText(label))
    expect(run).not.toHaveBeenCalled()
    expect(confirmFn.mock.calls[0][0].message).toMatch(/多次调用模型.*费用/)
    update({ actions: { ...actions, solutionId: 6 } })
    confirmFn.mock.calls[0][0].action()
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(label))
    update({ selectedChapter: 8 })
    confirmFn.mock.calls[1][0].action()
    expect(run).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(label))
    confirmFn.mock.calls[2][0].action()
    confirmFn.mock.calls[2][0].action()
    expect(run).toHaveBeenCalledOnce()
  })

  it.each(['chapter', 'content', 'busy', 'sameTick', 'duplicate', 'empty'])('候选生成再次核对章节、正文及任务状态 %s', kind => {
    const { update, props, confirmFn } = setup()
    const generateCandidates = vi.fn()
    const canConfirmModel = vi.fn(() => true)
    update({
      tab: 'write', onTab: vi.fn(), buildInclude: vi.fn(), canConfirmModel,
      content: kind === 'empty' ? '' : props.content,
      candidates: { ...props.candidates, generateCandidates }
    })
    fireEvent.click(screen.getByText('多候选分支生成'))
    expect(confirmFn.mock.calls[0][0].message).toMatch(/2 份.*2 次/)
    const confirm = confirmFn.mock.calls[0][0].action
    if (kind === 'chapter') { update({ selectedChapter: 8 }); update({ selectedChapter: 3 }) }
    if (kind === 'content') update({ content: '改动' })
    if (kind === 'busy') update({ modelBusy: true })
    if (kind === 'sameTick') canConfirmModel.mockReturnValue(false)
    confirm()
    confirm()
    expect(generateCandidates).toHaveBeenCalledTimes(kind === 'duplicate' || kind === 'empty' ? 1 : 0)
  })

  it('保存或光标续写时禁用其他生成按钮，流中仍能随时取消', () => {
    const { update, props } = setup()
    const onCancelGenerate = vi.fn()
    update({ tab: 'write', modelBusy: true, onCancelGenerate })
    for (const label of ['从光标续写', '重新生成整章…', '多候选分支生成', 'AI 审核']) {
      expect((screen.getByText(label) as HTMLButtonElement).disabled).toBe(true)
    }
    update({ streaming: true, actions: { ...props.actions, actionBusy: 'context' } })
    fireEvent.click(screen.getByRole('button', { name: /取消生成/ }))
    expect(onCancelGenerate).toHaveBeenCalledOnce()
    expect(screen.queryByText(/会保留在编辑器中/)).toBeNull()
  })

  it.each(['streaming', 'anotherAction', 'draft', 'candidates'])('%s 进行时拒绝再次调用，保留原句定位', async kind => {
    const { expand, update, props, confirmFn } = setup()
    await expand()
    if (kind === 'streaming') update({ streaming: true })
    if (kind === 'anotherAction') update({ actions: { ...props.actions, actionBusy: 'other' } })
    if (kind === 'draft') update({ ai: { ...props.ai, running: { chapterId: 3, title: '第三章' } } })
    if (kind === 'candidates') update({ candidates: { ...props.candidates, candidatesBusy: true } })
    for (const [label] of cases) {
      const button = screen.getByText(label) as HTMLButtonElement
      expect(button.disabled, label).toBe(true)
      fireEvent.click(button)
    }
    expect(confirmFn).not.toHaveBeenCalled()
    expect((screen.getByText('定位原句') as HTMLButtonElement).disabled).toBe(false)
  })

  it.each(cases)('%s 在确认前说明发送范围和费用，确认只执行一次', async (label, method, detail) => {
    const { expand, calls, confirmFn } = setup()
    await expand()
    expect(confirmFn).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(label))
    expect(calls[method]).not.toHaveBeenCalled()
    const dialog = confirmFn.mock.calls[0][0]
    expect(dialog.message).toMatch(/模型/)
    expect(dialog.message).toMatch(/费用|花费/)
    expect(dialog.message).toMatch(detail)
    dialog.action()
    dialog.action()
    expect(calls[method]).toHaveBeenCalledTimes(1)
  })

  it.each(['switch', 'changed', 'busy', 'loading'])('确认期间状态过期时不执行旧请求（%s）', kind => {
    const { update, calls, confirmFn } = setup()
    fireEvent.click(screen.getByText('辅助校对'))
    expect(confirmFn).toHaveBeenCalledOnce()
    if (kind === 'switch') { update({ selectedChapter: 4 }); update({ selectedChapter: 3 }) }
    if (kind === 'changed') update({ content: '新正文' })
    if (kind === 'busy') update({ streaming: true })
    if (kind === 'loading') update({ contentLoading: true })
    confirmFn.mock.calls[0][0].action()
    expect(calls.runProofread).not.toHaveBeenCalled()
  })
})
