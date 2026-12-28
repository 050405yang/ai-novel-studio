// 战役六（D175）：统一逐字证据匹配器（clean-room 自写）
// 机制参考：AI-Novel-Writing-Assistant quoteMatch.ts:45-67（AGPL-3.0，仅「容忍空白/外层引号/省略号/全半角标点、不改词」思路，未复制代码）
// 规则：先原文精确匹配；失败后做规范化匹配（去空白、去省略号、全半角标点归一、剥外层引号），
// 返回原文中的 index/length；找不到返回 ok:false（调用方降级/丢弃，不造证据、不抛错）。
export interface QuoteMatchResult {
  ok: boolean
  /** 原文中的起始下标（UTF-16） */
  index?: number
  /** 原文中的长度 */
  length?: number
  /** 规范化后的引文（用于解释/落库展示） */
  normalized?: string
  /** 是否经过规范化容错（非原文精确命中） */
  degraded?: boolean
}

const PUNCT_MAP: Record<string, string> = {
  '，': ',', '。': '.', '！': '!', '？': '?', '：': ':', '；': ';', '、': ',',
  '（': '(', '）': ')', '【': '[', '】': ']', '《': '<', '》': '>', '〈': '<', '〉': '>',
  '“': '"', '”': '"', '‘': "'", '’': "'", '「': '"', '」': '"', '『': '"', '』': '"',
  '－': '-', '–': '-', '—': '-', '～': '~'
}

function normalizeForMatch(text: string): { norm: string; map: number[] } {
  const norm: string[] = []
  const map: number[] = []
  const src = String(text ?? '')
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    if (/\s/.test(ch)) continue
    if (ch === '…' || (ch === '.' && src[i + 1] === '.')) {
      // 省略号整体跳过（... / …… / .. 等）
      while (i + 1 < src.length && (src[i + 1] === '.' || src[i + 1] === '…')) i += 1
      continue
    }
    const mapped = PUNCT_MAP[ch] ?? ch
    for (const c of mapped) {
      norm.push(c)
      map.push(i)
    }
  }
  return { norm: norm.join(''), map }
}

const OUTER_QUOTES = new Set(['"', "'", '“', '”', '‘', '’', '「', '」', '『', '』'])

function stripOuterQuotes(quote: string): string {
  let q = quote.trim()
  while (q.length >= 2 && OUTER_QUOTES.has(q[0]) && OUTER_QUOTES.has(q[q.length - 1])) {
    q = q.slice(1, -1).trim()
  }
  return q
}

function stripOuterEllipsis(quote: string): string {
  return quote.replace(/^…+/, '').replace(/…+$/, '').replace(/^\.{2,}/, '').replace(/\.{2,}$/, '').trim()
}

export function matchQuote(sourceText: string, rawQuote: string, opts: { caseSensitive?: boolean } = {}): QuoteMatchResult {
  const source = String(sourceText ?? '')
  const raw = String(rawQuote ?? '').trim()
  if (!raw) return { ok: false, degraded: false, normalized: '' }
  const exact = source.indexOf(raw)
  if (exact >= 0) return { ok: true, index: exact, length: raw.length, normalized: raw, degraded: false }
  const quote = stripOuterEllipsis(stripOuterQuotes(raw))
  if (!quote) return { ok: false, degraded: true, normalized: '' }
  // 省略号断段：逐段按序匹配，返回首段起点到末段终点的原文区间
  const segs = quote.split(/…+|\.{2,}/).map((s) => stripOuterEllipsis(stripOuterQuotes(s)).trim()).filter(Boolean)
  if (segs.length > 1) {
    let cursor = 0
    let first: QuoteMatchResult | null = null
    let last: QuoteMatchResult | null = null
    for (const seg of segs) {
      const m = matchQuote(source.slice(cursor), seg, opts)
      if (!m.ok || m.index === undefined || m.length === undefined) return { ok: false, degraded: true, normalized: segs.join('') }
      const abs = cursor + m.index
      if (!first) first = { ok: true, index: abs, length: m.length, normalized: m.normalized, degraded: true }
      last = { ok: true, index: abs, length: m.length, normalized: m.normalized, degraded: true }
      cursor = abs + m.length
    }
    if (first && last && last.index !== undefined && last.length !== undefined && first.index !== undefined) {
      return { ok: true, index: first.index, length: last.index + last.length - first.index, normalized: segs.join(''), degraded: true }
    }
  }
  const qNormFull = normalizeForMatch(quote)
  if (!qNormFull.norm) return { ok: false, degraded: true, normalized: '' }
  const sNorm = normalizeForMatch(source)
  const qNorm = opts.caseSensitive === false ? qNormFull.norm.toLowerCase() : qNormFull.norm
  const hay = opts.caseSensitive === false ? sNorm.norm.toLowerCase() : sNorm.norm
  const pos = hay.indexOf(qNorm)
  if (pos < 0) return { ok: false, degraded: true, normalized: qNormFull.norm }
  const startOrig = sNorm.map[pos]
  const endOrig = sNorm.map[pos + qNorm.length - 1] + 1
  return { ok: true, index: startOrig, length: endOrig - startOrig, normalized: qNormFull.norm, degraded: true }
}

/** 段落定位（section_ref）：返回 `para-<n>` 或 `quote@<offset>`，用于 finding 定位展示 */
export function sectionRefFor(sourceText: string, quote: string): string {
  const m = matchQuote(sourceText, quote)
  if (!m.ok || m.index === undefined) return ''
  const before = String(sourceText ?? '').slice(0, m.index)
  const para = before.split(/\n\s*\n/).length
  return `para-${para}@${m.index}`
}
