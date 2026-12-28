// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { SettlePanel, SettleSection } from '../client/src/workspace/SettlePanel'
import { changeText } from '../client/src/workspace/settleView'

const api = vi.hoisted(() => ({
  chapters: vi.fn(), candidates: vi.fn(), runs: vi.fn(), run: vi.fn(), runDetail: vi.fn(),
  settings: vi.fn(), saveSettings: vi.fn(), preview: vi.fn(), adopt: vi.fn(), reject: vi.fn(), batch: vi.fn(), undo: vi.fn()
}))
vi.mock('../client/src/api', () => ({ settleApi: api }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: vi.fn() }) }))

const chapters = [
  { id: 10, title: '秋水', seq: 1, volumeId: 7, volumeTitle: '上卷' },
  { id: 11, title: '渡口', seq: 2, volumeId: 9, volumeTitle: '下卷' }
]
const quote = '船家把一枚铜钱放进袖中。'.repeat(8)
const row = { id: 41, chapterId: 10, evidenceQuote: quote, result: { origin: 'local' }, kind: 'chapter_summary', status: 'pending' }
const done = { id: 5, status: 'done', total: 1, done: 1, scope: {}, progress: { created: 1 } }
const diff = { label: '章节摘要', operation: 'update', before: { summary: '旧摘要' }, after: { summary: '新摘要' } }
const get = screen.getByTestId
const disabled = (el: HTMLElement): boolean => (el as HTMLButtonElement).disabled
const click = (id: string): void => { fireEvent.click(get(id)) }
const choose = (label: string, value: string): void => { fireEvent.change(screen.getByLabelText(label), { target: { value } }) }
const button = (name: string): HTMLElement => screen.getByRole('button', { name })

