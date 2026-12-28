/**
 * consistency/lore/rank.ts —— 等级/境界体系的偏序抽取与矛盾检测。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/lore/rank.mjs。
 * 一条硬闸：句子里被比较的两侧必须都是已知等级词，否则不建边。
 */
import { compareChinese } from '../../../utils/compareChinese'
import { splitSentences } from '../parse'
import type { LoreChapter } from './term'

const CMP_HIGHER = ['远胜于', '远胜', '强于', '胜于', '胜过', '高于', '大于']
const POS_HIGHER = ['之上是', '之上为', '之上', '在上']
const CMP_LOWER = ['远不如', '不如', '弱于', '低于', '比不过']
const POS_LOWER = ['之下是', '之下为', '之下']

/** [关系词, 谁更高]：'a' = 前面那个更高，'b' = 后面那个更高。 */
const MARKERS: Array<[string, 'a' | 'b']> = [
  ...CMP_HIGHER.map((k): [string, 'a'] => [k, 'a']),
  ...POS_HIGHER.map((k): [string, 'b'] => [k, 'b']),
  ...CMP_LOWER.map((k): [string, 'b'] => [k, 'b']),
  ...POS_LOWER.map((k): [string, 'a'] => [k, 'a']),
]
const ASCEND = ['突破到', '突破至', '晋升', '晋级', '进阶', '踏入', '迈入', '进入', '升入', '跃至']

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export interface RankEdge {
  higher: string
  lower: string
  chapter: number
  sentence: string
  how: string
}

export interface RankConflict {
  type: 'dispute' | 'cycle'
  level: 'block'
  cycle: string[]
  edges: RankEdge[]
  message: string
}

export interface LadderRow {
  term: string
  level: number
  firstChapter: number | null
  count: number
}

export interface LadderJump {
  from: string
  to: string
  gap: number
  message: string
}

