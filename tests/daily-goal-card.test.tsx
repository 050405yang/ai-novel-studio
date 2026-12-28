// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { DailyWritingGoal } from '../shared/src/types'
import { DailyGoalCard } from '../client/src/components/DailyGoalCard'

const save = vi.hoisted(() => vi.fn<(id: number, target: number | null) => Promise<DailyWritingGoal>>())
vi.mock('../client/src/api', () => ({ novelApi: { setDailyGoal: save } }))

function goal(target: number | null, todayWords = 0, streak = 0, date = new Date().toLocaleDateString('sv-SE')): DailyWritingGoal {
  return { target, todayWords, streak, date }
}
const key = (id: number) => ['novel-stats', id]
const book = (id: number, dailyGoal: DailyWritingGoal) => ({ title: '合成书' + id, dailyGoal })
type Stats = ReturnType<typeof book>
let cache: QueryClient
const read = vi.fn<(id: number) => Promise<Stats>>()

// 保留真实查询订阅、按书挂载和统计缓存，只替换网络及与目标无关的统计面板。
function StatsView({ id }: { id: number }) {
  const { data } = useQuery({ queryKey: key(id), queryFn: () => read(id) })
  return data ? <DailyGoalCard key={id} novelId={id} goal={data.dailyGoal} /> : null
}

function show(first: DailyWritingGoal, second = goal(800, 27)) {
  cache = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { retry: false } }
  })
  cache.setQueryData(key(1), book(1, first))
  cache.setQueryData(key(2), book(2, second))
  const view = (id: number) => <QueryClientProvider client={cache}><StatsView id={id} /></QueryClientProvider>
  const { rerender } = render(view(1))
  return (id: number) => rerender(view(id))
}
function pending<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { resolve, reject, promise }
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const field = () => screen.getByRole('textbox', { name: '每天新增' }) as HTMLInputElement

afterEach(() => {
  cleanup()
  cache.clear()
  vi.useRealTimers()
  save.mockReset()
  read.mockReset()
})