function deferred<T>() {
  let resolve!: (data: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

function mount(fold = false) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const Panel = fold ? SettleSection : SettlePanel
  const tree = (id: number) => <QueryClientProvider client={qc}><Panel novelId={id} /></QueryClientProvider>
  const view = render(tree(1))
  return { qc, book: (id: number) => view.rerender(tree(id)) }
}

beforeEach(() => {
  vi.resetAllMocks()
  api.chapters.mockResolvedValue({ chapters })
  api.candidates.mockResolvedValue({ candidates: [row] })
  api.runs.mockResolvedValue({ runs: [] })
  api.run.mockResolvedValue({ run: done })
  api.settings.mockResolvedValue({ autoSettle: false })
  api.preview.mockImplementation(async (_book, id) => ({ preview: { ...diff, revision: 'v' + id } }))
})
afterEach(cleanup)

describe('按书提取正文', () => {
  it('收起时不读资料，无正文时给出操作指引并禁用提取', async () => {
    api.chapters.mockResolvedValue({ chapters: [] })
    api.candidates.mockResolvedValue({ candidates: [] })
    mount(true)
    expect(screen.queryByTestId('settle-panel')).toBeNull()
    expect(api.chapters).not.toHaveBeenCalled()
    expect(api.candidates).not.toHaveBeenCalled()
    expect(api.runs).not.toHaveBeenCalled()
    click('settle-toggle')
    await screen.findByText(/还没有可提取的章节/)
    await screen.findByText(/还没有候选/)
    expect(disabled(get('settle-run'))).toBe(true)
  })

  it('按卷限定范围，默认本地，显式勾选 AI 后按类别计数，防同帧重复提交并清除 AI 选择', async () => {
    mount()
    await screen.findByTestId('settle-chapter-11')
    expect(disabled(get('settle-run'))).toBe(true)
    choose('按分卷查看章节', '9')
    expect(screen.queryByTestId('settle-chapter-10')).toBeNull()
    fireEvent.click(button('选中当前列表'))
    expect(get('settle-estimate').textContent).toContain('0 次')
    click('settle-run')
    await screen.findByTestId('settle-progress')
    expect(api.run).toHaveBeenCalledWith(1, { chapterIds: [11] })
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(false))
    click('settle-llm-timeline_event')
    click('settle-llm-chapter_summary')
    expect(get('settle-estimate').textContent).toContain('2 次')
    expect(get('settle-estimate').textContent).toContain('额外费用')
    expect(get('settle-estimate').textContent).toContain('每章每类一次成功')
    expect(get('settle-estimate').textContent).toMatch(/解析失败.*网络重试.*备用模型/)
    act(() => { get('settle-run').click(); get('settle-run').click() })
    await waitFor(() => expect(get('settle-estimate').textContent).toContain('0 次'))
    expect(api.run).toHaveBeenCalledTimes(2)
    expect(api.run).toHaveBeenLastCalledWith(1, { chapterIds: [11], llm: true, llmKinds: ['chapter_summary', 'timeline_event'] })
  })

  it('提交中收起重开，同一本书仍禁止重复提取', async () => {
    const pending = deferred<unknown>()
    api.run.mockReturnValueOnce(pending.promise)
    mount(true)
    click('settle-toggle')
    await screen.findByTestId('settle-chapter-10')
    click('settle-chapter-10')
    click('settle-llm-chapter_summary')
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(false))
    click('settle-run')
    await waitFor(() => expect(api.run).toHaveBeenCalledTimes(1))
    click('settle-toggle')
    click('settle-toggle')
    await screen.findByText('正在提交…')
    await waitFor(() => expect(api.runs).toHaveBeenCalledTimes(2))
    expect(disabled(get('settle-chapter-10'))).toBe(true)
    click('settle-run')
    await act(async () => pending.resolve({ run: done }))
    await screen.findByTestId('settle-progress')
    await waitFor(() => expect(disabled(get('settle-chapter-10'))).toBe(false))
    expect(api.run).toHaveBeenCalledTimes(1)
  })

  it('刷新章节失败时禁止旧清单发起提取，重试成功后移除已删除的选择', async () => {
    api.chapters.mockResolvedValueOnce({ chapters }).mockRejectedValueOnce(new Error('中断'))
      .mockResolvedValueOnce({ chapters: chapters.slice(1) })
    mount()
    await screen.findByTestId('settle-chapter-10')
    click('settle-chapter-10')
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(false))
    fireEvent.click(button('刷新'))
    await screen.findByText('暂时无法获取已写章节')
    expect(disabled(get('settle-run'))).toBe(true)
    fireEvent.click(button('重试'))
    await waitFor(() => expect(screen.queryByTestId('settle-chapter-10')).toBeNull())
    expect(disabled(get('settle-run'))).toBe(true)
    expect(api.run).not.toHaveBeenCalled()
  })

  it('跨卷选择后可移除非当前卷章节，调用量同步减少', async () => {
    api.run.mockResolvedValueOnce({ run: done, blockingCount: 2 })
    mount()
    await screen.findByTestId('settle-chapter-10')
    fireEvent.click(button('选中当前列表'))
    click('settle-llm-foreshadow')
    choose('按分卷查看章节', '7')
    expect(get('settle-estimate').textContent).toContain('2 次')
    expect(screen.getByText(/含其他分卷/).textContent).toContain('1 章')
    fireEvent.click(button('仅保留当前分卷'))
    expect(get('settle-estimate').textContent).toContain('1 次')
    click('settle-run')
    await waitFor(() => expect(api.run).toHaveBeenCalledExactlyOnceWith(1, { chapterIds: [10], llm: true, llmKinds: ['foreshadow'] }))
    await screen.findByText(/审读中还有 2 条阻断项/)
  })

  it('重新打开后只读在途任务，完成时显示局部失败、降级和重复数并刷新候选', async () => {
    const pending = deferred<unknown>()
    const scope = { llm: true, llmKinds: ['timeline_event'] }
    api.runs.mockResolvedValue({ runs: [{ ...done, scope, status: 'running', done: 0,
      progress: { current: { chapterId: 10, kind: 'timeline_event' } } }] })
    api.runDetail.mockReturnValue(pending.promise)
    api.candidates.mockResolvedValueOnce({ candidates: [] })
    mount()
    await screen.findByText(/还没有候选/)
    await waitFor(() => expect(api.runDetail).toHaveBeenCalledWith(1, 5))
    expect(get('settle-progress').textContent).toContain('秋水 · 时间线事件')
    expect(disabled(get('settle-chapter-10'))).toBe(true)
    await act(async () => pending.resolve({ run: { ...done, scope, progress: {
      finishedKinds: { 10: ['timeline_event'] }, duplicates: 3, failed: [{ chapterId: 11, reason: '章节无正文' }],
      degraded: [{ chapterId: 10, kind: 'timeline_event', reason: 'gateway rejected：原文片段…' }]
    } } }))
    await screen.findByTestId('settle-item-41')
    const progress = get('settle-progress')
    expect(progress.getAttribute('data-status')).toBe('done')
    expect(progress.textContent).toContain('AI 已处理 1/1 项')
    expect(progress.textContent).toContain('跳过重复 3 条')
    expect(progress.textContent).toContain('渡口 · 章节无正文')
    expect(progress.textContent).toContain('已保留本地结果')
    expect(progress.textContent).not.toContain('gateway')
    expect(api.run).not.toHaveBeenCalled()
  })
})

