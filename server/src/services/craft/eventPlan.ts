/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * craft/eventPlan.ts —— 事件规划（P6，按 02 迁移计划「事件库 / 事件规划」补上）。
 *
 * 确定性、只读、零模型：
 *  - 把 Studio 已有 `timeline_event` 表 + 时间线审计的「承诺期限（deadline）」汇成事件链；
 *  - 诊断：事件缺时间/缺章/章节事件空窗（有章无事件）；
 *  - 建议：下章可处理的未兑现承诺 / 期限。
 * 可作为导演「节拍板」的输入（下一章要处理什么事件）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { analyzeNovelTimeline } from '../consistency/novelTimeline'
import { loadOrderedNovelChapters } from '../consistency/novelChapters'

export interface PlanEvent {
  id: string
  kind: 'timeline' | 'pledge'
  chapter: number | null
  text: string
  timeRef: string | null
  status: string
}

export interface EventPlanProblem {
  code: string
  level: 'warn' | 'info'
  chapter: number | null
  detail: string
}

export interface EventPlanResult {
  ok: true
  novelId: number
  events: PlanEvent[]
  problems: EventPlanProblem[]
  suggestions: string[]
  report: string
}

interface TimelineEventRow {
  id: number
  chapter_id: number | null
  title: string
  content: string
  time_ref: string
}

export function planEvents(db: DatabaseSync, novelId: number): EventPlanResult {
  const chapters = loadOrderedNovelChapters(db, novelId)
  const idToChapter = new Map<number, number>()
  chapters.forEach((c, i) => idToChapter.set(Number(c.id), i + 1))

  const events: PlanEvent[] = []
  const problems: EventPlanProblem[] = []

  let rows: TimelineEventRow[] = []
  try {
    rows = db
      .prepare('SELECT id, chapter_id, title, content, time_ref FROM timeline_event WHERE novel_id = ? ORDER BY COALESCE(chapter_id, 0), id')
      .all(novelId) as unknown as TimelineEventRow[]
  } catch {
    rows = []
  }
  for (const r of rows) {
    const chapter = r.chapter_id != null ? idToChapter.get(Number(r.chapter_id)) ?? null : null
    const text = String(r.content || r.title || '').trim()
    const timeRef = String(r.time_ref ?? '').trim()
    events.push({
      id: `te:${r.id}`,
      kind: 'timeline',
      chapter,
      text,
      timeRef: timeRef || null,
      status: timeRef ? '有时间' : '缺时间',
    })
    if (!timeRef) problems.push({ code: 'EVENT_MISSING_TIME', level: 'info', chapter, detail: `「${text.slice(0, 30)}」没写时间（time_ref 为空）——补时间是时间线一致性的前提` })
    if (chapter === null) problems.push({ code: 'EVENT_MISSING_CHAPTER', level: 'info', chapter: null, detail: `「${text.slice(0, 30)}」没关联章节（chapter_id 为空）` })
  }

  // 承诺期限（时间线审计的 deadlines）作为「待办事件」
  let deadlines: Array<{ chapter?: number; verb?: string; sentence?: string; dueAfter?: number; status?: string }> = []
  try {
    const tl = analyzeNovelTimeline(db, novelId) as unknown as { deadlines?: typeof deadlines }
    deadlines = tl.deadlines ?? []
  } catch {
    deadlines = []
  }
  for (let i = 0; i < deadlines.length; i++) {
    const d = deadlines[i]
    const text = String(d.sentence ?? '').trim()
    if (!text) continue
    const chapter = typeof d.chapter === 'number' ? d.chapter : null
    const status = String(d.status ?? '')
    const dueAfter = typeof d.dueAfter === 'number' ? `${Math.round(d.dueAfter / 1440 * 100) / 100}天` : null
    events.push({
      id: `pl:${i + 1}`,
      kind: 'pledge',
      chapter,
      text,
      timeRef: dueAfter,
      status,
    })
    if (status === 'missed' || status.includes('超') || status === 'overdue') {
      problems.push({ code: 'PLEDGE_OVERDUE', level: 'warn', chapter, detail: `期限已过：${text.slice(0, 80)}` })
    }
  }

  // 空窗：某章完全没有事件（仅当全书有事件时才有意义）
  const byCh = new Map<number, number>()
  for (const e of events) if (e.chapter !== null) byCh.set(e.chapter, (byCh.get(e.chapter) ?? 0) + 1)
  if (events.length > 0 && chapters.length > 1) {
    for (let n = 1; n <= chapters.length; n++) {
      if (!byCh.get(n)) problems.push({ code: 'EVENT_GAP', level: 'info', chapter: n, detail: `第${n}章没有登记事件（timeline_event 空窗）` })
    }
  }

  // 建议：待兑现的承诺（pledge）、期限类事件；给出「下章可处理」提示
  const suggestions: string[] = []
  for (const e of events) {
    if (e.kind === 'pledge') suggestions.push(`可处理承诺：${e.text.slice(0, 60)}（第${e.chapter ?? '?'}章）`)
  }
  const missingTime = events.filter((e) => e.kind === 'timeline' && !e.timeRef)
  if (missingTime.length) suggestions.push(`补齐 ${missingTime.length} 条事件的 time_ref（第 ${missingTime.slice(0, 3).map((e) => e.chapter ?? '?').join('/')} 章）`)

  const lines = [
    `事件规划：${events.length} 条事件（timeline ${events.filter((e) => e.kind === 'timeline').length} / pledge ${events.filter((e) => e.kind === 'pledge').length}）`,
    ...suggestions.slice(0, 12).map((s) => `  建议：${s}`),
    ...problems.slice(0, 20).map((p) => `  [${p.level}] ${p.detail}`),
  ]
  return { ok: true, novelId, events, problems, suggestions, report: lines.join('\n') }
}
