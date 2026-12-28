/**
 * consistency/timeline.ts —— 把一本书的正文压成一条时间线，再判它自相矛盾。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT，© DSH novel suite 作者）
 *   modules/chronicle/timeline.mjs（buildTimeline / summarizeTimeline）。
 * 只搬零依赖业务算法；宿主适配层（ctx.*、插件协议、侧栏槽位）未搬。
 *
 * 纪律：只读不写、零模型调用、同输入同输出。所有阈值入参可覆盖。
 * 判定口径见原文件头注释：360 日/年虚拟历法；倒退 = 净推进为负；期限 = 承诺登记；
 * 年龄 = 基准 + 时钟流逝推算（偏差 > 1.5 岁报警）。
 */

import {
  extractTimeMarks, formatSpan, dateAt, dateToDays, monthGap, MIN_DAY, MIN_YEAR,
  type CalendarDate,
} from './parse'

export interface TimelineChapterInput {
  number?: number
  no?: number
  index?: number
  title?: string
  text?: string
  body?: string
  content?: string
}

export interface TimelineCharacterInput {
  name: string
  age?: number
  chapter?: number
}

export interface BuildTimelineInput {
  chapters?: TimelineChapterInput[]
  toleranceDays?: number
  era?: { year?: number; month?: number; day?: number }
  characters?: Array<TimelineCharacterInput | string>
  gapDays?: number
  maxConflicts?: number
  mode?: 'check' | 'scan'
}

export type ConflictLevel = 'block' | 'warn' | 'info'

export interface TimelineConflict {
  code: string
  level: ConflictLevel
  chapter: number
  detail: string
  sentence?: string
}

export interface TimelineRow {
  chapter: number
  title: string
  startMin: number
  endMin: number
  from: CalendarDate
  to: CalendarDate
  label: string
  marks: number
  flashback: boolean
}

export interface TimelineDeadline {
  chapter: number
  verb: string | null
  sentence: string
  dueCursor: number
  dueAfter: number
  status: 'open' | 'resolved' | 'missed' | 'pending'
  resolvedChapter: number | null
}

export interface TimelineAgeRow {
  chapter: number
  age: number
  expected: number
  off: number
}

export interface TimelineAge {
  name: string
  anchor: { cursor: number; age: number; source: string }
  observations: TimelineAgeRow[]
}

export interface TimelineResult {
  ok: boolean
  mode: 'check' | 'scan'
  chapters: number
  marks: number
  span: { minutes: number; text: string }
  coverage: { marked: number; total: number; ratio: number }
  timeline: TimelineRow[]
  conflicts: TimelineConflict[]
  deadlines: TimelineDeadline[]
  ages: TimelineAge[]
  flashbacks: number
  calendar: CalendarDate | null
  report: string
}

const chapterText = (c: TimelineChapterInput): string => String(c?.text ?? c?.body ?? c?.content ?? '')
const chapterNo = (c: TimelineChapterInput, i: number): number =>
  Number(c?.number ?? c?.no ?? c?.index ?? i + 1) || i + 1

/** 日期差（天）。actual.year 缺失时按月日环差算，避免「十二月 → 一月」被当成 11 个月。 */
function anchorGap(expected: CalendarDate, actual: { year?: number | null; month: number; day?: number | null }): number {
  if (actual.year != null) return dateToDays(actual) - dateToDays(expected)
  const md = (d: { month: number; day?: number | null }): number => (d.month - 1) * 30 + ((d.day ?? 15) - 1)
  let diff = md(actual) - md(expected)
  if (diff > 180) diff -= 360
  if (diff < -180) diff += 360
  return diff
}

