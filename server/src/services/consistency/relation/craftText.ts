/**
 * consistency/relation/craftText.ts —— 引号提取与对话归属（relation/dialogue 共用底座）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/craft/text.mjs 的
 * extractQuotes / attributeSpeakers / safeSlice。只搬零依赖纯函数。
 */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff]+/g
const QUOTE_CANDIDATE = /[「」『』“”‘’"]/g
const OPEN_CODES = new Set([0x300c, 0x300e, 0x201c, 0x2018])
const CLOSE_OF = new Map<number, number>([[0x300c, 0x300d], [0x300e, 0x300f], [0x201c, 0x201d], [0x2018, 0x2019]])

export function charCount(text: string): number {
  const s = String(text ?? '')
  let n = 0
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    if ((c >= 0x09 && c <= 0x0d) || c === 0x20 || c === 0xa0 || c === 0x3000 || c === 0xfeff) continue
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const c2 = s.charCodeAt(i + 1)
      if (c2 >= 0xdc00 && c2 <= 0xdfff) i += 1
    }
    n += 1
  }
  return n
}

/** 安全切片：两端若落在代理对中间就各让一位。 */
export function safeSlice(text: string, from: number, to: number): string {
  let a = Math.max(0, from)
  let b = Math.min(text.length, to)
  const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff
  if (a > 0 && isLow(text.charCodeAt(a))) a -= 1
  if (b < text.length && isLow(text.charCodeAt(b))) b += 1
  return text.slice(a, b)
}

export interface QuoteSpan {
  from: number
  to: number
  open: string
  close: string
  depth: number
  inner: string
}

/** 引号内容提取（支持嵌套）。 */
export function extractQuotes(text: string): QuoteSpan[] {
  const src = String(text ?? '')
  const out: QuoteSpan[] = []
  const openCode: number[] = []
  const openAt: number[] = []
  QUOTE_CANDIDATE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = QUOTE_CANDIDATE.exec(src)) !== null) {
    const i = m.index
    const code = m[0].charCodeAt(0)
    const depth = openCode.length
    if (code === 0x22) {
      if (depth > 0 && openCode[depth - 1] === 0x22) closeQuote(depth - 1, 0x22, i)
      else { openCode.push(0x22); openAt.push(i) }
      continue
    }
    if (OPEN_CODES.has(code)) { openCode.push(code); openAt.push(i); continue }
    if (depth === 0) continue
    if (openCode[depth - 1] === 0x22 || CLOSE_OF.get(openCode[depth - 1]) !== code) continue
    closeQuote(depth - 1, code, i)
  }
  return out

  function closeQuote(depthIndex: number, _closeCode: number, i: number): void {
    const at = openAt[depthIndex]
    openCode.length = depthIndex
    openAt.length = depthIndex
    if (depthIndex > 0) return
    out.push({ from: at, to: i + 1, open: src[at], close: src[i], depth: 1, inner: safeSlice(src, at + 1, i) })
  }
}

const SPEAK_VERB =
  '(?:说道|问道|答道|喊道|叫道|嚷道|笑道|冷笑道|低声道|轻声道|沉声道|厉声道|喃喃道|'
  + '说|道|问|答|喊|叫|嚷|吼|骂|念|哼|叹|笑|插话|接话|补了一句|开口)'
const PRONOUN_CHARS = new Set(['他', '她', '它', '我', '你', '咱', '俺'])
const NON_NAMES = new Set([
  '接着', '然后', '于是', '这时', '此时', '同时', '只是', '不过', '所以', '因为', '如果',
  '忽然', '突然', '立刻', '马上', '终于', '竟然', '果然', '居然', '还是', '就是', '只是',
  '一边', '一面', '低声', '轻声', '沉声', '厉声', '冷声', '笑着', '怒道', '淡淡', '慢慢',
])
const VERB_RE = new RegExp(SPEAK_VERB, 'g')
const ADVERB_TAIL = [
  '终于', '于是', '这才', '忽然', '突然', '立刻', '马上', '随即', '旋即', '随后',
  '依然', '仍然', '依旧', '果然', '竟然', '居然', '只得', '只好', '干脆', '索性',
  '缓缓', '淡淡', '冷冷', '轻轻', '沉沉', '默默', '低声', '轻声', '沉声', '厉声',
  '笑着', '一面', '一边', '接着', '然后', '同时', '半晌', '片刻',
]
const ADVERB_TAIL_CHAR = new Set(['便', '就', '也', '却', '还', '都', '只', '才', '又', '已', '曾', '正', '仍', '先', '再', '遂', '乃', '忙', '顿'])
const GROUP_WORDS = [
  '众人', '所有人', '大家', '两人', '二人', '三人', '几人', '一众', '群雄', '众人皆',
  '异口同声', '齐声', '同时', '一同', '一起', '同时开口', '一起开口', '全都', '全部', '有人', '旁人', '各自', '彼此', '双方',
]

function stripAdverb(name: string): string {
  let s = name
  for (const tail of ADVERB_TAIL) {
    if (s.length > tail.length && s.endsWith(tail)) { s = s.slice(0, -tail.length); break }
  }
  while (s.length > 2 && ADVERB_TAIL_CHAR.has(s[s.length - 1])) s = s.slice(0, -1)
  return s.length >= 2 ? s : name
}

function cjkBefore(fragment: string, at: number): string {
  let i = at
  let taken = 0
  while (i > 0 && taken < 4 && CJK.test(fragment[i - 1])) { i -= 1; taken += 1 }
  return stripAdverb(fragment.slice(i, at))
}

