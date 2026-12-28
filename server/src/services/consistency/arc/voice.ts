/**
 * consistency/arc/voice.ts —— 人物在场与缺席（跨章的人物时间序列）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/arc/voice.mjs 的
 * analyzePresence / scanMentions / summarizePresence。
 * 缺席判定用章号差（「第 40 章出现过、现在第 90 章」= 缺席 50 章）。
 */
import { alignByChapter, round, toScore } from './series'

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let at = text.indexOf(needle)
  while (at >= 0) {
    count += 1
    at = text.indexOf(needle, at + needle.length)
  }
  return count
}

interface PresenceRowInput {
  chapter?: unknown
  text?: unknown
  characters?: unknown
}

interface PeopleAcc {
  name: string
  lines: number
  chars: number
  questions: number
  particles: number
  chapters: number[]
  mentions: number
}

function scanMentions(input: { chapters?: PresenceRowInput[]; characters?: string[] } = {}): {
  chapters: Array<{ chapter: number }>
  people: Map<string, PeopleAcc>
  declared: string[]
  dup: number
  unparsed: number
} {
  const { list, dup, unparsed } = alignByChapter(input.chapters ?? [], { pick: (row) => ({ row }) })
  const names = [...new Set((input.characters ?? []).filter((x) => typeof x === 'string' && !!x.trim()))]
  const chapters: Array<{ chapter: number }> = []
  const people = new Map<string, PeopleAcc>()
  for (const item of list) {
    const chapter = item.chapter
    const r = item.row as unknown as { text?: unknown } | undefined
    const text = typeof r?.text === 'string' ? r.text : ''
    const mentions = new Map<string, number>()
    for (const name of names) {
      const count = countOccurrences(text, name)
      if (count > 0) mentions.set(name, count)
    }
    chapters.push({ chapter })
    for (const [name, n] of mentions) {
      const acc = people.get(name) ?? { name, lines: 0, chars: 0, questions: 0, particles: 0, chapters: [], mentions: 0 }
      acc.mentions += n
      acc.chapters.push(chapter)
      people.set(name, acc)
    }
  }
  return { chapters, people, declared: names, dup, unparsed }
}

export interface PresenceRow {
  name: string
  firstAt: number
  lastAt: number
  chapters: number
  lines: number
  tailGap: number
  maxGap: number
  maxGapAt: [number, number] | null
  isLead: boolean
}

export interface PresenceProblem {
  code: string
  level: 'BLOCK' | 'WARN' | 'INFO'
  who: string
  detail: string
  value?: number
  bound?: number
}

export interface PresenceResult {
  ok: boolean
  rows: PresenceRow[]
  problems: PresenceProblem[]
  currentChapter: number
  declared: number
  limit: number
  leadLimit: number
  lead: string | null
  light: boolean
}

export function analyzePresence(input: {
  chapters?: PresenceRowInput[]
  characters?: string[]
  protagonist?: string
  absenceLimit?: number
  leadAbsenceLimit?: number
  currentChapter?: unknown
} = {}): PresenceResult {
  const declared = Array.isArray(input.characters) ? input.characters.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []
  const light = declared.length > 0
  const { chapters, people } = scanMentions({ chapters: input.chapters, characters: declared })
  const limit = Number(input.absenceLimit) || 8
  const leadLimit = Number(input.leadAbsenceLimit) || 5
  const lead = typeof input.protagonist === 'string' && input.protagonist.trim() ? input.protagonist.trim() : null
  const current = toScore(input.currentChapter) ?? (chapters.length ? chapters[chapters.length - 1].chapter : 0)

  const rows: PresenceRow[] = []
  const problems: PresenceProblem[] = []
  for (const acc of people.values()) {
    const at = acc.chapters
    if (!at.length) continue
    const first = at[0]
    const last = at[at.length - 1]
    let maxGap = 0
    let gapAt: [number, number] | null = null
    for (let i = 1; i < at.length; i++) {
      if (at[i] - at[i - 1] - 1 > maxGap) {
        maxGap = at[i] - at[i - 1] - 1
        gapAt = [at[i - 1] + 1, at[i] - 1]
      }
    }
    const tailGap = Math.max(0, current - last)
    rows.push({ name: acc.name, firstAt: first, lastAt: last, chapters: at.length, lines: acc.lines, tailGap, maxGap, maxGapAt: gapAt, isLead: lead !== null && acc.name === lead })
  }
  rows.sort((a, b) => b.tailGap - a.tailGap || b.lines - a.lines || a.name.localeCompare(b.name))

  for (const r of rows) {
    const lim = r.isLead ? leadLimit : limit
    if (r.chapters >= 2 && r.tailGap > lim) {
      problems.push({ code: 'ABSENT', level: r.isLead ? 'BLOCK' : 'WARN', who: r.name, detail: `${r.name}${r.isLead ? '（主角）' : ''}从第 ${r.lastAt} 章起 ${r.tailGap} 章没露面（限 ${lim} 章）`, value: r.tailGap, bound: lim })
    }
    if (r.maxGap > limit * 1.5 && r.chapters >= 3 && r.maxGapAt) {
      problems.push({ code: 'VANISHED_MIDDLE', level: 'WARN', who: r.name, detail: `${r.name}在第 ${r.maxGapAt[0]}–${r.maxGapAt[1]} 章整段消失（${r.maxGap} 章）`, value: r.maxGap })
    }
  }

  const span = rows.length ? Math.max(...rows.map((r) => r.chapters)) : 0
  const dominant = rows.filter((r) => span >= 8 && r.chapters / span > 0.85 && rows.length >= 4)
  for (const d of dominant) {
    problems.push({ code: 'DOMINANCE', level: 'INFO', who: d.name, detail: `${d.name}出现在 ${d.chapters}/${span} 章的出场里——群像偏薄，配角容易记不住`, value: round(d.chapters / span, 3) })
  }

  if (lead && !rows.some((r) => r.name === lead)) {
    problems.push({ code: 'LEAD_MISSING', level: 'WARN', who: lead, detail: `指定主角「${lead}」在正文里一次都没被认出来（名字写法是否一致？）` })
  }

  return { ok: rows.length > 0, rows, problems, currentChapter: current, declared: declared.length, limit, leadLimit, lead, light }
}

export function summarizePresence(p: PresenceResult): string {
  if (!p.ok) return '人物在场：正文里没有任何可识别的人名'
  const lines = [`人物在场（${p.rows.length} 人，当前第 ${p.currentChapter} 章）`]
  for (const r of p.rows.slice(0, 10)) {
    lines.push(`  ${r.name.padEnd(4, '\u3000')} 出场 ${r.chapters} 章｜末次第 ${r.lastAt} 章｜缺席 ${r.tailGap} 章`)
  }
  lines.push(...p.problems.map((x) => `  [${x.level}] ${x.detail}`))
  return lines.join('\n')
}
