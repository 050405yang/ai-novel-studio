/**
 * 来源：dsh-novel-suite v0.9.0（MIT，quality/text-sim.mjs）移植/适配；版权与许可见仓库根 NOTICE。
 * consistency/quality/textSim.ts —— 段落指纹与改写检测（simhash + MinHash/LSH，零依赖纯函数）。
 *
 * simhash32：特征集逐位多数表决（FNV-1a 32 位哈希）；minhashSignature + signatureBands → LSH 桶；
 * createFingerprintStore：band 召回候选 → Jaccard 精判（判定与索引同源）；crossChapterDuplicates：跨章重复自查。
 */

import { tokenize } from './textSearch'

function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0
  }
  return h
}

/** 分词 → 去重排序的 32 位特征哈希数组（长篇 800 章：比 Set<string> 省内存且 Jaccard 可用双指针）。 */
function featureHashes(text: unknown): Uint32Array {
  const tokens = tokenize(text)
  if (tokens.length === 0) return new Uint32Array(0)
  const raw = new Uint32Array(tokens.length)
  for (let i = 0; i < tokens.length; i++) raw[i] = fnv1a(tokens[i])
  raw.sort()
  let n = 0
  for (let i = 0; i < raw.length; i++) {
    if (i === 0 || raw[i] !== raw[i - 1]) {
      raw[n] = raw[i]
      n += 1
    }
  }
  return raw.subarray(0, n)
}

function simhashFromHashes(hashes: Uint32Array): number {
  if (hashes.length === 0) return 0
  const weights = new Int32Array(32)
  for (let i = 0; i < hashes.length; i++) {
    const h = hashes[i]
    for (let bit = 0; bit < 32; bit++) weights[bit] += (h >>> bit) & 1 ? 1 : -1
  }
  let hash = 0
  for (let bit = 0; bit < 32; bit++) if (weights[bit] > 0) hash |= 1 << bit
  return hash >>> 0
}

export function simhash32(text: unknown): number {
  return simhashFromHashes(featureHashes(text))
}

export function hamming32(x: number, y: number): number {
  let v = (x ^ y) >>> 0
  let d = 0
  while (v) {
    d++
    v &= v - 1
  }
  return d
}

export function simhashSimilarity(x: number, y: number): number {
  return (32 - hamming32(x, y)) / 32
}

export interface TextSegment {
  start: number
  end: number
  text: string
}