describe('统计页每日写作目标', () => {
  it('默认关闭，键盘可取消、开启、修改、关闭并重开，原有统计和今日进度保留', async () => {
    const user = userEvent.setup()
    show(goal(null))
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByText(/下一次保存/)).toBeTruthy()
    await user.click(button('设置每日目标'))
    expect(field()).toBe(document.activeElement)
    await user.keyboard('30{Escape}')
    await waitFor(() => expect(button('设置每日目标')).toBe(document.activeElement))
    expect(save).not.toHaveBeenCalled()
    save.mockResolvedValueOnce(goal(1))
    await user.keyboard('{Enter}')
    expect(field().value).toBe('')
    await user.keyboard('1{Enter}')
    await screen.findByText('还差 1 字')
    expect(save).toHaveBeenCalledWith(1, 1)
    await user.click(button('修改目标'))
    expect(field().value).toBe('1')
    save.mockResolvedValueOnce(goal(20, 3))
    await user.keyboard('20{Enter}')
    await screen.findByText('还差 17 字')
    expect(save).toHaveBeenLastCalledWith(1, 20)
    save.mockResolvedValueOnce(goal(null, 3))
    await user.click(button('关闭目标'))
    await screen.findByRole('button', { name: '设置每日目标' })
    expect(save).toHaveBeenLastCalledWith(1, null)
    expect(screen.queryByRole('progressbar')).toBeNull()
    save.mockResolvedValueOnce(goal(10, 3))
    await user.click(button('设置每日目标'))
    await user.type(field(), '10{Enter}')
    await screen.findByText('还差 7 字')
    expect(cache.getQueryData(key(1))).toEqual(book(1, goal(10, 3)))
    expect(cache.getQueryData(key(2))).toEqual(book(2, goal(800, 27)))
  })

  it.each(['', '   ', '0', '-1', '+1', '2.5', '1e2', '0x10', '１', '字', '9007199254740992'])(
    '拦住无效输入「%s」，保留原值并允许改正', value => {
      show(goal(10, 2))
      fireEvent.click(button('修改目标'))
      fireEvent.change(field(), { target: { value } })
      fireEvent.click(button('保存目标'))
      expect(screen.getByRole('alert').textContent).toContain('整数')
      expect(field().getAttribute('aria-describedby')?.split(' ')).toContain(screen.getByRole('alert').id)
      expect(field().getAttribute('aria-invalid')).toBe('true')
      expect(field()).toBe(document.activeElement)
      expect(field().value).toBe(value)
      expect(save).not.toHaveBeenCalled()
      fireEvent.change(field(), { target: { value: '20' } })
      expect(screen.queryByRole('alert')).toBeNull()
      fireEvent.click(button('取消'))
      expect(screen.getByText('还差 8 字')).toBeTruthy()
    })

  it('同一帧双提交只发一次，保存中不能取消或关闭', async () => {
    const result = pending<DailyWritingGoal>()
    save.mockReturnValueOnce(result.promise)
    show(goal(null))
    fireEvent.click(button('设置每日目标'))
    fireEvent.change(field(), { target: { value: ' 0010 ' } })
    const form = field().form!
    act(() => {
      fireEvent.submit(form)
      fireEvent.submit(form)
    })
    await screen.findByRole('button', { name: '正在保存…' })
    expect(screen.getByRole('status').textContent).toContain('正在保存')
    expect(field().disabled).toBe(true)
    expect(button('取消').disabled).toBe(true)
    fireEvent.keyDown(form, { key: 'Escape' })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith(1, 10)
    result.resolve(goal(10))
    await screen.findByText('还差 10 字')
  })

  it('保存或关闭失败时留住已保存目标和表单，原地重试后恢复', async () => {
    show(goal(80, 10))
    save.mockRejectedValueOnce(new Error('无法写入')).mockResolvedValueOnce(goal(60, 10))
    fireEvent.click(button('修改目标'))
    fireEvent.change(field(), { target: { value: '60' } })
    // Chromium 禁用聚焦的控件时会撤销焦点，jsdom 需要显式模拟。
    field().blur()
    fireEvent.click(button('保存目标'))
    expect((await screen.findByRole('alert')).textContent).toContain('保存目标失败')
    await waitFor(() => expect(document.activeElement).toBe(field()))
    expect(field().value).toBe('60')
    expect(screen.getByText('还差 70 字')).toBeTruthy()
    fireEvent.click(button('重试保存'))
    await screen.findByText('还差 50 字')
    save.mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce(goal(null, 10))
    await waitFor(() => expect(document.activeElement).toBe(button('修改目标')))
    button('修改目标').blur()
    fireEvent.click(button('关闭目标'))
    expect((await screen.findByRole('alert')).textContent).toContain('关闭目标失败')
    await waitFor(() => expect(document.activeElement).toBe(button('关闭目标')))
    expect(screen.getByRole('progressbar').getAttribute('aria-valuemax')).toBe('60')
    fireEvent.click(button('关闭目标'))
    await screen.findByRole('button', { name: '设置每日目标' })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(save.mock.calls).toEqual([[1, 60], [1, 60], [1, null], [1, null]])
  })

  it('等待期间已经移到卡片外，失败不能抢走焦点', async () => {
    const result = pending<DailyWritingGoal>()
    save.mockReturnValueOnce(result.promise)
    show(goal(40))
    render(<button>查看章节</button>)
    fireEvent.click(button('修改目标'))
    fireEvent.click(button('保存目标'))
    await screen.findByRole('button', { name: '正在保存…' })
    button('查看章节').focus()
    await act(async () => result.reject(new Error('写入失败')))
    await screen.findByRole('alert')
    expect(document.activeElement).toBe(button('查看章节'))
  })

  it.each([100, 128])('达标或超额时进度封顶，读屏仍报告实际 %s 字', count => {
    show(goal(100, count, 4))
    const region = within(screen.getByRole('region', { name: '每日写作目标' }))
    const progress = region.getByRole('progressbar', { name: '今日新增字数' })
    expect(progress.getAttribute('aria-valuenow')).toBe('100')
    expect(progress.getAttribute('aria-valuetext')).toContain('今日新增 ' + count + ' 字')
    expect((progress.firstElementChild as HTMLElement).style.width).toBe('100%')
    expect(region.getByText(/今日达标/).textContent).toBe(count === 100 ? '今日达标' : '今日达标，超出 28 字')
    expect(region.getByText(/连续达标/).textContent).toContain('4 天')
  })

  it('快速切书后，前书的迟到响应只更新原书，后书输入与焦点不变', async () => {
    const result = pending<DailyWritingGoal>()
    save.mockReturnValueOnce(result.promise)
    const switchBook = show(goal(10, 1))
    fireEvent.click(button('修改目标'))
    fireEvent.change(field(), { target: { value: '50' } })
    fireEvent.click(button('保存目标'))
    await screen.findByRole('button', { name: '正在保存…' })
    switchBook(2)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByText('还差 773 字')).toBeTruthy()
    switchBook(1)
    expect(button('修改目标').disabled).toBe(true)
    switchBook(2)
    fireEvent.click(button('修改目标'))
    fireEvent.change(field(), { target: { value: '200' } })
    result.resolve(goal(50, 1))
    await waitFor(() => expect(cache.getQueryData(key(1))).toEqual(book(1, goal(50, 1))))
    expect(field().value).toBe('200')
    expect(field()).toBe(document.activeElement)
    expect(save.mock.calls).toEqual([[1, 50]])
    switchBook(1)
    expect(screen.getByText('还差 49 字')).toBeTruthy()
  })

  it('早于保存发出的统计读取即使晚到，也不会覆盖刚保存的目标', async () => {
    const old = pending<Stats>()
    read.mockReturnValueOnce(old.promise)
    save.mockResolvedValueOnce(goal(70, 3))
    show(goal(20, 3))
    const refresh = cache.invalidateQueries({ queryKey: key(1) })
    fireEvent.click(button('修改目标'))
    fireEvent.change(field(), { target: { value: '70' } })
    fireEvent.click(button('保存目标'))
    await screen.findByText('还差 67 字')
    old.resolve(book(1, goal(20, 3)))
    await refresh
    expect(cache.getQueryData(key(1))).toEqual(book(1, goal(70, 3)))
  })

  it('午夜读取失败时不把昨天当作今日，恢复后自动重试且不丢编辑中的目标', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2028, 1, 28, 23, 59, 59))
    read.mockRejectedValueOnce(new Error('暂时离线'))
      .mockResolvedValueOnce(book(1, goal(10, 0, 1, '2028-02-29')))
    show(goal(10, 11, 1))
    fireEvent.click(button('修改目标'))
    fireEvent.change(field(), { target: { value: '42' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(read.mock.calls).toEqual([[1]])
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByText(/今天的进度尚未更新/)).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    expect(read.mock.calls).toEqual([[1], [1]])
    expect(screen.getByText('还差 10 字')).toBeTruthy()
    expect(field().value).toBe('42')
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000) })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('睡眠越过午夜后唤醒，迟到的昨天响应不会阻止重新读取今天', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2028, 1, 28, 23, 30))
    show(goal(10, 11, 1))
    read.mockResolvedValueOnce(book(1, goal(10, 11, 1, '2028-02-28')))
      .mockResolvedValueOnce(book(1, goal(10, 3, 0, '2028-03-01')))
    vi.setSystemTime(new Date(2028, 2, 1, 9))
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(100)
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/今日达标/)).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000) })
    expect(screen.getByText('还差 7 字')).toBeTruthy()
    expect(read.mock.calls).toEqual([[1], [1]])
  })

  it('本地午夜只刷新当前开启的书，闰日后仍会再刷新，离开时清理定时器', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2028, 1, 28, 23, 59, 59))
    read.mockResolvedValueOnce(book(1, goal(10, 0, 1, '2028-02-29')))
      .mockResolvedValueOnce(book(1, goal(10, 0, 0, '2028-03-01')))
    const switchBook = show(goal(10, 11, 1), goal(null))
    async function advance(ms: number) {
      await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    }
    await advance(900)
    expect(read).not.toHaveBeenCalled()
    await advance(1000)
    expect(read.mock.calls).toEqual([[1]])
    expect(screen.getByText('2028-02-29')).toBeTruthy()
    expect(screen.getByText('还差 10 字')).toBeTruthy()
    await advance(24 * 3600_000)
    expect(screen.getByText('2028-03-01')).toBeTruthy()
    switchBook(2)
    await advance(24 * 3600_000)
    expect(read.mock.calls).toEqual([[1], [1]])
  })
})
