/**
 * consistency/relation/cooccur.ts —— 谁跟谁在一起：共现、配对、关系热度随章变化。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/relation/cooccur.mjs。
 */
import { splitSentences } from '../parse'
import { buildMatcher } from './alias'

export type NameIndex = Map<string, string>

export interface RelationChapter {
  number?: number
  no?: number
  text?: string
  body?: string
  content?: string
}

const isQuoteOnly = (s: string): boolean => {
  const t = s.trim()
  if (t.length < 3) return false
  const open = t[0]
  const close = t[t.length - 1]
  return (open === '“' && close === '”') || (open === '「' && close === '」') || (open === '"' && close === '"')
}
const isSpeechTag = (s: string): boolean => s.length <= 16 && /(说|道|问|答|喊|叫|笑|叹|吼|骂|开口|接话)[。！？…，,]?$/.test(s.trim())

/** 切句，但把「引语」和紧跟的「说话人标签」合成一个单位。 */
export function sentenceUnits(text: string): string[] {
  const raw = splitSentences(String(text ?? '')).map((s) => s.text)
  const out: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const cur = raw[i]
    const next = raw[i + 1]
    if (next && isQuoteOnly(cur) && isSpeechTag(next)) {
      out.push(cur + next)
      i++
      continue
    }
    out.push(cur)
  }
  return out
}

export interface CastRow {
  name: string
  mentions: number
  windows: number
  chapters: number
  firstChapter: number
  lastChapter: number
  span: number
  density: number
  partners?: number
  pairWeight?: number
  topPartner?: string | null
}

export interface PairRow {
  a: string
  b: string
  windows: number
  chapters: number
  firstChapter: number
  lastChapter: number
  trend: number[]
  heat: number
  evidence: string | null
}

export interface CooccurResult {
  firstChapter: number
  lastChapter: number
  cast: CastRow[]
  pairs: PairRow[]
  windows: number
  segments: number
  topPairs: PairRow[]
  report: string
}

