/**
 * 来源：dsh-novel-suite v0.9.0（MIT，quality/text-search.mjs）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/quality/textSearch.ts —— 零依赖中文倒排检索（BM25+，CJK bigram，纯函数）。
 *
 * 索引是纯数据（词 → doc → tf），不持原文；addDoc 幂等 upsert；fuzzy 零命中 term 走编辑距离扩展 + 衰减权重；
 * 结果带 terms/match 可解释；createCachedSearch 以 rev 失效（LRU）。
 */

const BM25 = Object.freeze({ k: 1.2, b: 0.7, d: 0.5 })
const CJK = /[\u4e00-\u9fff\u3400-\u4dbf]/
const ASCII_WORD = /[A-Za-z0-9_]+/g

/** 分词：中文按 bigram 切（含标点边界），ASCII 整词小写。 */
export function tokenize(text: unknown): string[] {
  const s = String(text ?? '')
  const terms: string[] = []
  const segments = s.split(/[^\u4e00-\u9fff\u3400-\u4dbfA-Za-z0-9_]+/)
  for (const seg of segments) {
    if (!seg) continue
    if (CJK.test(seg)) {
      if (seg.length === 1) terms.push(seg)
      else for (let i = 0; i < seg.length - 1; i++) terms.push(seg.slice(i, i + 2))
      for (const m of seg.match(ASCII_WORD) ?? []) terms.push(m.toLowerCase())
    } else {
      terms.push(seg.toLowerCase())
    }
  }
  return terms
}

export interface SearchIndex {
  index: Map<string, Map<string | number, number>>
  docLen: Map<string | number, number>
  totalTerms: number
  docCount: number
  rev: number
  readonly avgLen: number
}

export function createIndex(): SearchIndex {
  const idx = { index: new Map(), docLen: new Map(), totalTerms: 0, docCount: 0, rev: 0 } as unknown as SearchIndex
  Object.defineProperty(idx, 'avgLen', {
    get(this: SearchIndex): number { return this.docCount > 0 ? this.totalTerms / this.docCount : 0 },
    enumerable: true
  })
  return idx
}

export function removeDoc(index: SearchIndex, id: string | number): boolean {
  if (!index.docLen.has(id)) return false
  index.totalTerms -= index.docLen.get(id) ?? 0
  index.docCount -= 1
  index.docLen.delete(id)
  for (const [term, posting] of index.index) {
    if (posting.delete(id) && posting.size === 0) index.index.delete(term)
  }
  index.rev += 1
  return true
}

export function addDoc(index: SearchIndex, doc: { id?: string | number; text?: unknown; [k: string]: unknown }, { textField = 'text' } = {}): boolean {
  if (!doc || doc.id == null) return false
  removeDoc(index, doc.id)
  const tokens = tokenize(doc[textField])
  if (tokens.length === 0) {
    index.docLen.set(doc.id, 0)
    index.docCount += 1
    index.rev += 1
    return true
  }
  const unique = new Set(tokens).size
  index.docLen.set(doc.id, unique)
  index.totalTerms += unique
  index.docCount += 1
  for (const term of tokens) {
    let posting = index.index.get(term)
    if (!posting) {
      posting = new Map()
      index.index.set(term, posting)
    }
    posting.set(doc.id, (posting.get(doc.id) ?? 0) + 1)
  }
  index.rev += 1
  return true
}

export function buildIndex(docs: Array<{ id?: string | number; text?: unknown; [k: string]: unknown }>, { textField = 'text' } = {}): SearchIndex {
  const index = createIndex()
  for (const doc of docs ?? []) addDoc(index, doc, { textField })
  return index
}

/** BM25+ 单词评分。 */
export function bm25Score(tf: number, matching: number, docCount: number, docLen: number, avgLen: number, params: { k: number; b: number; d: number } = BM25): number {
  const { k, b, d } = params
  const idf = Math.log(1 + (docCount - matching + 0.5) / (matching + 0.5))
  return idf * (d + (tf * (k + 1)) / (tf + k * (1 - b + b * (docLen / (avgLen || 1)))))
}

/** 带早退的 Levenshtein：超 maxDist 返回 null。 */
export function levenshteinBounded(a: string, b: string, maxDist: number): number | null {
  const m = a.length
  const n = b.length
  if (Math.abs(m - n) > maxDist) return null
  let prev: number[] = new Array(n + 1)
  let curr: number[] = new Array(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    const jmin = Math.max(1, i - maxDist)
    const jmax = Math.min(n, i + maxDist)
    let rowMin = curr[0]
    for (let j = 1; j <= n; j++) {
      if (j < jmin || j > jmax) {
        curr[j] = maxDist + 1
        continue
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const del = prev[j] + 1
      const ins = curr[j - 1] + 1
      const sub = prev[j - 1] + cost
      const dist = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub)
      curr[j] = dist
      if (dist < rowMin) rowMin = dist
    }
    if (rowMin > maxDist) return null
    const t = prev
    prev = curr
    curr = t
  }
  const d = prev[n]
  return d <= maxDist ? d : null
}

