// 完本/进度语义（2026-12-23 体验整改 D158）：
// 0 章绝不判完成；完本需要「目标章数（卷规划 chaptersPerVolume 之和）且已完成」或显式 status='done'。
// 没有目标章数时只报「在写 + 已完成 N 章」，不把「已有章节都写完了」误当完本。
import type { DatabaseSync } from 'node:sqlite'

export type NovelProgressState = 'planned' | 'writing' | 'done'

/** 「已写」章节状态（与书架 chapters_done / novelProgress 口径一致） */
export const WRITTEN_CHAPTER_STATUSES = ['done', 'reviewed', 'written'] as const
/** SQL 列表字面量，供各路由子查询复用同一口径 */
export const WRITTEN_CHAPTER_STATUS_SQL = "('done','reviewed','written')"

/** 单书已写章数（状态 IN done/reviewed/written） */
export function countChaptersDone(db: DatabaseSync, novelId: number): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS c FROM chapter WHERE novel_id = ? AND status IN ${WRITTEN_CHAPTER_STATUS_SQL}`)
    .get(novelId) as { c?: number } | undefined
  return Number(row?.c ?? 0)
}

export interface NovelProgress {
  chaptersTotal: number
  chaptersDone: number
  targetChapters: number | null
  isDone: boolean
  state: NovelProgressState
  /** 有目标（或显式完本）时才有的百分比；0 章恒为 null（绝不显示 100%） */
  progressPct: number | null
  /** 书架/侧栏统一展示的进度文案 */
  progressLabel: string
  /** 状态徽章：待规划 / 在写 / 已完本 */
  statusLabel: string
}

/** 从卷规划推导目标章数：所有卷 strategy_json.chaptersPerVolume 之和；无任何有效值返回 null */
export function targetChaptersForNovel(db: DatabaseSync, novelId: number): number | null {
  const rows = db
    .prepare('SELECT strategy_json FROM volume WHERE novel_id = ?')
    .all(novelId) as Array<{ strategy_json: string | null }>
  let sum = 0
  let found = false
  for (const r of rows) {
    try {
      const strategy = JSON.parse(String(r.strategy_json ?? '{}')) as { chaptersPerVolume?: unknown }
      const n = Number(strategy.chaptersPerVolume)
      if (Number.isFinite(n) && n > 0) {
        sum += Math.floor(n)
        found = true
      }
    } catch {
      /* 损坏的 strategy_json 忽略 */
    }
  }
  return found && sum > 0 ? sum : null
}

export function computeNovelProgress(input: {
  chaptersTotal: number
  chaptersDone: number
  targetChapters?: number | null
  /** novel.status：仅显式 'done' 视作作者确认完本 */
  status?: string | null
}): NovelProgress {
  const total = Math.max(0, Math.floor(Number(input.chaptersTotal) || 0))
  const done = Math.min(total, Math.max(0, Math.floor(Number(input.chaptersDone) || 0)))
  const targetRaw = Number(input.targetChapters)
  const targetChapters = Number.isFinite(targetRaw) && targetRaw > 0 ? Math.floor(targetRaw) : null
  const explicitDone = input.status === 'done'
  // 有目标：分母取 max(目标, 已规划章节总数)；完成需达分母。显式完本也必须有正文（0 章不算）。
  const denominator = targetChapters !== null ? Math.max(targetChapters, total) : null
  const isDone = total > 0 && (explicitDone || (denominator !== null && done >= denominator))
  const state: NovelProgressState = total === 0 ? 'planned' : isDone ? 'done' : 'writing'
  const progressPct = total > 0 && denominator !== null ? Math.min(100, Math.round((done / denominator) * 100)) : null
  const progressLabel =
    total === 0
      ? '还没有章节'
      : denominator !== null
        ? `${done}/${denominator} 章 · ${progressPct}%`
        : explicitDone
          ? `已完成 ${done} 章 · 已确认完本`
          : `已完成 ${done} 章`
  const statusLabel = total === 0 ? '待规划' : isDone ? '已完本' : '在写'
  return { chaptersTotal: total, chaptersDone: done, targetChapters, isDone, state, progressPct, progressLabel, statusLabel }
}
