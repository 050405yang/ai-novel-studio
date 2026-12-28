// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { MaterialPanel, type MaterialDrafts } from '../client/src/pages/chapter/MaterialPanel'
import { useChapterArtifacts } from '../client/src/pages/chapter/hooks/useChapterArtifacts'

const api = vi.hoisted(() => ({
  get: vi.fn(), addSupplement: vi.fn(), deleteSupplement: vi.fn(), chapterRefine: vi.fn(),
  backfill: vi.fn(), toast: vi.fn(), confirm: vi.fn()
}))
vi.mock('../client/src/api', () => ({ novelApi: api, chapterMaterialsApi: api }))
vi.mock('../client/src/components/toastGlobal', () => ({ useToast: () => ({ toast: api.toast }) }))
beforeEach(() => {
  const sections = [
    ['task_outline', '细化任务单', 'refine'], ['facts_continuity', '状态回灌', 'backfill'],
    ['tentative_warnings', '补充提醒', 'supplement']
  ].map(([key, label, fillAction], index) => ({
    key, label, index, fillLabel: label, fillAction, completeness: 'empty', chars: 0, sources: [], supplements: []
  }))
  api.get.mockResolvedValue({ sections, availableSections: sections, counts: { full: 0, partial: 0, empty: 3 } })
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

type Props = React.ComponentProps<typeof MaterialPanel>
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const input = () => screen.getByPlaceholderText(/手工补充材料/) as HTMLInputElement
const write = (value: string) => fireEvent.change(input(), { target: { value } })
const confirm = () => api.confirm.mock.calls[0][0].action()

async function setup(options: Partial<Props> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  const props = { novelId: 7, chapterId: 3, content: '云雾散开。', confirmFn: api.confirm, ...options }
  const ui = () => <QueryClientProvider client={qc}><MemoryRouter><MaterialPanel {...props} /></MemoryRouter></QueryClientProvider>
  const view = render(ui())
  click('查看十段材料')
  await screen.findByRole('button', { name: '状态回灌' })
  return { ...view, update: async (next: Partial<Props>) => {
    Object.assign(props, next)
    view.rerender(ui())
    await screen.findByPlaceholderText(/手工补充材料/)
  } }
}

describe('材料面板的付费入口和本章输入', () => {
  it('独立面板使用实际确认框，取消和 Escape 均不请求，确认后只发一次', async () => {
    await setup({ confirmFn: undefined })
    click('细化任务单')
    expect(screen.getByText(/结果会直接替换本章任务单/)).toBeTruthy()
    click('取消')
    click('细化任务单')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(api.chapterRefine).not.toHaveBeenCalled()
    expect(screen.queryByText(/结果会直接替换本章任务单/)).toBeNull()
    click('细化任务单')
    expect(document.activeElement?.textContent).toBe('细化任务单')
    await act(async () => { fireEvent.click(document.activeElement!) })
    expect(api.chapterRefine).toHaveBeenCalledExactlyOnceWith(7, 3)
    expect(screen.queryByText(/结果会直接替换本章任务单/)).toBeNull()
  })
  it('切章加载时子面板卸载，恢复后仍按原章保留未发送材料', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
    function Host({ chapterId }: { chapterId: number | null }) {
      const drafts = useState<MaterialDrafts>({})
      return <QueryClientProvider client={qc}><MemoryRouter>
        {chapterId !== null && <MaterialPanel novelId={7} chapterId={chapterId} draftState={drafts} />}
      </MemoryRouter></QueryClientProvider>
    }
    const view = render(<Host chapterId={3} />)
    const show = async () => {
      click('查看十段材料')
      await screen.findByPlaceholderText(/手工补充材料/)
    }
    await show()
    write('三章提醒')
    view.rerender(<Host chapterId={null} />)
    view.rerender(<Host chapterId={4} />)
    await show()
    expect(input().value).toBe('')
    write('四章提醒')
    view.rerender(<Host chapterId={null} />)
    view.rerender(<Host chapterId={3} />)
    await show()
    expect(input().value).toBe('三章提醒')
    expect(api.addSupplement).not.toHaveBeenCalled()
  })
  it.each([
    ['细化任务单', 'chapterRefine', /标题.*摘要.*任务单.*模型.*替换/],
    ['状态回灌', 'backfill', /已保存.*正文.*模型.*伏笔.*势力/]
  ] as const)('%s 说明费用及实际影响，重复确认只发送一次', async (name, key, scope) => {
    await setup()
    click(name)
    expect(api[key]).not.toHaveBeenCalled()
    const dialog = api.confirm.mock.calls[0][0]
    expect(dialog.message).toMatch(scope)
    expect(dialog.message).toMatch(/费用/)
    await act(async () => { confirm(); confirm() })
    expect(api[key]).toHaveBeenCalledExactlyOnceWith(7, 3)
  })
  it('调用工作区回灌动作，将结果交给同一个待确认区，不再另调模型', async () => {
    const onBackfill = vi.fn().mockResolvedValue(undefined)
    const withBusy = vi.fn(async (_key: string, task: () => Promise<void>) => task())
    await setup({ onBackfill, withBusy })
    click('状态回灌')
    await act(async () => confirm())
    expect(withBusy).toHaveBeenCalledExactlyOnceWith('backfill', expect.any(Function))
    expect(onBackfill).toHaveBeenCalledTimes(1)
    expect(api.backfill).not.toHaveBeenCalled()
  })
  it('模型忙碌时禁止再发请求，但可以手填；空正文能细化任务单', async () => {
    const { update } = await setup({ modelBusy: true })
    expect(button('细化任务单').disabled).toBe(true)
    expect(button('状态回灌').disabled).toBe(true)
    expect(button('补充提醒').disabled).toBe(false)
    click('补充提醒')
    expect(api.confirm).not.toHaveBeenCalled()
    await update({ modelBusy: false, content: '' })
    expect(button('状态回灌').disabled).toBe(true)
    click('细化任务单')
    await act(async () => confirm())
    expect(api.chapterRefine).toHaveBeenCalledTimes(1)
  })
  it.each(['book', 'chapter', 'text', 'busy', 'unmount'])('%s 后旧确认失效', async change => {
    const { update, unmount } = await setup()
    click('状态回灌')
    if (change === 'book') await update({ novelId: 8 })
    if (change === 'chapter') { await update({ chapterId: 4 }); await update({ chapterId: 3 }) }
    if (change === 'text') await update({ content: '改稿。' })
    if (change === 'busy') await update({ modelBusy: true })
    if (change === 'unmount') unmount()
    expect(api.confirm).toHaveBeenCalledOnce()
    await act(async () => confirm())
    expect(api.backfill).not.toHaveBeenCalled()
  })
  it.each([true, false])('切章后旧模型结果不污染新章，成功为 %s', async ok => {
    let finish!: () => void
    api.chapterRefine.mockReturnValue(new Promise<void>((yes, no) => { finish = () => ok ? yes() : no(new Error('旧章失败')) }))
    const { update } = await setup()
    click('细化任务单')
    if (api.confirm.mock.calls.length) act(() => { confirm() })
    await update({ chapterId: 4 })
    await act(async () => finish())
    expect(api.toast).not.toHaveBeenCalled()
    expect(screen.queryByText(/旧章失败/)).toBeNull()
  })
  it('不同书章的材料草稿互相隔离，切回仍可继续', async () => {
    const { update } = await setup()
    write('第三章补充')
    await update({ chapterId: 4 })
    expect(input().value).toBe('')
    write('第四章补充')
    await update({ novelId: 8 })
    expect(input().value).toBe('')
    await update({ novelId: 7, chapterId: 3 })
    expect(input().value).toBe('第三章补充')
  })
  it('保存过程中继续输入时不清空新草稿', async () => {
    let finish!: () => void
    api.addSupplement.mockReturnValue(new Promise<void>(yes => { finish = yes }))
    await setup()
    write('已提交')
    click('保存补充材料')
    write('新增一段')
    await act(async () => finish())
    expect(input().value).toBe('新增一段')
  })
  it('过期的工作区回灌错误不在新章显示', async () => {
    let finish!: () => void
    api.backfill.mockReturnValue(new Promise<void>((_yes, no) => { finish = () => no(new Error('过期的回灌错误')) }))
    const onActionError = vi.fn()
    const props = { novelId: 7, selectedChapter: 3, notify: vi.fn(), onActionError, readContent: () => '河岸' }
    const hook = renderHook((p: typeof props) => useChapterArtifacts(p as unknown as Parameters<typeof useChapterArtifacts>[0]), { initialProps: props })
    const request = hook.result.current.backfill()
    hook.rerender({ ...props, selectedChapter: 4 })
    await act(async () => { finish(); await request })
    expect(onActionError).not.toHaveBeenCalledWith('过期的回灌错误')
  })
})
