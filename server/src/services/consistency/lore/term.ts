/**
 * consistency/lore/term.ts —— 专名抽取与异写归并。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/lore/term.mjs。
 * 只搬零依赖纯函数；口径纪律见原文件：宁可漏并，不可错并。
 */
import { compareChinese } from '../../../utils/compareChinese'
import { splitSentences } from '../parse'
import { edit1Pairs } from './diff'

/** 势力/组织。 */
const SECT = '宗门派阁殿宫堂楼盟会帮教族谷岛城府'
/** 等级/境界/层级。 */
const RANK = '期境阶层重级品段'
/** 功法/法宝/器物。 */
const ART = '诀经功法术阵丹剑刀符印珠镜鼎幡旗枪棍杖'
/** 地理。 */
const PLACE = '山峰岭林湖河江原域州关渡村镇洞窟渊潭'

const KIND_BY_CODE = new Map<number, string>()
for (const [kind, chars] of Object.entries({ sect: SECT, rank: RANK, art: ART, place: PLACE })) {
  for (const ch of chars) {
    const code = ch.charCodeAt(0)
    if (!KIND_BY_CODE.has(code)) KIND_BY_CODE.set(code, kind)
  }
}

const isCjkCode = (c: number): boolean => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)

const STOP_HEAD = /^(?:第|这|那|哪|某|每|各|怎|什|如此|这么|那么|所有|整个|一种|两种|三种|是|在|有|的|了|和|与|或|就|才|都|也|还|又|被|把|将|向|从|对|给|为|以|于|其|之|所|而|且|并|则|只|不|没|很|最|更|太|较|个|些|种|类|般|座|层|把|片|我|你|他|她|它|您|咱|谁)/
const MEASURE_TAIL = /(?:个|只|条|名|位|把|柄|张|片|阵|群|批|件|样|种|次|回|遍)$/
const BAD_MIDDLE = /[的了是在和与就也都又被把从向对给为以于而且则只很最更太较呢吧啊哦吗里到看见找说着知]/
const QUANTITY = /^[一二三四五六七八九十百千万零两]+[层重级段品个只条名位把柄张片阵群批件样种次回遍]$/

export interface LoreChapter {
  number?: number
  text?: string
  body?: string
  content?: string
}

export interface ExtractedTerm {
  term: string
  kind: string
  count: number
  firstChapter: number
  segs: Set<number>
  frontFree?: boolean
  prev?: Set<string>
}

export interface ExtractTermsResult {
  terms: ExtractedTerm[]
  paragraphs: number
  chars: number
}

