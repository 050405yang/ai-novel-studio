import { useEffect, useId, useRef, useState } from 'react'
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Target } from 'lucide-react'
import { novelApi } from '../api'
import type { DailyWritingGoal, NovelStats } from '../types'
import { useDailyProgressDate } from './useDailyProgressDate'
import './daily-goal.css'

const estimate = '每章只算超过当天最高字数的部分，按手写和粘贴的汉字估算。等长改稿、删后补回、导入、AI 直接写入和还原不计。'

export function DailyGoalCard({ novelId, goal }: { novelId: number; goal: DailyWritingGoal }): React.JSX.Element {
  const cache = useQueryClient()
  const fieldId = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const [validation, setValidation] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const closeTrigger = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const locked = useRef(false)
  const { target, todayWords, streak, date } = goal
  const currentProgress = useDailyProgressDate(novelId, date, target !== null)
  const editing = draft !== null
  const reached = target !== null && todayWords >= target
  const mutationKey = ['daily-goal', novelId]
  const busy = useIsMutating({ mutationKey }) > 0

  const save = useMutation({
    mutationKey,
    mutationFn: (value: number | null) => novelApi.setDailyGoal(novelId, value),
    onSuccess: async updated => {
      // 取消修改前发出的读请求，避免迟到的响应覆盖新目标。离开本书后仍只更新原书缓存。
      const queryKey = ['novel-stats', novelId]
      await cache.cancelQueries({ queryKey, exact: true })
      cache.setQueryData<NovelStats>(queryKey, prev => prev && { ...prev, dailyGoal: updated })
    }
  })

  useEffect(() => {
    if (editing) {
      input.current?.focus()
      input.current?.select()
    }
  }, [editing])

  useEffect(() => {
    // 仅在禁用控件导致焦点落回页面时恢复，照顾请求期间已经继续导航的作者。
    if (!busy && save.isError && document.activeElement === document.body) {
      if (editing) input.current?.focus()
      else closeTrigger.current?.focus()
    }
  }, [busy, editing, save.isError])

  function dismiss(): void {
    setDraft(null)
    setValidation('')
    save.reset()
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) trigger.current?.focus()
    })
  }

  function submit(value: number | null): void {
    if (locked.current || busy) return
    locked.current = true
    save.mutate(value, {
      onSuccess: dismiss,
      onSettled: () => { locked.current = false }
    })
  }

  const onEdit = (): void => {
    if (busy || locked.current) return
    save.reset()
    setDraft(target === null ? '' : String(target))
  }

  return (
    <>
    <section className="panel daily-goal" aria-label="每日写作目标" aria-busy={busy}>
      <div className="daily-goal-heading">
        <div className="daily-goal-title">
          <Target size={17} aria-hidden="true" />
          <strong>每日写作目标</strong>
          {target !== null && <time dateTime={date}>{date}</time>}
        </div>
        {!editing && (
          <div className="daily-goal-actions">
            <button ref={trigger} type="button" disabled={busy} onClick={onEdit}
              className={target === null ? 'primary' : 'ghost'}>
              {target === null ? '设置每日目标' : '修改目标'}
            </button>
          {target !== null && <button ref={closeTrigger} type="button" className="ghost" disabled={busy}
              title="关闭后暂停记录，保留已记进度" onClick={() => submit(null)}>
              {busy ? '正在关闭…' : '关闭目标'}
            </button>}
          </div>
        )}
      </div>

      {target !== null && !currentProgress && (
        <p className="daily-goal-note" aria-live="polite">今天的进度尚未更新，系统会自动重试。</p>
      )}
      {target !== null && currentProgress && (
        <div className={reached ? 'daily-goal-progress is-reached' : 'daily-goal-progress'}>
          <div className="daily-goal-metrics" aria-live="polite">
            <span>今日新增 <strong>{todayWords}</strong> / {target} 字</span>
            <span className="daily-goal-status">{reached
              ? <><CheckCircle2 size={15} aria-hidden="true" />今日达标{todayWords > target && `，超出 ${todayWords - target} 字`}</>
              : `还差 ${target - todayWords} 字`}</span>
            <span className="daily-goal-streak">连续达标 <b>{streak}</b> 天</span>
          </div>
          <div className="daily-goal-track" role="progressbar" aria-label="今日新增字数"
            aria-valuemin={0} aria-valuenow={Math.min(todayWords, target)} aria-valuemax={target}
            aria-valuetext={`今日新增 ${todayWords} 字，目标 ${target} 字`}>
            <span style={{ width: Math.min(100, todayWords / target * 100) + '%' }} />
          </div>
        </div>
      )}

      {editing && (
        <form className="daily-goal-form" noValidate onSubmit={event => {
          event.preventDefault()
          if (busy || locked.current) return
          const value = Number(draft)
          if (!/^\d+$/.test(draft.trim()) || !Number.isSafeInteger(value) || value < 1) {
            setValidation('请输入大于 0 的整数字数，例如 1000。')
            input.current?.focus()
            return
          }
          submit(value)
        }} onKeyDown={event => {
          if (event.key === 'Escape' && !busy && !locked.current) {
            event.preventDefault()
            dismiss()
          }
        }}>
          <label htmlFor={fieldId}>每天新增</label>
          <input id={fieldId} ref={input} inputMode="numeric" placeholder="例如 1000" autoComplete="off"
            value={draft} disabled={busy} aria-invalid={!!validation}
            aria-describedby={fieldId + '-hint' + (validation ? ' ' + fieldId + '-invalid' : '')}
            onChange={event => {
              setDraft(event.target.value)
              setValidation('')
              if (save.isError) save.reset()
            }} />
          <span>字</span>
          <div className="daily-goal-actions">
            <button type="submit" className="primary" disabled={busy}>
              {busy ? '正在保存…' : save.isError ? '重试保存' : '保存目标'}
            </button>
            <button type="button" className="ghost" disabled={busy} onClick={dismiss}>取消</button>
          </div>
        </form>
      )}

      {validation && <p id={fieldId + '-invalid'} role="alert">{validation}</p>}
      {save.isError && <p role="alert">
        {editing ? '保存目标失败，请重试。' : '关闭目标失败，请重新点击关闭目标。'}
        {save.error.message}
      </p>}
      <p className="daily-goal-note" id={fieldId + '-hint'}>
        {target === null && !editing
          ? '只记录这本书。开启后从下一次保存开始，关闭会保留历史进度。'
          : estimate}
      </p>
      {editing && <p className="daily-goal-note">修改只影响今天和以后。关闭会暂停记录，已记进度保留。</p>}
    </section>
    <span className="daily-goal-announcer" role="status">
      {busy && (save.variables === null ? '正在关闭每日目标' : '正在保存每日目标')}
    </span>
    </>
  )
}