export interface SpeakerSpan extends QuoteSpan {
  speaker: string | null
  layer: string
  chars: number
}

export interface ParagraphSpan {
  from: number
  to: number
  text: string
  chars: number
  blank: boolean
}

/** 段落切分：空行优先，没有空行时退化为单换行。 */
export function splitParagraphs(text: string): ParagraphSpan[] {
  const src = String(text ?? '')
  const out: ParagraphSpan[] = []
  const blocks = src.split(/(\n\s*\n)/)
  let cursor = 0
  for (let i = 0; i < blocks.length; i += 2) {
    const body = blocks[i] ?? ''
    const gap = blocks[i + 1] ?? ''
    if (body.trim()) {
      const lines = body.split('\n')
      let inner = cursor
      for (const line of lines) {
        if (line.trim()) {
          out.push({ from: inner, to: inner + line.length, text: line, chars: charCount(line), blank: false })
        }
        inner += line.length + 1
      }
    }
    cursor += body.length + gap.length
  }
  return out
}

/** 频繁 n-gram（口头禅/复读）。返回 [{gram,count}] 按 count 降序。 */
export function topGrams(text: string, { n = 3, limit = 8, min = 3 }: { n?: number; limit?: number; min?: number } = {}): Array<{ gram: string; count: number }> {
  const runs = String(text ?? '').match(CJK_RUN) ?? []
  const counts = new Map<string, number>()
  for (const run of runs) {
    const chars = Array.from(run)
    for (let i = 0; i + n <= chars.length; i++) {
      const gram = chars.slice(i, i + n).join('')
      counts.set(gram, (counts.get(gram) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .filter(([, c]) => c >= min)
    .map(([gram, count]) => ({ gram, count }))
    .sort((a, b) => b.count - a.count || (a.gram < b.gram ? -1 : 1))
    .slice(0, limit)
}

export interface AttributeOptions {
  known?: Set<string>
  assumeAlternating?: boolean
}

/** 对话归属（拆书 / 关系共用）：prefix → postfix → pronoun（默认不归属）。 */
export function attributeSpeakers(text: string, quotes: QuoteSpan[], options: AttributeOptions = {}): SpeakerSpan[] {
  const src = String(text ?? '')
  const known = options.known instanceof Set ? options.known : new Set(options.known ?? [])
  const assumeAlternating = options.assumeAlternating === true
  const out: SpeakerSpan[] = []
  let lastNamed: string | null = null
  for (const q of quotes) {
    const beforeRaw = safeSlice(src, Math.max(0, q.from - 40), q.from)
    const cutBefore = Math.max(
      beforeRaw.lastIndexOf('。'), beforeRaw.lastIndexOf('！'), beforeRaw.lastIndexOf('？'),
      beforeRaw.lastIndexOf('!'), beforeRaw.lastIndexOf('?'), beforeRaw.lastIndexOf('…'),
    )
    const before = (cutBefore >= 0 ? beforeRaw.slice(cutBefore + 1) : beforeRaw).replace(/\s+/g, '')
    const afterRaw = safeSlice(src, q.to, q.to + 20)
    const cutAfter = afterRaw.search(/[。！？!?…\n]/)
    const after = (cutAfter >= 0 ? afterRaw.slice(0, cutAfter) : afterRaw).replace(/\s+/g, '')
    let hit = matchName(before, true) ?? matchName(after, false)
    let layer = hit ? (hit.prefix ? 'prefix' : 'postfix') : null
    if (hit && !hit.name) {
      layer = 'pronoun'
      hit = assumeAlternating && lastNamed ? { name: lastNamed, prefix: hit.prefix } : null
      if (hit) layer = 'pronoun-alternating'
    }
    if (hit?.name) { lastNamed = hit.name; known.add(hit.name) }
    out.push({ ...q, speaker: hit?.name ?? null, layer: layer ?? 'unresolved', chars: charCount(q.inner) })
  }
  return out

  function matchName(fragment: string, prefix: boolean): { name: string | null; prefix: boolean; group?: boolean } | null {
    const hits = [...fragment.matchAll(VERB_RE)].map((mm) => ({ at: mm.index ?? 0, len: mm[0].length }))
    if (prefix) {
      for (let k = hits.length - 1; k >= 0; k--) {
        const h = hits[k]
        if (!/^[：:，,\s]*$/.test(fragment.slice(h.at + h.len))) continue
        return judge(cjkBefore(fragment, h.at), prefix)
      }
    } else {
      for (const h of hits) {
        const name = cjkBefore(fragment, h.at)
        if (name.length >= 2 || known.has(name)) return judge(name, prefix)
      }
    }
    const p = prefix
      ? /([他她它我你])(?:们)?(?:[^，。！？\n]{0,4})?(?:说|道|问|答)\s*[：:，,]?\s*$/.exec(fragment)
      : /^[，。]?\s*([他她它我你])(?:们)?(?:[^，。！？\n]{0,4})?(?:说|道|问|答)/.exec(fragment)
    return p && PRONOUN_CHARS.has(p[1]) ? { name: null, prefix } : null
  }

  function judge(name: string, prefix: boolean): { name: string | null; prefix: boolean; group?: boolean } {
    const declaredOrSeen = known.has(name)
    if (name.length < 2 && !declaredOrSeen) return { name: null, prefix }
    if (PRONOUN_CHARS.has(name[0])) return { name: null, prefix }
    if (name.endsWith('地') || NON_NAMES.has(name)) return { name: null, prefix }
    if (GROUP_WORDS.some((w) => name.endsWith(w))) return { name: null, prefix, group: true }
    return { name, prefix }
  }
}