/** 抽专名候选（构词法后缀 + 出现次数 + 碎片消解）。 */
export function extractTerms(chapters: LoreChapter[], opts: { minCount?: number } = {}): ExtractTermsResult {
  const minCount = Math.max(1, Number(opts.minCount) || 1)
  const map = new Map<string, { term: string; kind: string; count: number; firstChapter: number; segs: Set<number>; frontFree: boolean; prev: Set<string> }>()
  let paraId = 0
  let chars = 0

  const note = (term: string, kind: string, chapterNo: number, pid: number, frontFree: boolean, prevChar: string | null): void => {
    let rec = map.get(term)
    if (!rec) {
      rec = { term, kind, count: 0, firstChapter: chapterNo, segs: new Set(), frontFree: false, prev: new Set() }
      map.set(term, rec)
    }
    rec.count += 1
    rec.prev.add(prevChar ?? '\u0000')
    rec.segs.add(pid)
    if (frontFree) rec.frontFree = true
    if (chapterNo < rec.firstChapter) rec.firstChapter = chapterNo
  }

  const list = (Array.isArray(chapters) ? chapters : [])
  for (let ci = 0; ci < list.length; ci++) {
    const ch = list[ci]
    const no = Number(ch?.number) || ci + 1
    const text = String(ch?.text ?? ch?.body ?? ch?.content ?? '')
    if (!text) continue
    chars += text.length
    for (const para of text.split(/\n+/)) {
      const p = para.trim()
      if (!p) continue
      paraId += 1
      for (let i = 0; i < p.length; i++) {
        if (!isCjkCode(p.charCodeAt(i))) continue
        for (let len = 2; len <= 5; len++) {
          const j = i + len - 1
          if (j >= p.length) break
          if (!isCjkCode(p.charCodeAt(j))) break
          const kind = KIND_BY_CODE.get(p.charCodeAt(j))
          if (!kind) continue
          const cand = p.slice(i, i + len)
          const head = cand.slice(0, -1)
          if (STOP_HEAD.test(head) || MEASURE_TAIL.test(head)) continue
          if (BAD_MIDDLE.test(cand)) continue
          if (QUANTITY.test(cand)) continue
          note(cand, kind, no, paraId, i === 0 || !isCjkCode(p.charCodeAt(i - 1)), i > 0 ? p[i - 1] : null)
        }
      }
    }
  }

  const passed = [...map.values()]
    .filter((t) => t.count >= minCount)
    .map((t) => ({
      term: t.term, kind: t.kind, count: t.count, firstChapter: t.firstChapter,
      segs: t.segs, frontFree: t.frontFree, prev: t.prev,
    }))

  const byHead = new Map<string, typeof passed>()
  const byTail = new Map<string, typeof passed>()
  const put = (m: Map<string, typeof passed>, k: string, t: (typeof passed)[number]): void => {
    if (!m.has(k)) m.set(k, [])
    m.get(k)!.push(t)
  }
  for (const t of passed) {
    put(byHead, t.term[0], t)
    put(byTail, t.term[t.term.length - 1], t)
  }
  const neighbours = (t: (typeof passed)[number]): typeof passed => {
    const a = byHead.get(t.term[0]) ?? []
    const b = byTail.get(t.term[t.term.length - 1]) ?? []
    if (a === b) return a
    const seen = new Set(a)
    return a.concat(b.filter((x) => !seen.has(x)))
  }

  const terms = passed
    .filter((t) => {
      const near = neighbours(t)
      const nailed = t.prev && t.prev.size === 1 && !t.prev.has('\u0000')
      if (t.frontFree && !nailed) return true
      const host = near.find((o) => o.term !== t.term && o.frontFree
        && (t.term.startsWith(o.term) || t.term.endsWith(o.term)
          || o.term.startsWith(t.term) || o.term.endsWith(t.term)))
      if (host) return false
      if (nailed && t.term.length <= 2) {
        const longer = near.find((o) => o.term !== t.term && o.term.length > t.term.length
          && (o.term.endsWith(t.term) || o.term.startsWith(t.term)) && o.count >= t.count)
        if (longer) return false
      }
      return true
    })
    .sort((a, b) => b.count - a.count || compareChinese(a.term, b.term))

  return { terms, paragraphs: paraId, chars }
}

/** 莱文斯坦距离，只关心 ≤1（早退）。 */
export function editDistanceAtMost1(a: string, b: string): number {
  if (a === b) return 0
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 1) return 2
  let i = 0
  while (i < Math.min(la, lb) && a[i] === b[i]) i++
  if (la === lb) return i === la ? 0 : (a.slice(i + 1) === b.slice(i + 1) ? 1 : 2)
  return la < lb ? (a.slice(i) === b.slice(i + 1) ? 1 : 2) : (a.slice(i + 1) === b.slice(i) ? 1 : 2)
}

/** 多模式匹配器：一次扫过正文，按首字分桶，长词优先。 */
export function buildTermMatcher(terms: string[]): (text: string) => Array<{ term: string; at: number }> {
  const buckets = new Map<string, string[]>()
  for (const t of Array.isArray(terms) ? terms : []) {
    if (typeof t !== 'string' || !t) continue
    const h = t[0]
    if (!buckets.has(h)) buckets.set(h, [])
    buckets.get(h)!.push(t)
  }
  for (const arr of buckets.values()) arr.sort((a, b) => b.length - a.length)
  return (text: string) => {
    const src = String(text ?? '')
    const out: Array<{ term: string; at: number }> = []
    for (let i = 0; i < src.length; i++) {
      const arr = buckets.get(src[i])
      if (!arr) continue
      for (const t of arr) {
        if (src.startsWith(t, i)) {
          out.push({ term: t, at: i })
          i += t.length - 1
          break
        }
      }
    }
    return out
  }
}

export interface TermLike {
  term: string
  kind: string
  count: number
  firstChapter: number
  segs?: Set<number>
}

export interface TermGroup {
  canonical: string
  kind: string
  total: number
  basis: string
  variants: Array<{ term: string; count: number; firstChapter: number; basis: string }>
}

export interface TermSuspect {
  a: string
  b: string
  why: string
  shared: number
}