export function segmentText(text: unknown, { segSize = 80 } = {}): TextSegment[] {
  const s = String(text ?? '')
  const sentences = s.match(/[^。？！.?!]*[。？！.?!]+[”"」』）)]*|\S+$/gs) ?? []
  const segments: TextSegment[] = []
  let buf = ''
  let bufStart = 0
  let cursor = 0
  for (const sentence of sentences) {
    if (!buf) bufStart = cursor
    buf += sentence
    cursor += sentence.length
    if (buf.length >= segSize) {
      segments.push({ start: bufStart, end: cursor, text: buf })
      buf = ''
    }
  }
  if (buf) segments.push({ start: bufStart, end: cursor, text: buf })
  return segments
}

export interface SimilarPair {
  aStart: number
  bStart: number
  similarity: number
  aText: string
  bText: string
}

export function similarSegments(textA: unknown, textB: unknown, { threshold = 0.72, limit = 8 } = {}): SimilarPair[] {
  const segsA = segmentText(textA)
  const segsB = segmentText(textB)
  const fpsB = segsB.map((b) => simhash32(b.text))
  const pairs: SimilarPair[] = []
  for (const a of segsA) {
    const ha = simhash32(a.text)
    for (let j = 0; j < segsB.length; j++) {
      const sim = simhashSimilarity(ha, fpsB[j])
      if (sim >= threshold) {
        const b = segsB[j]
        pairs.push({
          aStart: a.start + 1, bStart: b.start + 1,
          similarity: Math.round(sim * 100) / 100, aText: a.text, bText: b.text
        })
      }
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity || x.aStart - y.aStart || x.bStart - y.bStart)
  return pairs.slice(0, Math.max(0, limit))
}

export const MINHASH_PRIME = 4294967311
export const MINHASH_SLOTS = 128
const MINHASH_BAND_SIZE = 4

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return function (): number {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 32 位 minhash（(a·h + b) mod 2^32；a 取奇数）。
 * 原实现逐特征 mod 大素数（128 次浮点乘模）：800 章 1.8 万段耗时 ~100s；
 * 改为 Uint32 乘加后同一数量级降到秒级，仍确定性、同一 LSH 判定语义（签名值不对外承诺）。
 */
function minhashFromHashes(hashes: Uint32Array, { numPerm = MINHASH_SLOTS, seed = 1 } = {}): number[] {
  const rand = mulberry32(seed)
  const a = new Uint32Array(numPerm)
  const b = new Uint32Array(numPerm)
  for (let i = 0; i < numPerm; i++) {
    a[i] = ((Math.floor(rand() * 0x7fffffff) * 2 + 1) >>> 0) || 1
    b[i] = Math.floor(rand() * 0x100000000) >>> 0
  }
  const sig = new Array<number>(numPerm).fill(0xffffffff)
  for (let p = 0; p < numPerm; p++) {
    const ap = a[p]
    const bp = b[p]
    let min = 0xffffffff
    for (let i = 0; i < hashes.length; i++) {
      const v = (Math.imul(ap, hashes[i]) + bp) >>> 0
      if (v < min) min = v
    }
    sig[p] = min
  }
  return sig
}

export function minhashSignature(text: unknown, opts: { numPerm?: number; seed?: number } = {}): number[] {
  return minhashFromHashes(featureHashes(text), opts)
}

export function signatureBands(sig: number[], bandSize = MINHASH_BAND_SIZE): string[] {
  const bands: string[] = []
  for (let i = 0; i < sig.length; i += bandSize) {
    bands.push(i / bandSize + ':' + sig.slice(i, i + bandSize).join(','))
  }
  return bands
}

export interface FingerprintStore {
  addSegment(id: string, text: unknown): boolean
  removeSegment(id: string): boolean
  has(id: string): boolean
  size(): number
  findSimilarJaccard(text: unknown, opts?: { threshold?: number; limit?: number }): Array<{ id: string; similarity: number; jaccard: number; text: string }>
  findSimilar(text: unknown, opts?: { threshold?: number; limit?: number }): Array<{ id: string; similarity: number; jaccard: number; text: string }>
}

export interface FingerprintStoreOptions {
  bandSize?: number
  numPerm?: number
  /** 每段最多精判的候选数（按命中 band 数排序；防长书重复段落造成候选爆炸） */
  maxCandidates?: number
  /** 单个 band 桶超过此规模视为无区分度桶（全书通用套话），跳过召回 */
  maxBucket?: number
  /** 单次候选召回的桶遍历上限（防重复段落多的书里候选枚举退化为 O(段数×桶大小)） */
  maxVisit?: number
}

export function createFingerprintStore({
  bandSize = MINHASH_BAND_SIZE,
  numPerm = MINHASH_SLOTS,
  maxCandidates = 32,
  maxBucket = 1024,
  maxVisit = 768
}: FingerprintStoreOptions = {}): FingerprintStore {
  // 内部用稠密数字下标：长篇 1.8 万段时桶内 Set<number> + 复用的计数数组比 Map<string,number> 快数倍
  interface Entry {
    id: string
    text: string
    sim: number
    feats: Uint32Array
    bands: string[]
  }
  const entries: Array<Entry | undefined> = []
  const idToNum = new Map<string, number>()
  const buckets = new Map<string, Set<number>>()
  const counts: number[] = []
  const touched: number[] = []
  let live = 0
  function unindex(id: string): boolean {
    const num = idToNum.get(id)
    if (num === undefined) return false
    const entry = entries[num]
    if (!entry) return false
    for (const key of entry.bands) {
      const bucket = buckets.get(key)
      if (bucket) {
        bucket.delete(num)
        if (bucket.size === 0) buckets.delete(key)
      }
    }
    entries[num] = undefined
    idToNum.delete(id)
    live -= 1
    return true
  }
  function bandsOf(feats: Uint32Array): string[] {
    return signatureBands(minhashFromHashes(feats, { numPerm }), bandSize)
  }
  function candidatesOf(bands: string[]): number[] {
    touched.length = 0
    let visited = 0
    outer: for (const key of bands) {
      const bucket = buckets.get(key)
      if (!bucket || bucket.size === 0 || bucket.size > maxBucket) continue
      for (const num of bucket) {
        if (counts[num] === 0) touched.push(num)
        counts[num] += 1
        visited += 1
        if (visited >= maxVisit) break outer
      }
    }
    let top: number[]
    if (touched.length <= maxCandidates) top = touched.slice()
    else top = touched.slice().sort((a, b) => counts[b] - counts[a] || a - b).slice(0, maxCandidates)
    for (const num of touched) counts[num] = 0
    return top
  }
  function jaccardOf(a: Uint32Array, b: Uint32Array, threshold = 0): number {
    const [small, large] = a.length <= b.length ? [a, b] : [b, a]
    const union = a.length + b.length
    if (!union) return 0
    if (threshold > 0 && small.length / large.length < threshold) return 0
    let inter = 0
    let i = 0
    let j = 0
    while (i < small.length && j < large.length) {
      const x = small[i]
      const y = large[j]
      if (x === y) { inter += 1; i += 1; j += 1 }
      else if (x < y) i += 1
      else j += 1
    }
    return inter / (union - inter)
  }
  function rankHits<T extends { id: string; similarity: number }>(hits: T[], limit: number): T[] {
    hits.sort((x, y) => y.similarity - x.similarity || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0))
    return hits.slice(0, Math.max(0, limit))
  }
  return {
    addSegment(id, text) {
      const s = String(text ?? '')
      unindex(id)
      const feats = featureHashes(s)
      if (feats.length === 0) return false
      const sim = simhashFromHashes(feats)
      const bands = bandsOf(feats)
      const num = entries.length
      entries.push({ id, text: s, sim, feats, bands })
      counts.push(0)
      idToNum.set(id, num)
      live += 1
      for (const key of bands) {
        let bucket = buckets.get(key)
        if (!bucket) {
          bucket = new Set()
          buckets.set(key, bucket)
        }
        bucket.add(num)
      }
      return true
    },
    removeSegment: (id) => unindex(id),
    has: (id) => idToNum.has(id),
    size: () => live,
    findSimilarJaccard(text, { threshold = 0.4, limit = 8 } = {}) {
      const feats = featureHashes(text)
      if (feats.length === 0) return []
      const hits: Array<{ id: string; similarity: number; jaccard: number; text: string }> = []
      for (const num of candidatesOf(bandsOf(feats))) {
        const entry = entries[num]
        if (!entry) continue
        const jac = jaccardOf(feats, entry.feats, threshold)
        if (jac > 0 && jac >= threshold) {
          hits.push({ id: entry.id, similarity: Math.round(jac * 1000) / 1000, jaccard: Math.round(jac * 1000) / 1000, text: entry.text })
        }
      }
      return rankHits(hits, limit)
    },
    findSimilar(text, { threshold = 0.72, limit = 8 } = {}) {
      const feats = featureHashes(text)
      if (feats.length === 0) return []
      const sim = simhashFromHashes(feats)
      const hits: Array<{ id: string; similarity: number; jaccard: number; text: string }> = []
      for (const num of candidatesOf(bandsOf(feats))) {
        const entry = entries[num]
        if (!entry) continue
        const s2 = simhashSimilarity(sim, entry.sim)
        if (s2 >= threshold) {
          hits.push({ id: entry.id, similarity: Math.round(s2 * 100) / 100, jaccard: Math.round(jaccardOf(feats, entry.feats) * 1000) / 1000, text: entry.text })
        }
      }
      return rankHits(hits, limit)
    }
  }
}

export interface DuplicateHit {
  chapter: number
  offset: number
  excerpt: string
  prevChapter: number
  prevOffset: number
  prevExcerpt: string
  similarity: number
  jaccard: number
}

/** 全书跨章自查：同一段话换个说法又在别章出现（LSH 召回 + Jaccard 精判，同源判定）。 */
export function crossChapterDuplicates(
  chapters: Array<{ chapter?: number; text?: unknown }>,
  { threshold = 0.4, segSize = 80, limit = 40, maxSegments = 30000 } = {}
): { hits: DuplicateHit[]; total: number; indexed: number; truncated: boolean } {
  // 长篇全量：64 槽 / 2 值 band ×32 桶（0.4 相似度召回 ~94%），候选与桶遍历双封顶防重复段落爆炸
  const store = createFingerprintStore({ numPerm: 32, bandSize: 2, maxCandidates: 4, maxBucket: 512, maxVisit: 192 })
  const clip = (s: string): string => (s.length > 40 ? `${s.slice(0, 40)}…` : s)
  const hits: DuplicateHit[] = []
  let indexed = 0
  let truncated = false
  for (const [idx, ch] of (chapters ?? []).entries()) {
    const chapter = Number(ch?.chapter) || idx + 1
    for (const seg of segmentText(ch?.text ?? '', { segSize })) {
      if (indexed >= maxSegments) { truncated = true; break }
      const dup = store.findSimilarJaccard(seg.text, { threshold, limit: 1 })[0]
      if (dup) {
        const [prevChapter, prevOffset] = String(dup.id).split(':').map(Number)
        hits.push({
          chapter, offset: seg.start + 1, excerpt: clip(seg.text),
          prevChapter, prevOffset, prevExcerpt: clip(dup.text),
          similarity: dup.similarity, jaccard: dup.jaccard
        })
      }
      store.addSegment(`${chapter}:${seg.start + 1}`, seg.text)
      indexed += 1
    }
    if (truncated) break
  }
  hits.sort((a, b) => b.similarity - a.similarity || a.chapter - b.chapter || a.offset - b.offset)
  return { hits: hits.slice(0, Math.max(0, limit)), total: hits.length, indexed, truncated }
}