describe('核对候选后写入资料', () => {
  it('保留完整证据，预览冲突及提交时改稿均阻断采纳，旧版本不复用', async () => {
    api.preview.mockRejectedValueOnce(new Error('正文已修改'))
    api.adopt.mockRejectedValueOnce(new Error('目标内容已修改'))
    mount()
    await screen.findByTestId('settle-item-41')
    expect(get('settle-evidence').textContent).toBe(quote)
    expect(disabled(get('settle-adopt'))).toBe(true)
    click('settle-preview')
    await screen.findByText('正文已修改')
    expect(disabled(get('settle-adopt'))).toBe(true)
    click('settle-preview')
    const diffText = (await screen.findByTestId('settle-diff')).textContent
    expect(diffText).toContain('旧摘要')
    expect(diffText).toContain('新摘要')
    act(() => { get('settle-adopt').click(); get('settle-adopt').click() })
    await screen.findByText('目标内容已修改')
    expect(api.adopt).toHaveBeenCalledExactlyOnceWith(1, 41, 'v41')
    expect(screen.queryByTestId('settle-diff')).toBeNull()
    expect(disabled(get('settle-adopt'))).toBe(true)
  })

  it('读不到可核对的正文或版本时禁止提交', async () => {
    api.preview.mockResolvedValueOnce({ preview: { ...diff, revision: '' } })
      .mockResolvedValueOnce({ preview: { ...diff, revision: 'v2', after: { internalOnly: 42 } } })
    mount()
    await screen.findByTestId('settle-item-41')
    click('settle-preview')
    await screen.findByTestId('settle-blocked')
    expect(disabled(get('settle-adopt'))).toBe(true)
    click('settle-preview')
    await waitFor(() => expect(disabled(get('settle-preview'))).toBe(false))
    expect(disabled(get('settle-adopt'))).toBe(true)
    expect(screen.queryByTestId('settle-diff')).toBeNull()
    expect(api.adopt).not.toHaveBeenCalled()
  })

  it('切换书籍后旧请求晚返回，即使候选编号相同也不能串入新书', async () => {
    const pending = deferred<unknown>()
    api.preview.mockReturnValueOnce(pending.promise)
    const { book } = mount()
    await screen.findByTestId('settle-chapter-10')
    click('settle-chapter-10')
    click('settle-llm-chapter_summary')
    click('settle-preview')
    book(2)
    await screen.findByTestId('settle-item-41')
    await act(async () => pending.resolve({ preview: { ...diff, revision: 'v1' } }))
    expect(screen.queryByTestId('settle-diff')).toBeNull()
    expect(disabled(get('settle-adopt'))).toBe(true)
    expect(disabled(get('settle-run'))).toBe(true)
    expect((get('settle-llm-chapter_summary') as HTMLInputElement).checked).toBe(false)
    expect(api.preview).toHaveBeenCalledExactlyOnceWith(1, 41)
  })

  it('已采纳项先查看写入记录才允许撤销，撤销后重新读取受影响的书中资料', async () => {
    api.candidates.mockResolvedValueOnce({ candidates: [
      { ...row, status: 'adopted', result: { canUndo: true } }, { ...row, id: 42, status: 'adopted' }
    ] })
    api.undo.mockResolvedValue({ candidate: row })
    const { qc } = mount()
    const invalidated = vi.spyOn(qc, 'invalidateQueries')
    choose('候选状态', 'adopted')
    const item = within(await screen.findByTestId('settle-item-41'))
    expect(disabled(get('settle-undo'))).toBe(true)
    expect(within(get('settle-item-42')).queryByTestId('settle-undo')).toBeNull()
    fireEvent.click(item.getByTestId('settle-preview'))
    await item.findByText('采纳时写入')
    click('settle-undo')
    await waitFor(() => expect(api.undo).toHaveBeenCalledExactlyOnceWith(1, 41))
    await waitFor(() => expect(screen.queryByTestId('settle-item-41')).toBeNull())
    expect(invalidated).toHaveBeenCalledWith({ queryKey: ['chapters', 1] })
    expect(invalidated).not.toHaveBeenCalledWith({ queryKey: ['characters', 1] })
    choose('候选状态', 'pending')
    expect(disabled(get('settle-adopt'))).toBe(true)
  })

  it('批量采纳逐条核对版本，部分失败仅保留对应提示', async () => {
    const other = { ...row, id: 42, kind: 'foreshadow' }
    api.candidates.mockResolvedValueOnce({ candidates: [row, other] }).mockResolvedValue({ candidates: [other] })
    api.batch.mockResolvedValue({ adopted: [41], rejected: [], failed: [{ id: 42, error: '目标已更新' }] })
    mount()
    await screen.findByTestId('settle-item-42')
    fireEvent.click(screen.getByLabelText('选择候选 41'))
    fireEvent.click(screen.getByLabelText('选择候选 42'))
    expect(disabled(button('批量采纳（2）'))).toBe(true)
    fireEvent.click(button('预览所选'))
    await waitFor(() => expect(disabled(button('批量采纳（2）'))).toBe(false))
    fireEvent.click(button('批量采纳（2）'))
    await waitFor(() => expect(screen.queryByTestId('settle-item-41')).toBeNull())
    expect(api.batch).toHaveBeenCalledExactlyOnceWith(1, [42, 41], 'adopt', '', { 41: 'v41', 42: 'v42' })
    expect(get('settle-blocked').textContent).toBe('目标已更新')
    expect(disabled(get('settle-adopt'))).toBe(true)
  })

  it('更换单条忽略对象会清空理由，批量理由独立保存', async () => {
    api.candidates.mockResolvedValue({ candidates: [row, { ...row, id: 42 }] })
    mount()
    await screen.findByTestId('settle-item-41')
    choose('批量忽略理由', '不合设定')
    fireEvent.click(within(get('settle-item-41')).getByText('忽略'))
    choose('忽略理由', '人物重复')
    fireEvent.click(within(get('settle-item-42')).getByText('忽略'))
    expect(disabled(button('确认忽略'))).toBe(true)
    expect((screen.getByLabelText('批量忽略理由') as HTMLInputElement).value).toBe('不合设定')
    choose('忽略理由', ' 证据不清 ')
    fireEvent.click(button('确认忽略'))
    await waitFor(() => expect(api.reject).toHaveBeenCalledExactlyOnceWith(1, 42, '证据不清'))
    expect(api.adopt).not.toHaveBeenCalled()
  })

  it('嵌套状态只展示作者可读的字段和动作', () => {
    expect(changeText({ characters: [{ name: '阿岳', location: '渡口', internalId: 8 }],
      foreshadowing: [{ op: 'planted', description: '铜钱' }], ignored: 'hidden' }))
      .toBe('角色\n名称 · 阿岳\n地点 · 渡口\n伏笔\n动作 · 埋下\n说明 · 铜钱')
  })
})