/** 发现等价类：只自动合并「等级词同词根换后缀」；其余进 suspects 交人工确认。 */
export function groupTerms(terms: TermLike[], opts: { declared?: Record<string, string> } = {}): { groups: TermGroup[]; suspects: TermSuspect[] } {
  const declared = opts.declared ?? {}
  const list = Array.isArray(terms) ? terms : []
  const byTerm = new Map(list.map((t) => [t.term, t]))
  const parent = new Map(list.map((t) => [t.term, t.term]))
  const basisOf = new Map<string, string>()

  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    let c = x
    while (parent.get(c) !== r) { const n = parent.get(c)!; parent.set(c, r); c = n }
    return r
  }
  const union = (a: string, b: string, why: string): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    parent.set(rb, ra)
    basisOf.set(b, why)
  }

  for (const [variant, canonical] of Object.entries(declared)) {
    if (!byTerm.has(variant) || !byTerm.has(canonical)) continue
    union(canonical, variant, 'declared')
  }

  const shared = (a: string, b: string): number => {
    const A = byTerm.get(a)?.segs
    const B = byTerm.get(b)?.segs
    if (!A?.size || !B?.size) return 0
    const [small, big] = A.size <= B.size ? [A, B] : [B, A]
    let n = 0
    for (const x of small) if (big.has(x)) n++
    return n
  }

  const byRoot = new Map<string, string[]>()
  for (const t of list) {
    if (t.kind !== 'rank') continue
    const root = t.term.slice(0, -1)
    if (root.length < 2) continue
    if (!byRoot.has(root)) byRoot.set(root, [])
    byRoot.get(root)!.push(t.term)
  }
  for (const [root, group] of byRoot) {
    for (let i = 1; i < group.length; i++) union(group[0], group[i], `root:${root}`)
  }

  const suspects: TermSuspect[] = []
  const seenPair = new Set<string>()
  const pushSuspect = (a: string, b: string, why: string): void => {
    if (a === b || find(a) === find(b)) return
    const key = a < b ? `${a}|${b}` : `${b}|${a}`
    if (seenPair.has(key)) return
    seenPair.add(key)
    suspects.push({ a, b, why, shared: shared(a, b) })
  }
  const rootAll = new Map<string, string[]>()
  for (const t of list) {
    if (t.kind === 'rank') continue
    const root = t.term.slice(0, -1)
    if (root.length < 2) continue
    if (!rootAll.has(root)) rootAll.set(root, [])
    rootAll.get(root)!.push(t.term)
  }
  for (const [root, group] of rootAll) {
    for (let i = 1; i < group.length; i++) pushSuspect(group[0], group[i], `同词根换后缀（${root}）`)
  }
  const buckets = new Map<string, TermLike[]>()
  for (const t of list) {
    const h = t.term[0]
    if (!buckets.has(h)) buckets.set(h, [])
    buckets.get(h)!.push(t)
  }
  for (const arr of buckets.values()) {
    if (arr.length < 2) continue
    const pairs = edit1Pairs(arr.map((t) => t.term))
    for (let i = 0; i < arr.length; i++) {
      for (const j of pairs[i]) {
        if (arr[i].kind !== arr[j].kind) continue
        if (arr[i].term.length < 2 || arr[j].term.length < 2) continue
        if (editDistanceAtMost1(arr[i].term, arr[j].term) === 1) pushSuspect(arr[i].term, arr[j].term, '一字之差')
      }
    }
  }
  suspects.sort((x, y) => y.shared - x.shared || compareChinese(x.a, y.a))

  const groups = new Map<string, TermLike[]>()
  for (const t of list) {
    const r = find(t.term)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r)!.push(t)
  }
  const out: TermGroup[] = []
  for (const [, members] of groups) {
    if (members.length === 1) continue
    const sorted = [...members].sort(
      (x, y) => y.count - x.count || x.firstChapter - y.firstChapter || compareChinese(x.term, y.term),
    )
    const canonical = sorted[0]
    const whys = sorted.slice(1).map((m) => basisOf.get(m.term)).filter(Boolean) as string[]
    out.push({
      canonical: canonical.term,
      kind: canonical.kind,
      total: members.reduce((a, m) => a + m.count, 0),
      basis: whys[0] ?? 'declared',
      variants: sorted.slice(1).map((m) => ({
        term: m.term,
        count: m.count,
        firstChapter: m.firstChapter,
        basis: basisOf.get(m.term) ?? 'declared',
      })),
    })
  }
  out.sort((a, b) => b.total - a.total || compareChinese(a.canonical, b.canonical))
  return { groups: out, suspects }
}

/** 供 brief 模块内部复用：把句子文本取出来（与 splitSentences 同口径）。 */
export function sentenceTexts(para: string): string[] {
  return splitSentences(para).map((s) => s.text)
}