export interface SearchHit {
  id: string | number
  score: number
  terms: string[]
  match: string[]
  detail: Record<string, unknown>
}

export function searchIndex(index: SearchIndex, query: unknown, { limit = 8, fuzzy = false } = {}): SearchHit[] {
  const terms = [...new Set(tokenize(query))]
  const results = new Map<string | number, { id: string | number; score: number; terms: string[]; match: Record<string, boolean>; tf: Record<string, number>; idf: Record<string, number> }>()
  const fuzzyInfo: Record<string, unknown> = {}
  for (const term of terms) {
    let posting = index.index.get(term)
    let weight = 1
    if (!posting && fuzzy) {
      const maxDist = Math.max(1, Math.min(2, Math.floor(term.length / 3)))
      let best: { term: string; d: number; posting: Map<string | number, number> } | null = null
      for (const [candidate, candPosting] of index.index) {
        if (Math.abs(candidate.length - term.length) > maxDist) continue
        const d = levenshteinBounded(term, candidate, maxDist)
        if (d == null) continue
        if (!best || d < best.d) best = { term: candidate, d, posting: candPosting }
      }
      if (best) {
        posting = best.posting
        weight = 0.45 * best.term.length / (best.term.length + best.d)
        fuzzyInfo[term] = { matched: best.term, distance: best.d, weight: Math.round(weight * 1e6) / 1e6 }
      }
    }
    if (!posting) continue
    const matching = posting.size
    const idf = Math.log(1 + (index.docCount - matching + 0.5) / (matching + 0.5))
    for (const [docId, tf] of posting) {
      const docLen = index.docLen.get(docId) ?? 0
      const raw = bm25Score(tf, matching, index.docCount, docLen, index.avgLen)
      let hit = results.get(docId)
      if (!hit) {
        hit = { id: docId, score: 0, terms: [], match: {}, tf: {}, idf: {} }
        results.set(docId, hit)
      }
      hit.score += raw * weight
      if (!hit.terms.includes(term)) hit.terms.push(term)
      hit.match[term] = true
      hit.tf[term] = tf
      hit.idf[term] = Math.round(idf * 1e6) / 1e6
    }
  }
  const hits: SearchHit[] = [...results.values()].map((h) => {
    const quality = h.terms.length || 1
    const score = Math.round(h.score * quality * 1e6) / 1e6
    return {
      id: h.id,
      score,
      terms: h.terms,
      match: Object.keys(h.match),
      detail: {
        tf: h.tf,
        idf: h.idf,
        matchedTerms: h.terms.length,
        queryTerms: terms.length,
        ...(Object.keys(fuzzyInfo).length ? { fuzzy: fuzzyInfo } : {}),
        formula: 'score = Σ bm25+ × matchedTerms；bm25+ = idf·(δ+tf·(k+1)/(tf+k·(1-b+b·len/avg)))，k=1.2/b=0.7/δ=0.5；fuzzy 命中再乘衰减权重'
      }
    }
  })
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, Math.max(0, limit))
}

/** 同索引重复查询的确定性缓存：rev 变化自动清空，超 max LRU 淘汰。 */
export function createCachedSearch(index: SearchIndex, { max = 32 } = {}): (query: string, opts?: { limit?: number; fuzzy?: boolean }) => SearchHit[] {
  const cache = new Map<string, SearchHit[]>()
  let seenRev = index.rev
  return function cachedSearch(query: string, opts: { limit?: number; fuzzy?: boolean } = {}): SearchHit[] {
    if (index.rev !== seenRev) {
      cache.clear()
      seenRev = index.rev
    }
    const key = JSON.stringify(opts) + '\u0000' + String(query)
    const hit = cache.get(key)
    if (hit) {
      cache.delete(key)
      cache.set(key, hit)
      return hit
    }
    const result = searchIndex(index, query, opts)
    cache.set(key, result)
    if (cache.size > max) {
      const first = cache.keys().next().value
      if (first !== undefined) cache.delete(first)
    }
    return result
  }
}

/** 命中片段：原文里第一个命中词前后截取。 */
export function snippet(text: unknown, terms: string[], { radius = 50, maxLength = 140 } = {}): { found: boolean; snippet: string; position: number } {
  const s = String(text ?? '')
  let pos = -1
  let hitTerm = ''
  for (const term of terms ?? []) {
    const t = String(term)
    const p = s.indexOf(t)
    if (p >= 0 && (pos < 0 || p < pos)) {
      pos = p
      hitTerm = t
    }
  }
  if (pos < 0) return { found: false, snippet: s.slice(0, maxLength), position: -1 }
  const start = Math.max(0, pos - radius)
  const end = Math.min(s.length, pos + hitTerm.length + radius)
  return {
    found: true,
    snippet: (start > 0 ? '…' : '') + s.slice(start, end) + (end < s.length ? '…' : ''),
    position: pos
  }
}