describe('刷新后的候选筛选与提取范围', () => {
  const other = { ...row, id: 42, kind: 'foreshadow', chapterId: 11 }

  it('不切换已采纳筛选，撤销一项后仍在列表里的另一项也要重新预览', async () => {
    const adopted = { ...row, status: 'adopted', result: { canUndo: true } }
    const retained = { ...other, status: 'adopted', result: { canUndo: true } }
    api.candidates.mockResolvedValueOnce({ candidates: [adopted, retained] })
      .mockResolvedValue({ candidates: [row, retained] })
    api.undo.mockResolvedValue({ candidate: row })
    mount()
    choose('候选状态', 'adopted')
    const first = within(await screen.findByTestId('settle-item-41'))
    const second = within(get('settle-item-42'))
    for (const item of [first, second]) {
      fireEvent.click(item.getByTestId('settle-preview'))
      await item.findByText('采纳时写入')
      expect(disabled(item.getByTestId('settle-undo'))).toBe(false)
    }
    fireEvent.click(first.getByTestId('settle-undo'))
    await waitFor(() => expect(screen.queryByTestId('settle-item-41')).toBeNull())
    expect(api.undo).toHaveBeenCalledExactlyOnceWith(1, 41)
    expect(screen.getByLabelText('候选状态')).toHaveProperty('value', 'adopted')
    expect(screen.queryByTestId('settle-diff')).toBeNull()
    expect(disabled(within(get('settle-item-42')).getByTestId('settle-undo'))).toBe(true)
  })

  it('类别失效后显示所有类别，原类别再出现也不自动套用旧筛选', async () => {
    const both = { candidates: [row, other] }
    api.candidates.mockResolvedValueOnce(both).mockResolvedValueOnce({ candidates: [other] }).mockResolvedValue(both)
    mount()
    await screen.findByTestId('settle-item-41')
    choose('候选类别', row.kind)
    expect(screen.queryByTestId('settle-item-42')).toBeNull()
    fireEvent.click(button('刷新'))
    const select = screen.getByLabelText('候选类别')
    await waitFor(() => expect(within(select).getAllByRole('option')).toHaveLength(2))
    expect(select).toHaveProperty('value', '')
    expect(screen.queryByText('当前筛选条件下没有候选。')).toBeNull()
    expect(get('settle-item-42')).toBeTruthy()
    fireEvent.click(button('刷新'))
    await screen.findByTestId('settle-item-41')
    expect(select).toHaveProperty('value', '')
    expect(get('settle-item-42')).toBeTruthy()
  })

  it('来源章节失效后显示所有章节，保留仍有效的类别筛选', async () => {
    api.chapters.mockResolvedValueOnce({ chapters }).mockResolvedValue({ chapters: chapters.slice(1) })
    api.candidates.mockResolvedValue({ candidates: [row, other, { ...row, id: 43, chapterId: 11 }] })
    mount()
    await screen.findByTestId('settle-item-41')
    choose('候选类别', row.kind)
    choose('候选来源章节', '10')
    expect(screen.queryByTestId('settle-item-43')).toBeNull()
    fireEvent.click(button('刷新'))
    await waitFor(() => expect(screen.queryByTestId('settle-chapter-10')).toBeNull())
    expect(screen.getByLabelText('候选来源章节')).toHaveProperty('value', '')
    expect(screen.getByLabelText('候选类别')).toHaveProperty('value', row.kind)
    expect(get('settle-item-41')).toBeTruthy()
    expect(get('settle-item-43')).toBeTruthy()
    expect(screen.queryByTestId('settle-item-42')).toBeNull()
  })

  it('章节短暂消失后不自动加回已选 AI 范围，提交只含持续选中的章节', async () => {
    api.chapters.mockResolvedValueOnce({ chapters }).mockResolvedValueOnce({ chapters: chapters.slice(1) })
      .mockResolvedValue({ chapters })
    mount()
    await screen.findByTestId('settle-chapter-10')
    fireEvent.click(button('选中当前列表'))
    click('settle-llm-chapter_summary')
    expect(get('settle-estimate').textContent).toContain('2 次')
    fireEvent.click(button('刷新'))
    await waitFor(() => expect(screen.queryByTestId('settle-chapter-10')).toBeNull())
    expect(get('settle-estimate').textContent).toContain('1 次')
    fireEvent.click(button('刷新'))
    const restored = await screen.findByTestId('settle-chapter-10')
    expect(restored).toHaveProperty('checked', false)
    expect(get('settle-estimate').textContent).toContain('1 次')
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(false))
    click('settle-run')
    await waitFor(() => expect(api.run).toHaveBeenCalledExactlyOnceWith(1, {
      chapterIds: [11], llm: true, llmKinds: ['chapter_summary']
    }))
  })

  it('已选章节全部失效后禁用提取，绝不提交空范围', async () => {
    api.chapters.mockResolvedValueOnce({ chapters }).mockResolvedValue({ chapters: chapters.slice(1) })
    mount()
    await screen.findByTestId('settle-chapter-10')
    click('settle-chapter-10')
    click('settle-llm-chapter_summary')
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(false))
    fireEvent.click(button('刷新'))
    await waitFor(() => expect(screen.queryByTestId('settle-chapter-10')).toBeNull())
    expect(get('settle-estimate').textContent).toContain('0 次')
    expect(disabled(get('settle-run'))).toBe(true)
    click('settle-run')
    expect(api.run).not.toHaveBeenCalled()
  })

  it('刷新中不能提交，删章并新增章节后只提交仍有效的已选章节', async () => {
    const pending = deferred<unknown>()
    const added = { ...chapters[1], id: 12, title: '归舟', seq: 3 }
    api.chapters.mockResolvedValueOnce({ chapters }).mockReturnValueOnce(pending.promise)
    mount()
    await screen.findByTestId('settle-chapter-10')
    fireEvent.click(button('选中当前列表'))
    click('settle-llm-chapter_summary')
    expect(get('settle-estimate').textContent).toContain('2 章 × 1 类')
    fireEvent.click(button('刷新'))
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(true))
    click('settle-run')
    expect(api.run).not.toHaveBeenCalled()
    await act(async () => pending.resolve({ chapters: [chapters[1], added] }))
    expect(await screen.findByTestId('settle-chapter-12')).toHaveProperty('checked', false)
    expect(screen.queryByTestId('settle-chapter-10')).toBeNull()
    expect(get('settle-estimate').textContent).toContain('1 章 × 1 类')
    expect(get('settle-estimate').textContent).toContain('1 次')
    click('settle-run')
    await waitFor(() => expect(api.run).toHaveBeenCalledExactlyOnceWith(1, {
      chapterIds: [11], llm: true, llmKinds: ['chapter_summary']
    }))
  })

  it('原分卷消失后恢复，选择全部分卷仍能看到其他分卷', async () => {
    api.chapters.mockResolvedValueOnce({ chapters }).mockResolvedValueOnce({ chapters: chapters.slice(1) })
      .mockResolvedValue({ chapters })
    mount()
    await screen.findByTestId('settle-chapter-10')
    choose('按分卷查看章节', '7')
    expect(screen.queryByTestId('settle-chapter-11')).toBeNull()
    fireEvent.click(button('刷新'))
    await screen.findByTestId('settle-chapter-11')
    fireEvent.click(button('刷新'))
    const volume = await screen.findByLabelText('按分卷查看章节')
    expect(volume).toHaveProperty('value', '')
    expect(get('settle-chapter-10')).toBeTruthy()
    expect(get('settle-chapter-11')).toBeTruthy()
  })
})

