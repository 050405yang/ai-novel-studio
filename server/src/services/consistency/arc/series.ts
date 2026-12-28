/**
 * consistency/arc/series.ts —— 长程结构引擎公共底座：把「章节列表」变成「时间序列」。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/arc/series.mjs。
 * 纪律：纯函数、零 IO、同输入同输出；解析不出来返回 null 并如实计数，绝不猜。
 */

/** 章号解析：数字、数字字符串、"第3章"、"3-5"（取首个）、"0003" 都认；布尔与 0/负数是 null。 */
export function toChapter(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null
  if (typeof raw === 'number') return Number.isInteger(raw) && raw > 0 ? raw : null
  const text = String(raw).trim()
  if (!text) return null
  const m = text.match(/\d+/)
  if (!m) return null
  const n = Number(m[0])
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 数值解析：非有限数、布尔一律 null。 */
export function toScore(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  return Number.isFinite(n) ? n : null
}

export const round = (v: number, d = 3): number => (Number.isFinite(v) ? Number(v.toFixed(d)) : v)

export function mean(xs: number[]): number {
  if (!xs.length) return 0
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

export function median(xs: number[]): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** 样本标准差（÷n−1）。 */
export function sampleStdev(xs: number[]): number {
  if (xs.length < 2) return 0
  const m = mean(xs)
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1))
}

function mad(xs: number[]): number {
  if (!xs.length) return 0
  const m = median(xs)
  return median(xs.map((x) => Math.abs(x - m)))
}

export function robustStats(xs: number[]): { m: number; scale: number } {
  const m = median(xs)
  const scale = 1.4826 * mad(xs) || sampleStdev(xs)
  return { m, scale }
}

export function robustZWith(x: number, { m, scale }: { m: number; scale: number }): number {
  if (!scale) return 0
  return (x - m) / scale
}

export function robustZ(x: number, xs: number[]): number {
  return robustZWith(x, robustStats(xs))
}

export function slope(xs: number[]): number {
  const n = xs.length
  if (n < 2) return 0
  const mx = (n - 1) / 2
  const my = mean(xs)
  let num = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (xs[i] - my)
    den += (i - mx) ** 2
  }
  return den ? num / den : 0
}

export function maxRun(flags: boolean[]): { len: number; from: number; to: number } {
  let best = { len: 0, from: -1, to: -1 }
  let cur = 0
  let start = -1
  for (let i = 0; i < flags.length; i++) {
    if (flags[i]) {
      if (cur === 0) start = i
      cur += 1
      if (cur > best.len) best = { len: cur, from: start, to: i }
    } else cur = 0
  }
  return best
}

export function alignByChapter<T extends { chapter?: unknown; ch?: unknown; n?: unknown }>(
  rows: T[],
  { pick = (row: T) => row as unknown as Record<string, unknown> }: { pick?: (row: T) => Record<string, unknown> } = {}
): { list: Array<Record<string, unknown> & { chapter: number }>; dup: number; unparsed: number } {
  const seen = new Map<number, Record<string, unknown> & { chapter: number }>()
  let dup = 0
  let unparsed = 0
  for (const row of Array.isArray(rows) ? rows : []) {
    const ch = toChapter(row?.chapter ?? row?.ch ?? row?.n)
    if (ch === null) {
      unparsed += 1
      continue
    }
    if (seen.has(ch)) dup += 1
    seen.set(ch, { ...pick(row), chapter: ch })
  }
  const list = [...seen.values()].sort((a, b) => a.chapter - b.chapter)
  return { list, dup, unparsed }
}

export function missingChapters(chapters: number[], { from = null, to = null, limit = 12 }: { from?: number | null; to?: number | null; limit?: number } = {}): { count: number; sample: number[] } {
  const set = new Set(chapters)
  const lo = from ?? (chapters.length ? Math.min(...chapters) : 0)
  const hi = to ?? (chapters.length ? Math.max(...chapters) : 0)
  const gaps: number[] = []
  for (let c = lo; c <= hi; c++) if (!set.has(c)) gaps.push(c)
  return { count: gaps.length, sample: gaps.slice(0, limit) }
}

export function segmentMeans(values: number[], size = 10): Array<{ from: number; to: number; mean: number; n: number }> {
  const out: Array<{ from: number; to: number; mean: number; n: number }> = []
  for (let i = 0; i < values.length; i += size) {
    const slice = values.slice(i, i + size)
    out.push({ from: i, to: Math.min(i + size, values.length) - 1, mean: round(mean(slice), 3), n: slice.length })
  }
  return out
}

export function ratioOf(labels: string[]): Record<string, { count: number; ratio: number }> {
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  const total = labels.length || 1
  return Object.fromEntries([...counts.entries()].map(([k, v]) => [k, { count: v, ratio: round(v / total, 4) }]))
}