export function analyzeCooccurrence(input: { chapters?: RelationChapter[]; index?: NameIndex; window?: number; trendSegments?: number } = {}): CooccurResult {
  const chapters = Array.isArray(input.chapters) ? input.chapters : []
  const index = input.index instanceof Map ? input.index : new Map<string, string>()
  if (!index.size) {
    return { firstChapter: 0, lastChapter: 0, cast: [], pairs: [], windows: 0, segments: 0, topPairs: [], report: '（没有人名索引，无法统计共现）' }
  }

  const win = Math.max(1, Math.min(8, Number(input.window) || 2))
  // 和路由的 2–12 段约束一致。直接调用时也只分配固定上限的趋势表。
  const maxSegments = 12
  const trendSegments = Math.trunc(Math.max(2, Math.min(maxSegments, Number(input.trendSegments) || 5)))
  const matcher = buildMatcher(index)

  const cast = new Map<string, { name: string; mentions: number; chapters: Set<number>; windows: number }>()
  const pairs = new Map<string, {
    a: string; b: string; windows: number; chapters: Set<number>
    perChapter: Map<number, number>; evidence: string | null
  }>()
  let totalWindows = 0

  for (let ci = 0; ci < chapters.length; ci++) {
    const ch = chapters[ci]
    const no = Number(ch?.number ?? ch?.no ?? ci + 1) || ci + 1
    const text = String(ch?.text ?? ch?.body ?? ch?.content ?? '')
    if (!text) continue

    const sents = sentenceUnits(text)
    const perSentence: Array<Set<string>> = sents.map((s) => {
      const set = new Set<string>()
      for (const m of matcher.find(s)) set.add(m.canonical)
      return set
    })

    for (let i = 0; i < sents.length; i++) {
      for (const name of perSentence[i]) {
        if (!cast.has(name)) cast.set(name, { name, mentions: 0, chapters: new Set(), windows: 0 })
        const c = cast.get(name)!
        c.mentions++
        c.chapters.add(no)
      }
    }

    for (let i = 0; i < sents.length; i++) {
      const union = new Set<string>()
      for (let k = i; k < Math.min(sents.length, i + win); k++) {
        for (const n of perSentence[k]) union.add(n)
      }
      if (union.size < 2) continue
      totalWindows++
      const names = [...union].sort()
      for (const n of names) {
        const c = cast.get(n)
        if (c) c.windows++
      }
      const snippet = sents.slice(i, Math.min(sents.length, i + win)).join('').slice(0, 60)
      for (let x = 0; x < names.length; x++) {
        for (let y = x + 1; y < names.length; y++) {
          const key = `${names[x]}|${names[y]}`
          if (!pairs.has(key)) {
            pairs.set(key, { a: names[x], b: names[y], windows: 0, chapters: new Set(), perChapter: new Map(), evidence: null })
          }
          const p = pairs.get(key)!
          p.windows++
          p.chapters.add(no)
          p.perChapter.set(no, (p.perChapter.get(no) ?? 0) + 1)
          if (chapters.length <= 400 && (!p.evidence || snippet.length < p.evidence.length)) p.evidence = snippet
        }
      }
    }
  }

  const lastChapter = chapters.length
    ? (Number(chapters[chapters.length - 1]?.number ?? chapters[chapters.length - 1]?.no ?? chapters.length) || chapters.length)
    : 0
  const firstChapter = chapters.length
    ? (Number(chapters[0]?.number ?? chapters[0]?.no ?? 1) || 1)
    : 0

  const castRows: CastRow[] = [...cast.values()].map((c) => {
    const chs = [...c.chapters].sort((a, b) => a - b)
    return {
      name: c.name,
      mentions: c.mentions,
      windows: c.windows,
      chapters: chs.length,
      firstChapter: chs[0] ?? 0,
      lastChapter: chs[chs.length - 1] ?? 0,
      span: chs.length ? chs[chs.length - 1] - chs[0] + 1 : 0,
      density: chs.length && chs[chs.length - 1] > chs[0]
        ? Number((chs.length / (chs[chs.length - 1] - chs[0] + 1)).toFixed(2))
        : 1,
    }
  }).sort((a, b) => b.chapters - a.chapters || b.mentions - a.mentions)

  const span = Math.max(1, lastChapter - firstChapter + 1)
  const pairRows: PairRow[] = [...pairs.values()].map((p) => {
    const chs = [...p.chapters].sort((a, b) => a - b)
    const trend = new Array<number>(maxSegments).fill(0).slice(0, trendSegments)
    for (const [no, n] of p.perChapter) {
      const seg = Math.min(trendSegments - 1, Math.floor(((no - firstChapter) / span) * trendSegments))
      trend[Math.max(0, seg)] += n
    }
    const firstHalf = trend.slice(0, Math.floor(trendSegments / 2)).reduce((a, b) => a + b, 0)
    const secondHalf = trend.slice(Math.ceil(trendSegments / 2)).reduce((a, b) => a + b, 0)
    return {
      a: p.a, b: p.b,
      windows: p.windows,
      chapters: chs.length,
      firstChapter: chs[0] ?? 0,
      lastChapter: chs[chs.length - 1] ?? 0,
      trend,
      heat: firstHalf === 0 ? (secondHalf > 0 ? 9.99 : 1) : Number((secondHalf / firstHalf).toFixed(2)),
      evidence: p.evidence,
    }
  }).sort((a, b) => b.chapters - a.chapters || b.windows - a.windows)

  for (const c of castRows) {
    const mine = pairRows.filter((p) => p.a === c.name || p.b === c.name)
    c.partners = mine.length
    c.pairWeight = mine.reduce((a, p) => a + p.chapters, 0)
    c.topPartner = mine[0] ? (mine[0].a === c.name ? mine[0].b : mine[0].a) : null
  }

  const out: CooccurResult = {
    firstChapter, lastChapter,
    cast: castRows,
    pairs: pairRows,
    windows: totalWindows,
    segments: trendSegments,
    topPairs: pairRows.slice(0, 12),
    report: '',
  }
  out.report = summarizeCooccurrence(out)
  return out
}

export function summarizeCooccurrence(r: CooccurResult): string {
  const lines: string[] = []
  lines.push(`人物共现（${r.firstChapter}–${r.lastChapter} 章 / ${r.cast.length} 人 / ${r.pairs.length} 对 / ${r.windows} 个共现窗）`)
  const top = r.cast.slice(0, 8)
  if (!top.length) { lines.push('没有识别到人物，检查 characters 名单或正文里的姓名写法'); return lines.join('\n') }
  lines.push('出场（按覆盖章数）：')
  for (const c of top) {
    lines.push(`  ${c.name}\u3000${c.chapters} 章（首 ${c.firstChapter} / 末 ${c.lastChapter}，密度 ${c.density}）\u3000配 ${c.partners} 人${c.topPartner ? `，最常与 ${c.topPartner}` : ''}`)
  }
  lines.push('最密的配对：')
  for (const p of r.topPairs.slice(0, 8)) {
    const heat = p.heat >= 9 ? '后段才出现'
      : p.heat === 0 ? '后段无共现'
        : p.heat >= 1.6 ? `升温 ×${p.heat}`
          : p.heat <= 0.6 ? `降温 ×${p.heat}` : '平稳'
    lines.push(`  ${p.a} × ${p.b}\u3000${p.chapters} 章（${p.firstChapter}–${p.lastChapter}）\u3000${heat}`)
  }
  const lonely = r.cast.filter((c) => c.partners === 0 && c.chapters >= 3)
  if (lonely.length) {
    lines.push(`从未与任何人共现（≥3 章且无配对）：${lonely.slice(0, 6).map((c) => c.name).join('、')}`)
  }
  return lines.join('\n')
}