describe('AI 提取确认的正文版本', () => {
  const list = chapters.map((c, i) => ({ ...c, sourceHash: String(i).repeat(64) }))

  it('刷新后正文改变的章节需重新勾选，提交仍选章节的版本、类别与次数', async () => {
    const next = [{ ...list[0], sourceHash: 'f'.repeat(64) }, list[1]]
    api.chapters.mockResolvedValueOnce({ chapters: list }).mockResolvedValue({ chapters: next })
    mount()
    await screen.findByTestId('settle-chapter-10')
    fireEvent.click(button('选中当前列表'))
    click('settle-llm-chapter_summary')
    click('settle-llm-timeline_event')
    expect(get('settle-estimate').textContent).toContain('4 次')
    fireEvent.click(button('刷新'))
    await waitFor(() => expect(get('settle-chapter-10')).toHaveProperty('checked', false))
    expect(get('settle-chapter-11')).toHaveProperty('checked', true)
    expect(get('settle-estimate').textContent).toContain('2 次')
    click('settle-run')
    const llmKinds = ['chapter_summary', 'timeline_event']
    await waitFor(() => expect(api.run).toHaveBeenCalledExactlyOnceWith(1, {
      chapterIds: [11], llm: true, llmKinds,
      confirmation: { sources: { 11: list[1].sourceHash }, llmKinds, requests: 2 }
    }))
  })

  it('提交时版本冲突自动重读清单，移除失效选择且不自动再发', async () => {
    api.chapters.mockResolvedValueOnce({ chapters: list })
      .mockResolvedValue({ chapters: [{ ...list[0], sourceHash: 'e'.repeat(64) }] })
    api.run.mockRejectedValueOnce(new Error('正文已修改，请重新选择章节'))
    mount()
    await screen.findByTestId('settle-chapter-10')
    click('settle-chapter-10')
    click('settle-llm-chapter_summary')
    await waitFor(() => expect(disabled(get('settle-run'))).toBe(false))
    click('settle-run')
    await waitFor(() => expect(api.chapters).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(get('settle-chapter-10')).toHaveProperty('checked', false))
    expect(disabled(get('settle-run'))).toBe(true)
    expect(api.run).toHaveBeenCalledTimes(1)
  })
})