/** 抽等级偏序。 */
export function extractRank(
  chapters: LoreChapter[],
  ladder: string[],
  opts: { maxEdges?: number } = {}
): { levels: string[]; edges: RankEdge[]; sentences: number } {
  const levels = [...new Set((Array.isArray(ladder) ? ladder : []).filter((x): x is string => typeof x === 'string' && !!x))]
  if (levels.length < 2) return { levels, edges: [], sentences: 0 }
  const known = new Set(levels)
  const forms: Array<{ form: string; level: string }> = []
  for (const lv of levels) {
    forms.push({ form: lv, level: lv })
    const root = lv.slice(0, -1)
    if (root.length >= 2) forms.push({ form: root, level: lv })
  }
  forms.sort((a, b) => b.form.length - a.form.length)

  const edges: RankEdge[] = []
  const seen = new Set<string>()
  const maxEdges = Math.max(20, Number(opts.maxEdges) || 400)
  let sentences = 0

  const push = (higher: string, lower: string, chapter: number, sentence: string, how: string): void => {
    if (higher === lower) return
    if (!known.has(higher) || !known.has(lower)) return
    const key = `${higher}>${lower}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ higher, lower, chapter, sentence, how })
  }

  const list = Array.isArray(chapters) ? chapters : []
  for (let ci = 0; ci < list.length; ci++) {
    if (edges.length >= maxEdges) break
    const ch = list[ci]
    const no = Number(ch?.number) || ci + 1
    const text = String(ch?.text ?? ch?.body ?? ch?.content ?? '')
    if (!text) continue
    for (const raw of splitSentences(text)) {
      const s = raw.text
      if (!s || !s.trim()) continue
      sentences += 1
      const hits = forms.filter((f) => s.includes(f.form))
      if (hits.length < 2) continue

      for (const [kw, who] of MARKERS) {
        for (const h of hits) {
          const at = s.indexOf(h.form + kw)
          if (at < 0) continue
          const rest = s.slice(at + h.form.length + kw.length)
          const b = forms.find((f) => f.form !== h.form && rest.startsWith(f.form))
          if (!b) continue
          const [hi, lo] = who === 'a' ? [h.level, b.level] : [b.level, h.level]
          push(hi, lo, no, s.trim().slice(0, 90), kw)
        }
      }

      for (const kw of ASCEND) {
        for (const h of hits) {
          const at = s.indexOf(kw + h.form)
          if (at < 0) continue
          const before = s.slice(0, at)
          const a = forms.find((f) => f.form !== h.form && before.endsWith(f.form))
          if (a) push(h.level, a.level, no, s.trim().slice(0, 90), kw)
        }
      }

      const all = forms.map((f) => f.form)
      const m = new RegExp(
        `从\\s*(${all.map(esc).join('|')})\\s*(?:突破)?(?:到|至|入|进入)\\s*(${all.map(esc).join('|')})`,
      ).exec(s)
      if (m && m[1] !== m[2]) {
        const hi = forms.find((f) => f.form === m[2])
        const lo = forms.find((f) => f.form === m[1])
        if (hi && lo && hi.level !== lo.level) push(hi.level, lo.level, no, s.trim().slice(0, 90), '从…到…')
      }
    }
  }
  return { levels, edges, sentences }
}

/** 查图上的矛盾：dispute（双向）与 cycle（环）。 */
export function findRankConflicts(edges: RankEdge[]): RankConflict[] {
  const adj = new Map<string, Set<string>>()
  const whyOf = new Map<string, RankEdge>()
  for (const e of edges) {
    if (!adj.has(e.higher)) adj.set(e.higher, new Set())
    adj.get(e.higher)!.add(e.lower)
    whyOf.set(`${e.higher}>${e.lower}`, e)
  }

  const conflicts: RankConflict[] = []
  const reported = new Set<string>()

  for (const e of edges) {
    const back = `${e.lower}>${e.higher}`
    if (!whyOf.has(back)) continue
    const key = [e.higher, e.lower].sort().join('|')
    if (reported.has(key)) continue
    reported.add(key)
    conflicts.push({
      type: 'dispute',
      level: 'block',
      cycle: [e.higher, e.lower],
      edges: [e, whyOf.get(back)!],
      message: `「${e.higher}」与「${e.lower}」的高下被写反了：一处说前者高，另一处说后者高`,
    })
  }

  const WHITE = 0
  const GRAY = 1
  const BLACK = 2
  const color = new Map<string, number>([...adj.keys()].map((k) => [k, WHITE]))
  const stack: string[] = []
  const dfs = (node: string): void => {
    color.set(node, GRAY)
    stack.push(node)
    for (const next of adj.get(node) ?? []) {
      if (!color.has(next)) color.set(next, WHITE)
      if (color.get(next) === GRAY) {
        const at = stack.indexOf(next)
        const cyc = stack.slice(at)
        const key = [...cyc].sort().join('|')
        if (cyc.length >= 3 && !reported.has(key)) {
          reported.add(key)
          const chain = [...cyc, cyc[0]]
          conflicts.push({
            type: 'cycle',
            level: 'block',
            cycle: chain,
            edges: chain.slice(0, -1).map((x, i) => whyOf.get(`${x}>${chain[i + 1]}`)).filter((x): x is RankEdge => !!x),
            message: `等级体系成环：${chain.join(' > ')} > ${chain[0]}——至少有一条声明写反了`,
          })
        }
      } else if (color.get(next) === WHITE) dfs(next)
    }
    stack.pop()
    color.set(node, BLACK)
  }
  for (const k of [...color.keys()]) if (color.get(k) === WHITE) dfs(k)

  return conflicts
}

/** 排阶梯 + 查「等级压缩」。 */
export function buildLadder(
  levels: string[],
  edges: RankEdge[],
  stats: { firstChapter?: Record<string, number>; count?: Record<string, number> } = {}
): { ladder: LadderRow[]; jumps: LadderJump[]; ordered: boolean } {
  const firstOf = stats.firstChapter ?? {}
  const countOf = stats.count ?? {}
  const known = [...levels]
  const byFirstAppearance = (a: string, b: string): number =>
    (firstOf[a] ?? 1e9) - (firstOf[b] ?? 1e9) || compareChinese(a, b)

  const kept: RankEdge[] = []
  const dir = new Set<string>()
  for (const e of edges) {
    const fwd = `${e.higher}>${e.lower}`
    if (dir.has(`${e.lower}>${e.higher}`)) continue
    if (dir.has(fwd)) continue
    dir.add(fwd)
    kept.push(e)
  }

  const indeg = new Map<string, number>(known.map((k) => [k, 0]))
  const adj = new Map<string, Set<string>>()
  for (const e of kept) {
    if (!indeg.has(e.lower) || !indeg.has(e.higher)) continue
    if (!adj.has(e.higher)) adj.set(e.higher, new Set())
    if (!adj.get(e.higher)!.has(e.lower)) {
      adj.get(e.higher)!.add(e.lower)
      indeg.set(e.lower, (indeg.get(e.lower) ?? 0) + 1)
    }
  }
  const isolated = known.filter((k) => (indeg.get(k) ?? 0) === 0 && !adj.has(k))
    .sort(byFirstAppearance)
  const isoSet = new Set(isolated)
  const queue = known.filter((k) => !isoSet.has(k) && (indeg.get(k) ?? 0) === 0)
    .sort(byFirstAppearance)
  const order: string[] = []
  while (queue.length) {
    const n = queue.shift()!
    order.push(n)
    for (const next of adj.get(n) ?? []) {
      indeg.set(next, (indeg.get(next) ?? 0) - 1)
      if (indeg.get(next) === 0) {
        queue.push(next)
        queue.sort(byFirstAppearance)
      }
    }
  }
  order.push(...isolated)
  const sorted = order.length === known.length ? order : known.slice().sort(byFirstAppearance)

  const rows: LadderRow[] = sorted.map((term, i) => ({
    term,
    level: sorted.length - i,
    firstChapter: firstOf[term] ?? null,
    count: countOf[term] ?? 0,
  }))

  const jumps: LadderJump[] = []
  for (let i = 1; i < rows.length; i++) {
    const lo = rows[i]
    const hi = rows[i - 1]
    if (lo.firstChapter == null || hi.firstChapter == null) continue
    const gap = hi.firstChapter - lo.firstChapter
    if (gap > 0 && gap <= 2) {
      jumps.push({
        from: lo.term, to: hi.term, gap,
        message: `「${lo.term}」首次出现在第 ${lo.firstChapter} 章，「${hi.term}」第 ${hi.firstChapter} 章——只隔 ${gap} 章，读者会觉得升级没过程`,
      })
    }
  }
  return { ladder: rows, jumps, ordered: order.length === known.length }
}
