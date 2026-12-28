// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useActionFeedback } from '../client/src/pages/chapter/hooks/useActionFeedback'

describe('章节操作提示', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it.each(['正文已更新', '已保存'])('后到的“%s”独享两秒，即使与前一条同文', message => {
    const { result } = renderHook(() => useActionFeedback())
    act(() => result.current.notify('已保存'))
    act(() => { vi.advanceTimersByTime(1800) })
    act(() => result.current.notify(message))
    act(() => { vi.advanceTimersByTime(1999) })
    expect(result.current.actionMsg).toBe(message)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current.actionMsg).toBeNull()
  })

  it('同一轮连续通知只留最后一项，卸载释放计时器且不影响其他实例', () => {
    const first = renderHook(() => useActionFeedback())
    const second = renderHook(() => useActionFeedback())
    const timers = vi.getTimerCount()
    act(() => {
      first.result.current.notify('已保存')
      first.result.current.notify('已更新')
      second.result.current.notify('已生成')
    })
    expect(first.result.current.actionMsg).toBe('已更新')
    expect(vi.getTimerCount()).toBe(timers + 2)
    const lateNotify = first.result.current.notify
    first.unmount()
    lateNotify('过期回执')
    expect(vi.getTimerCount()).toBe(timers + 1)
    act(() => { vi.advanceTimersByTime(2000) })
    expect(second.result.current.actionMsg).toBeNull()
  })
})
