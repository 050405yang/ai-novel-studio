import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

const retryDelay = 60_000

function formatLocalDay(now: Date): string {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-')
}

export function useDailyProgressDate(novelId: number, date: string, enabled: boolean): boolean {
  const cache = useQueryClient()
  const [today, setToday] = useState(() => formatLocalDay(new Date()))

  useEffect(() => {
    if (!enabled) return
    let timer: number | undefined
    let attemptedDay: string | undefined
    let attemptedAt = 0
    function refresh(): void {
      window.clearTimeout(timer)
      const now = new Date()
      const day = formatLocalDay(now)
      const next = new Date(now)
      next.setHours(24, 0, 0, 250)
      const untilMidnight = next.getTime() - now.getTime()
      setToday(day)

      let wait = untilMidnight
      if (day !== date) {
        const elapsed = now.getTime() - attemptedAt
        if (attemptedDay !== day || elapsed < 0 || elapsed >= retryDelay) {
          attemptedDay = day
          attemptedAt = now.getTime()
          // 与统计页已有读取合并，失败或仍返回旧日期则稍后重试。
          void cache.invalidateQueries({ queryKey: ['novel-stats', novelId], exact: true }, { cancelRefetch: false })
        }
        wait = Math.min(wait, retryDelay - (now.getTime() - attemptedAt))
      }
      timer = window.setTimeout(refresh, Math.max(1, wait))
    }
    function onVisible(): void {
      if (!document.hidden) refresh()
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [cache, date, enabled, novelId])

  return today === date
}