/** 建时间线。契约与 DSH buildTimeline 输出字段一致（供黄金样例对照）。 */
export function buildTimeline(input: BuildTimelineInput = {}): TimelineResult {
  const chapters = Array.isArray(input.chapters) ? input.chapters : []
  const tolerance = Number.isFinite(input.toleranceDays) ? Math.max(0, input.toleranceDays as number) : 35
  const gapDays = Number.isFinite(input.gapDays) ? Math.max(1, input.gapDays as number) : 120
  const maxConflicts = Number.isFinite(input.maxConflicts) ? Math.max(1, input.maxConflicts as number) : 40
  const mode: 'check' | 'scan' = input.mode === 'scan' ? 'scan' : 'check'
  const check = mode === 'check'

  const conflicts: TimelineConflict[] = []
  const add = (code: string, level: ConflictLevel, chapter: number, detail: string, sentence?: string): void => {
    if (!check) return
    if (conflicts.length >= maxConflicts) return
    conflicts.push({ code, level, chapter, detail, ...(sentence ? { sentence } : {}) })
  }

  let base: CalendarDate = input.era && Number(input.era.month)
    ? { year: Number(input.era.year) || 1, month: Number(input.era.month) || 1, day: Number(input.era.day) || 1 }
    : { year: 1, month: 1, day: 1 }
  base = { year: base.year, month: Math.min(12, Math.max(1, base.month)), day: Math.min(30, Math.max(1, base.day)) }
  let calibrated = !!input.era

  let cursor = 0
  let drift = 0 // 累计校准差额（分钟）

  const timeline: TimelineRow[] = []
  const deadlines: TimelineDeadline[] = []
  const ageObs: Array<{ name: string | null; chapter: number; cursor: number; age: number; sentence: string }> = []
  const names: TimelineCharacterInput[] = (Array.isArray(input.characters) ? input.characters : [])
    .map((c) => (typeof c === 'string' ? { name: c } : c))
    .filter((c): c is TimelineCharacterInput => !!c && !!c.name)
  const nameList = names.map((c) => c.name)

  let totalMarks = 0
  let markedChapters = 0
  let recalls = 0
  let maxCursor = 0

  for (let i = 0; i < chapters.length; i++) {
    const ch = chapters[i]
    const no = chapterNo(ch, i)
    const text = chapterText(ch)
    const startCursor = cursor
    const marksAll = text ? extractTimeMarks(text) : []
    let markCount = 0
    let chapterFlashback = false
    const firstSentences: string[] = []

    for (const item of marksAll) {
      chapterFlashback = chapterFlashback || item.flashback
      for (const mk of item.marks) {
        markCount++
        if (mk.kind === 'advance') {
          cursor += mk.deltaMin
        } else if (mk.kind === 'back') {
          // 「三年前」是叙述回溯，不是故事时间倒退：故事时钟不动。
          recalls++
        } else if (mk.kind === 'due') {
          const verb = item.verbs[0] ?? null
          deadlines.push({
            chapter: no, verb, sentence: item.sentence,
            dueCursor: cursor + mk.deltaMin, dueAfter: mk.deltaMin,
            status: 'open', resolvedChapter: null,
          })
        } else if (mk.kind === 'anchor') {
          if (!calibrated) {
            const absDate: CalendarDate = { year: mk.date.year ?? 1, month: mk.date.month, day: mk.date.day ?? 15 }
            const dayOffset = dateToDays(absDate) - Math.floor((cursor + drift) / MIN_DAY)
            const year = Math.floor(dayOffset / 360) + 1
            const rest = ((dayOffset % 360) + 360) % 360
            base = { year, month: Math.floor(rest / 30) + 1, day: (rest % 30) + 1 }
            calibrated = true
            drift = 0
          } else {
            const expected = dateAt(cursor + drift, base)
            const days = anchorGap(expected, mk.date)
            const absDays = Math.abs(days)
            if (absDays > tolerance) {
              const code = days < 0 ? 'REWIND' : 'CONTRADICT'
              const level: ConflictLevel = days < 0 && item.flashback ? 'info' : 'block'
              add(code, level, no,
                `正文写「${mk.text}」，但按前文推算此时是 ${expected.year} 年 ${expected.month} 月 ${expected.day} 日，`
                + `${days < 0 ? '早了' : '差了'} ${formatSpan(absDays * MIN_DAY)}（容差 ${tolerance} 天）`,
                item.sentence)
            } else if (days !== 0) {
              drift += days * MIN_DAY
            }
          }
        } else if (mk.kind === 'season') {
          const expected = dateAt(cursor + drift, base)
          const gapMonth = monthGap(expected.month, mk.month)
          if (gapMonth > 1) {
            const level: ConflictLevel = item.flashback ? 'info' : 'warn'
            add('SEASON', level, no,
              `正文写「${mk.text}」（约 ${mk.month} 月），推算此时是 ${expected.month} 月，差 ${gapMonth} 个月`,
              item.sentence)
          }
        } else if (mk.kind === 'age') {
          const named = nameList.find((n) => item.sentence.includes(n))
          const decl = names.filter((c) => Number.isFinite(c.age))
          const who = named ?? (decl.length === 1 ? decl[0].name : null)
          ageObs.push({ name: who, chapter: no, cursor, age: mk.age, sentence: item.sentence })
        }
      }
      if (item.marks.length && firstSentences.length < 3) firstSentences.push(item.sentence)
    }

    totalMarks += markCount
    if (markCount > 0) markedChapters++
    maxCursor = Math.max(maxCursor, cursor)

    const net = cursor - startCursor
    if (check && net > gapDays * MIN_DAY) {
      add('GAP', 'info', no, `本章一次跳过 ${formatSpan(net)}，确认中间没有该交代的事`, firstSentences[0])
    }

    for (const d of deadlines) {
      if (d.status !== 'open' || !d.verb) continue
      if (d.chapter === no) continue
      if (text && text.includes(d.verb)) {
        d.status = 'resolved'
        d.resolvedChapter = no
      }
    }

    const from = dateAt(startCursor + drift, base)
    const to = dateAt(cursor + drift, base)
    timeline.push({
      chapter: no,
      title: String(ch?.title ?? ''),
      startMin: Math.round(startCursor),
      endMin: Math.round(cursor),
      from, to,
      label: `${from.month} 月 ${from.day} 日 → ${to.month} 月 ${to.day} 日`,
      marks: markCount,
      flashback: chapterFlashback,
    })
  }

  if (check) {
    for (const d of deadlines) {
      if (d.status !== 'open') continue
      if (maxCursor + drift >= d.dueCursor) {
        d.status = 'missed'
        add('DEADLINE', 'info', d.chapter,
          `承诺「${d.verb ? d.verb : '这件事'}」在 ${formatSpan(d.dueAfter)} 内完成，全书时钟已走到期限之后仍未兑现`
          + `（${d.sentence.slice(0, 40)}）`)
      } else {
        d.status = 'pending'
      }
    }
  }

  const ages: TimelineAge[] = []
  if (check) {
    const byName = new Map<string, Array<{ name: string | null; chapter: number; cursor: number; age: number; sentence: string }>>()
    for (const o of ageObs) {
      if (!o.name) continue
      const list = byName.get(o.name) ?? []
      list.push(o)
      byName.set(o.name, list)
    }
    for (const [name, obs] of byName) {
      const decl = names.find((c) => c.name === name && Number.isFinite(c.age))
      let anchor: { cursor: number; age: number; source: string }
      if (decl) {
        const target = timeline.find((t) => t.chapter === Number(decl.chapter))
        anchor = { cursor: target ? target.startMin : 0, age: Number(decl.age), source: '声明' }
      } else {
        anchor = { cursor: obs[0].cursor, age: obs[0].age, source: '首见' }
      }
      const rows = obs.map((o) => {
        const expected = anchor.age + (o.cursor - anchor.cursor) / MIN_YEAR
        const off = Math.abs(o.age - expected)
        if (off > 1.5) {
          add('AGE', 'warn', o.chapter,
            `${name} 第 ${o.chapter} 章写 ${o.age} 岁，按时钟推算应为 ${expected.toFixed(1)} 岁（${anchor.source}基准 ${anchor.age} 岁）`,
            o.sentence)
        }
        return { chapter: o.chapter, age: o.age, expected: Number(expected.toFixed(2)), off: Number(off.toFixed(2)) }
      })
      ages.push({ name, anchor, observations: rows })
    }
  }

  if (check && totalMarks === 0) {
    add('NO_MARK', 'warn', timeline[0]?.chapter ?? 0,
      '全书没有识别到任何时间标记——要么这本是纯对话流，要么时间都用「过了些日子」这类模糊写法，跨章核对无从下手')
  } else if (check && markedChapters / Math.max(1, chapters.length) < 0.3) {
    add('COVERAGE', 'info', 0,
      `只有 ${markedChapters}/${chapters.length} 章写了明确时间（${Math.round(markedChapters / chapters.length * 100)}%），`
      + '其余章的先后关系只能靠默认顺叙推断')
  }

  const order: Record<ConflictLevel, number> = { block: 0, warn: 1, info: 2 }
  conflicts.sort((a, b) => (a.chapter - b.chapter) || (order[a.level] - order[b.level]))

  const out: TimelineResult = {
    ok: conflicts.filter((c) => c.level === 'block').length === 0,
    mode,
    chapters: chapters.length,
    marks: totalMarks,
    span: { minutes: Math.round(cursor), text: formatSpan(cursor) },
    coverage: {
      marked: markedChapters,
      total: chapters.length,
      ratio: Number((markedChapters / Math.max(1, chapters.length)).toFixed(3)),
    },
    timeline,
    conflicts,
    deadlines,
    ages,
    flashbacks: recalls,
    calendar: base ? { year: base.year, month: base.month, day: base.day } : null,
    report: '',
  }
  out.report = summarizeTimeline(out)
  return out
}

