// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { analyzeGoldenThree } from '../server/src/services/consistency/goldenThree'
import { GoldenThreePanel } from '../client/src/components/GoldenThreePanel'
import type { OpeningChoice } from '../client/src/components/OpeningCheckPanel'

const api = vi.hoisted(() => ({
  goldenThree: vi.fn(),
  openingPlan: async () => ({ templates: [], hookTypes: [], suggestions: [{ code: 'GOLDEN_THREE_ISSUES', message: '默认检查的旧结果' }] }),
  payoffLoop: async () => null, foreshadowCross: async () => null, tensionPolicy: async () => null
}))
vi.mock('../client/src/api', () => ({ campaign7Api: api }))

function report(novel: number, choices: OpeningChoice) {
  const chapterOptions = Array.from({ length: 9 }, (_, i) => ({ id: 100 * novel + i, chapterNo: i + 2, title: '书' + novel + '·河岸' + i }))
  const chapters = chapterOptions
    .filter(c => !choices.chapterIds?.length || choices.chapterIds.includes(c.id))
    .map(c => ({ ...c, chapterId: c.id, content: '雨后，河边的矮凳上又叠了一双湿鞋。' }))
  return { ...analyzeGoldenThree({ chapters, config: choices }), chapterOptions }
}
const defaults = { expectConflict: true, expectPower: true }
let client: QueryClient
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  api.goldenThree.mockImplementation(async (novel, choices) => report(novel, choices))
})
afterEach(() => {
  cleanup()
  client.clear()
  vi.resetAllMocks()
})
const panel = (novelId: number) => <QueryClientProvider client={client}><GoldenThreePanel novelId={novelId} /></QueryClientProvider>
const result = () => screen.findByTestId('golden-result')
const chapter = (i: number) => screen.getByLabelText('第' + (i + 2) + '章 书1·河岸' + i) as HTMLInputElement
const openChoices = () => fireEvent.click(screen.getByText('换章节'))
const select = async (i: number) => { fireEvent.click(chapter(i)); await result() }

describe('开篇检查联动', () => {
  it('快速勾选按书中顺序，选满可取消，不丢目录，清空后恢复前三章', async () => {
    render(panel(1))
    await result()
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, defaults)
    expect(screen.queryByText('默认检查的旧结果')).toBeNull()
    openChoices()
    fireEvent.click(chapter(7))
    fireEvent.click(chapter(1))
    await select(5)
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, { ...defaults, chapterIds: [101, 105, 107] })
    expect(chapter(8).disabled).toBe(true)
    expect(chapter(1).disabled).toBe(false)
    await select(1)
    expect(chapter(8).disabled).toBe(false)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '河岸8' } })
    expect(chapter(7).checked).toBe(true)
    await select(8)
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, { ...defaults, chapterIds: [105, 107, 108] })
    fireEvent.click(screen.getByRole('button', { name: '恢复默认章节' }))
    await result()
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, defaults)
    expect(chapter(8).checked).toBe(false)
    expect(chapter(1).disabled).toBe(false)
  })

  it.each([{ removed: [1] }, { removed: [1, 2, 3] }])('满选后第 $removed 项清空或删除时释放名额，保留其余勾选', async ({ removed }) => {
    render(panel(1))
    await result()
    openChoices()
    await select(1)
    await select(2)
    const remaining = [1, 2, 3].filter(i => !removed.includes(i)).map(i => 100 + i)
    api.goldenThree.mockImplementationOnce(async () => {
      const next = report(1, { ...defaults, chapterIds: remaining.length ? remaining : [-1] })
      next.chapterOptions = next.chapterOptions.filter(c => !removed.includes(c.id - 100))
      return next
    })
    await select(3)
    expect((await result()).textContent).toContain(remaining.length ? '部分所选章节已无正文或已删除' : '所选章节没有可检查的正文')
    expect(chapter(4).disabled).toBe(false)
    expect(screen.getByTestId('opening-check').textContent).not.toContain('已选满')
    await select(4)
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, { ...defaults, chapterIds: [...remaining, 104] })
  })

  it('写法和手动开关互不丢失选章，换书重置写法、选章和检索', async () => {
    const view = render(panel(1))
    await result()
    openChoices()
    await select(4)
    fireEvent.click(screen.getByLabelText('慢热 / 群像'))
    const slow = await result()
    expect(slow.textContent).toContain('少于 3 章不扣分')
    expect(slow.textContent).not.toMatch(/未识别到特殊能力|前文无对话|未识别到直接冲突/)
    expect(screen.getByTestId('opening-check').textContent).toContain('对话和章末钩子仅供参考')
    fireEvent.click(screen.getByTestId('golden-conflict'))
    expect((await result()).textContent).toContain('未识别到直接冲突')
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, { openingStyle: 'slow-ensemble', chapterIds: [104], expectConflict: true, expectPower: false })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '河岸4' } })
    view.rerender(panel(2))
    await result()
    expect(api.goldenThree).toHaveBeenLastCalledWith(2, defaults)
    expect(screen.getByTestId('opening-check').textContent).not.toContain('书1')
    expect((screen.getByLabelText('常规') as HTMLInputElement).checked).toBe(true)
    openChoices()
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
  })

  it('旧选章结果迟到时不回闪，读取出错时允许恢复默认', async () => {
    render(panel(1))
    await result()
    openChoices()
    let finish!: (value: ReturnType<typeof report>) => void
    api.goldenThree.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    fireEvent.click(chapter(8))
    expect(screen.queryByTestId('golden-result')).toBeNull()
    await select(2)
    await act(async () => { finish(report(1, { ...defaults, chapterIds: [108] })) })
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect((await result()).textContent).toContain('书1·河岸2')
    api.goldenThree.mockRejectedValueOnce(new Error('读取中断'))
    fireEvent.click(chapter(2))
    await screen.findByRole('alert')
    expect(screen.queryByTestId('golden-result')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '恢复默认章节' }))
    await result()
    expect(api.goldenThree).toHaveBeenLastCalledWith(1, defaults)
  })
})
