/**
 * consistency/lore/brief.ts —— 设定交代与「设定倾泻」检测。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/lore/brief.mjs。
 * 口径保守：只对「首现后隔了 ≥ N 章才解释」「从未解释」报，默认 warn 级。
 */
import { compareChinese } from '../../../utils/compareChinese'
import { splitSentences } from '../parse'
import { buildTermMatcher, type LoreChapter } from './term'

const PRE_MARK = ['所谓', '名为', '叫做', '叫作', '称为', '唤作', '称作', '这就是', '这便是']
const POST_MARK = ['是一种', '是一种', '指的是', '就是指', '意思是', '也就是', '乃是', '即是', '者，', '者,', '，即', ',即']
const POST_TIGHT = ['是', '指', '即', '乃', '，是', ',是']

/** 判断某术语的这一处出现是否带了说明。 */
export function isExplained(para: string, term: string): boolean {
  const text = String(para ?? '')
  let at = text.indexOf(term)
  while (at !== -1) {
    const before = text.slice(Math.max(0, at - 8), at)
    const after = text.slice(at + term.length, at + term.length + 10)
    for (const m of PRE_MARK) if (before.endsWith(m)) return true
    for (const m of POST_MARK) if (after.startsWith(m)) return true
    for (const m of POST_TIGHT) if (after.startsWith(m)) return true
    at = text.indexOf(term, at + 1)
  }
  return false
}

export interface BriefRow {
  term: string
  count: number
  declared: boolean
  firstChapter: number
  firstSentence: string
  explainChapter: number | null
  explainSentence: string | null
  lag: number | null
  status: 'ok' | 'late' | 'never'
}

export interface BriefList {
  chapter: number
  count: number
  items: string[]
  sentence: string
}

export interface BriefFlood {
  chapter: number
  terms: string[]
  count: number
}

export interface BriefStats {
  terms: number
  documented: number
  late: number
  never: number
}

export interface BriefResult {
  rows: BriefRow[]
  floods: BriefFlood[]
  lists: BriefList[]
  firstSeen: Map<string, { chapter: number; sentence: string }>
  stats: BriefStats
}

/** 计算每个术语的「首现章 — 交代章」。 */
export function analyzeBrief(
  chapters: LoreChapter[],
  terms: string[],
  opts: { tolerance?: number; flood?: number; weight?: Map<string, { count?: number; declared?: boolean }>; reportMin?: number } = {}
): BriefResult {
  const tolerance = Math.max(0, Number(opts.tolerance) || 3)
  const floodAt = Math.max(2, Number(opts.flood) || 8)
  const wanted = [...new Set((Array.isArray(terms) ? terms : []).filter((t) => typeof t === 'string' && t))]
  if (!wanted.length) return { rows: [], floods: [], lists: [], firstSeen: new Map(), stats: { terms: 0, documented: 0, late: 0, never: 0 } }

  const chs = (Array.isArray(chapters) ? chapters : [])
    .map((c, i) => ({
      no: Number(c?.number) || i + 1,
      paras: String(c?.text ?? c?.body ?? c?.content ?? '').split(/\n+/).map((p) => p.trim()).filter(Boolean),
    }))
    .filter((c) => c.paras.length)
    .sort((a, b) => a.no - b.no)

  const findIn = buildTermMatcher(wanted)
  const firstSeen = new Map<string, { chapter: number; sentence: string }>()
  const explained = new Map<string, { chapter: number; sentence: string }>()
  const perChapterNew = new Map<number, string[]>()

  for (const ch of chs) {
    for (const para of ch.paras) {
      const hits = findIn(para)
      if (!hits.length) continue
      const inPara = new Set(hits.map((h) => h.term))
      for (const term of inPara) {
        if (!firstSeen.has(term)) {
          let s = ''
          for (const raw of splitSentences(para)) {
            const t = raw.text
            if (t && t.includes(term)) { s = t.trim().slice(0, 90); break }
          }
          firstSeen.set(term, { chapter: ch.no, sentence: s || para.slice(0, 90) })
          if (!perChapterNew.has(ch.no)) perChapterNew.set(ch.no, [])
          perChapterNew.get(ch.no)!.push(term)
        }
        if (!explained.has(term) && isExplained(para, term)) {
          const sent = firstSeen.get(term)?.sentence ?? para.slice(0, 90)
          explained.set(term, { chapter: ch.no, sentence: sent })
        }
      }
    }
  }

  const weight = opts.weight instanceof Map ? opts.weight : new Map<string, { count?: number; declared?: boolean }>()
  const reportMin = Math.max(1, Number(opts.reportMin) || 1)
  const rows: BriefRow[] = []
  for (const [term, first] of firstSeen) {
    const w0 = weight.get(term) ?? {}
    if (w0.count != null && !w0.declared && w0.count < reportMin) continue
    const ex = explained.get(term) ?? null
    const lag = ex ? ex.chapter - first.chapter : null
    const status: BriefRow['status'] = !ex ? 'never' : lag! <= tolerance ? 'ok' : 'late'
    const w = weight.get(term) ?? {}
    rows.push({
      term,
      count: w.count ?? 0,
      declared: !!w.declared,
      firstChapter: first.chapter,
      firstSentence: first.sentence,
      explainChapter: ex?.chapter ?? null,
      explainSentence: ex?.sentence ?? null,
      lag,
      status,
    })
  }
  const rankStatus: Record<BriefRow['status'], number> = { never: 0, late: 1, ok: 2 }
  rows.sort((a, b) => {
    if (a.declared !== b.declared) return a.declared ? -1 : 1
    if (rankStatus[a.status] !== rankStatus[b.status]) return rankStatus[a.status] - rankStatus[b.status]
    if (b.count !== a.count) return b.count - a.count
    return (a.lag ?? 999) - (b.lag ?? 999) || compareChinese(a.term, b.term)
  })

  const badSet = new Set(rows.filter((r) => r.status !== 'ok').map((r) => r.term))
  const floods: BriefFlood[] = []
  for (const [no, list] of [...perChapterNew.entries()].sort((a, b) => a[0] - b[0])) {
    const bad = list.filter((t) => badSet.has(t))
    if (bad.length >= floodAt) floods.push({ chapter: no, terms: bad, count: bad.length })
  }

  const lists: BriefList[] = []
  for (const ch of chs) {
    for (const para of ch.paras) {
      for (const raw of splitSentences(para)) {
        const s0 = raw.text
        if (!s0 || s0.length < 16) continue
        const m = /([^\s、，。！？；："'（）]{2,10})(?:、[^\s、，。！？；："'（）]{2,10}){4,}/.exec(s0)
        if (!m) continue
        const items = m[0].split('、')
        lists.push({ chapter: ch.no, count: items.length, items: items.slice(0, 20), sentence: s0.trim().slice(0, 100) })
      }
    }
  }

  const stats: BriefStats = {
    terms: rows.length,
    documented: rows.filter((r) => r.status === 'ok').length,
    late: rows.filter((r) => r.status === 'late').length,
    never: rows.filter((r) => r.status === 'never').length,
  }
  return { rows, floods, lists, firstSeen, stats }
}