/** 报告：先说结论，再说每条硬伤指回哪一句。 */
function summarizeTimeline(r: TimelineResult): string {
  const lines: string[] = []
  const b = r.conflicts.filter((c) => c.level === 'block').length
  const w = r.conflicts.filter((c) => c.level === 'warn').length
  const i = r.conflicts.filter((c) => c.level === 'info').length
  lines.push(`时间线${r.mode === 'scan' ? '抽取' : '一致性'}（${r.chapters} 章 / ${r.marks} 个时间标记，跨度 ${r.span.text}）`)
  lines.push(`时间标记覆盖：${r.coverage.marked}/${r.coverage.total} 章（${Math.round(r.coverage.ratio * 100)}%）`)
  if (r.mode === 'scan') {
    lines.push('模式：只抽取不判定（要判冲突请把 mode 改成 check）')
  } else {
    lines.push(`判定：${b ? `${b} 处硬伤` : '无硬伤'} / ${w} 条告警 / ${i} 条提示`)
  }
  if (r.calendar) lines.push(`历法基准：第 1 章 ≈ ${r.calendar.year} 年 ${r.calendar.month} 月 ${r.calendar.day} 日（360 日/年；未给 era 时为虚拟纪年，只看相对先后）`)

  const show = r.conflicts.slice(0, 12)
  for (const c of show) {
    lines.push(`  ${c.level === 'block' ? '✗' : c.level === 'warn' ? '!' : '·'} 第 ${c.chapter} 章 ${c.code}：${c.detail}`)
    if (c.sentence) lines.push(`      出处：${c.sentence}`)
  }
  if (r.conflicts.length > show.length) lines.push(`  …另有 ${r.conflicts.length - show.length} 条（调大 maxConflicts 看全）`)

  const missed = r.deadlines.filter((d) => d.status === 'missed')
  const pending = r.deadlines.filter((d) => d.status === 'pending')
  if (r.deadlines.length) {
    lines.push(`期限账：登记 ${r.deadlines.length} 条，已兑现 ${r.deadlines.filter((d) => d.status === 'resolved').length}、超期未兑现 ${missed.length}、尚未到期 ${pending.length}`)
  }
  if (r.ages.length) {
    const bad = r.ages.flatMap((a) => a.observations.filter((o) => o.off > 1.5)).length
    lines.push(`年龄核对：${r.ages.length} 人${bad ? `，${bad} 处与时钟不符` : '，全部自洽'}`)
  }

  if (b > 0) {
    lines.push('处方：')
    if (r.conflicts.some((c) => c.code === 'REWIND')) lines.push(' 1. 时间倒退的章，要么补一句过渡把时间推回去，要么在章首加分隔/「三日前」标记明确这是倒叙。')
    if (r.conflicts.some((c) => c.code === 'CONTRADICT')) lines.push(' 2. 锚点对不上的，优先改「三月初七」这类硬日期——相对推进（三天后）读者记不住，硬日期才会被记。')
    if (r.conflicts.some((c) => c.code === 'SEASON')) lines.push(' 3. 季节穿帮多发生在「跳时间」章节，建议在跳跃处补一句季节过渡（叶落/化雪），既填坑又给读者时间感。')
    if (r.conflicts.some((c) => c.code === 'AGE')) lines.push(' 4. 年龄对不上，检查是不是把「十六岁」当口头禅重复用了；年龄只在关键节点重提，别每卷都写一遍。')
  }
  return lines.join('\n')
}
