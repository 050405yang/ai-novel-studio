/**
 * jobs/report.ts —— 任务结果报告（作者可读四态 + 可信断点续跑提示；纯函数、零模型）。
 *
 * 四态：completed 完成 / partial 部分完成 / needs_attention 需处理 / incomplete 未完成。
 * 依据：job.status（queued|running|done|failed|cancelled）+ result_json 的 total/done/failed。
 * 续跑提示只陈述现有幂等事实：重试/续跑按章节产物落库判定，已完成章节不会重复生成/重复扣费。
 */

export type JobReportState = 'completed' | 'partial' | 'needs_attention' | 'incomplete'

export interface JobReport {
  state: JobReportState
  label: string
  status: string
  resumable: boolean
  resumeHint: string
  total: number | null
  done: number | null
  failed: number | null
  progress: number
  reason: string
  report: string
}

export interface JobReportInput {
  id: number
  type: string
  status: string
  progress?: number
  payload?: unknown
  result?: unknown
  error?: string | null
}

function num(v: unknown): number | null {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
}

export function buildJobReport(job: JobReportInput): JobReport {
  const progress = Math.max(0, Math.min(100, Math.round(Number(job.progress) || 0)))
  const result = (job.result && typeof job.result === 'object' ? job.result : {}) as Record<string, unknown>
  const payload = (job.payload && typeof job.payload === 'object' ? job.payload : {}) as Record<string, unknown>
  const total = num(result.total) ?? num(payload.total) ?? null
  const done = num(result.done) ?? null
  const failed = num(result.failed) ?? null

  let state: JobReportState
  let reason = ''
  if (job.status === 'queued' || job.status === 'running') {
    state = 'incomplete'
    reason = job.status === 'queued' ? '任务排队中，尚未开始' : '任务正在运行，尚未完成'
  } else if (job.status === 'cancelled') {
    state = 'incomplete'
    reason = '任务已取消，已完成部分保留'
  } else if (job.status === 'failed') {
    state = 'needs_attention'
    reason = String(job.error ?? '').trim() || '任务失败，需要检查模型/网络/配置后重试'
  } else if (job.status === 'done') {
    if (total !== null && failed !== null && failed > 0) {
      if (done !== null && done > 0) {
        state = 'partial'
        reason = `部分完成：成功 ${done}/${total}，失败 ${failed}`
      } else {
        state = 'needs_attention'
        reason = `没有成功章节：失败 ${failed}/${total}，请检查模型与配置`
      }
    } else if (total !== null && done !== null && done < total) {
      state = 'partial'
      reason = `部分完成：成功 ${done}/${total}，尚有 ${total - done} 章未完成`
    } else {
      state = 'completed'
      reason = total !== null && done !== null ? `完成：${done}/${total}` : '任务已完成'
    }
  } else {
    state = 'incomplete'
    reason = `未知状态：${job.status}`
  }

  const labels: Record<JobReportState, string> = {
    completed: '完成', partial: '部分完成', needs_attention: '需处理', incomplete: '未完成'
  }
  const resumable = state !== 'completed'
  const resumeHint = state === 'completed'
    ? '无需续跑'
    : job.status === 'failed'
      ? '可点击重试（可指定模型）：已完成章节按产物落库判定，续跑不会重复生成已落库章节'
      : job.status === 'cancelled' || job.status === 'queued'
        ? '可重试/重新入队：从尚未落库的章节继续，已完成部分不会重复扣费'
        : '可等待当前运行结束，或中断后重试：已落库章节不会重复生成'

  const counts = total !== null || done !== null || failed !== null
    ? `（成功 ${done ?? 0} / 失败 ${failed ?? 0} / 总数 ${total ?? '?'}）`
    : ''
  const lines = [
    `任务 #${job.id}（${job.type}）：${labels[state]}${counts}，进度 ${progress}%`,
    `原因：${reason}`,
    resumable ? `续跑：${resumeHint}` : '续跑：无需续跑'
  ]
  return { state, label: labels[state], status: job.status, resumable, resumeHint, total, done, failed, progress, reason, report: lines.join('\n') }
}
