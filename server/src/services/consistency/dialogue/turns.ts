/**
 * consistency/dialogue/turns.ts —— 引语切分 / 说话人归属 / 对话轮次。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/dialogue/turns.mjs。
 * 出处：rubenwalther/dialogue-attribution（MIT）的结构（段首重开 / 同段借用 / 只看同段）；
 * 中文的插入式标签合并与动作 beat 为本项目自研。
 * 纪律：代词层不猜；报的是「可归属率」不是「准确率」。
 */
import { attributeSpeakers, charCount, splitParagraphs } from '../relation/craftText'

const OPEN_TO_CLOSE = new Map<number, number>([
  [0x300c, 0x300d],
  [0x300e, 0x300f],
  [0x201c, 0x201d],
  [0x2018, 0x2019],
])
const QUOTE_CH = /[「」『』“”‘’"]/g
const ASCII_QUOTE = 0x22

const GROUP_TAG = /(众人|所有人|大家|两人|二人|三人|几人|一众|群雄|异口同声|齐声|全都|全部)/
const SPEAK_TAG = /(说道|问道|答道|喊道|叫道|笑道|叹道|应道|喝道|开口|说|道|问|答|喊|叫|嚷|吼)/
const ACTION_TAG = [
  '点头', '摇头', '颔首', '沉吟', '苦笑', '冷笑', '冷哼', '皱眉', '挑眉', '嗤笑',
  '拱手', '抱拳', '叹气', '抿嘴', '勾唇', '垂眼', '抬眼', '低头', '抬头', '转身', '沉默了', '笑了',
]
const TAIL_CHAR = new Set(['也', '便', '却', '才', '就', '又', '都', '还', '只', '已', '仍', '忙', '遂', '顿', '正', '先', '再'])
const QUOTE_LABEL_BEFORE = 20
const QUOTE_LABEL_AFTER = 16

export interface DialogueUnit {
  kind: 'narration' | 'quote'
  from: number
  to: number
  closed: boolean
  para: number
  text: string
  inner: string
  chars: number
}

export interface AttribQuotation extends DialogueUnit {
  speaker: string | null
  layer: string
  group: boolean
  undeclared: boolean
}

export interface Utterance extends AttribQuotation {
  parts: number
  chapter?: number
}

export interface DialogueTurn {
  speaker: string | null
  lines: number
  chars: number
  texts: string[]
}

export interface DialogueStats {
  quotes: number
  utterances: number
  turns: number
  resolved: number
  group: number
  unresolved: number
  resolvedRatio: number
  byLayer: Record<string, number>
  speakers: Array<{ name: string; lines: number }>
  dialogueChars: number
  narrationChars: number
  dialogueRatio: number
  avgUtteranceChars: number
  avgTurnLines: number
  soloTurns: number
}

const isCjk = (ch: string): boolean => /[\u4e00-\u9fff]/.test(ch)

function actionName(fragment: string): string | null {
  let best = -1
  for (const w of ACTION_TAG) {
    const i = fragment.indexOf(w)
    if (i >= 0 && (best < 0 || i < best)) best = i
  }
  if (best < 0) return null
  let i = best
  let taken = 0
  while (i > 0 && taken < 3 && isCjk(fragment[i - 1])) { i -= 1; taken += 1 }
  let name = fragment.slice(i, best)
  while (name.length > 2 && TAIL_CHAR.has(name[name.length - 1])) name = name.slice(0, -1)
  if (name.length < 2) return null
  if ('他她它我你咱俺'.includes(name[0])) return null
  if (GROUP_TAG.test(name)) return null
  return name
}

function closeOf(code: number): number {
  return OPEN_TO_CLOSE.get(code) ?? 0
}

function startsParagraph(src: string, at: number): boolean {
  for (let i = at - 1; i >= 0; i -= 1) {
    const c = src.charCodeAt(i)
    if (c === 0x20 || c === 0x09 || c === 0x3000 || c === 0x0d) continue
    return c === 0x0a
  }
  return true
}

function paragraphOf(starts: number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  let ans = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (starts[mid] <= offset) { ans = mid; lo = mid + 1 } else hi = mid - 1
  }
  return ans
}

function splitNarration(starts: number[], from: number, to: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let cursor = from
  for (const s of starts) {
    if (s <= cursor) continue
    if (s >= to) break
    out.push([cursor, s])
    cursor = s
  }
  if (cursor < to) out.push([cursor, to])
  return out
}

/** 全文切成交替的 narration / quote 单元，覆盖整段文本、不丢内容。 */
export function segmentDialogue(text: string): DialogueUnit[] {
  const src = String(text ?? '').replace(/\r\n/g, '\n')
  const starts = splitParagraphs(src).map((p) => p.from)
  const raw: Array<{ kind: 'narration' | 'quote'; from: number; to: number; closed?: boolean }> = []
  QUOTE_CH.lastIndex = 0
  let closing = 0
  let openAt = -1
  let depth = 0
  let spanFrom = 0
  let m: RegExpExecArray | null
  while ((m = QUOTE_CH.exec(src)) !== null) {
    const at = m.index
    const code = m[0].charCodeAt(0)
    if (!closing) {
      if (at > spanFrom) raw.push({ kind: 'narration', from: spanFrom, to: at })
      closing = code === ASCII_QUOTE ? ASCII_QUOTE : closeOf(code)
      openAt = at
      depth = 1
      spanFrom = at
      continue
    }
    if (code === ASCII_QUOTE && closing === ASCII_QUOTE) {
      raw.push({ kind: 'quote', from: openAt, to: at + 1, closed: true })
      closing = 0; openAt = -1; depth = 0; spanFrom = at + 1
      continue
    }
    if (code === closing) {
      depth -= 1
      if (depth === 0) {
        raw.push({ kind: 'quote', from: openAt, to: at + 1, closed: true })
        closing = 0; openAt = -1; spanFrom = at + 1
      }
      continue
    }
    if (closing !== ASCII_QUOTE && closeOf(code)) {
      if (startsParagraph(src, at)) {
        raw.push({ kind: 'quote', from: openAt, to: at, closed: false })
        openAt = at; closing = closeOf(code); depth = 1; spanFrom = at
      } else {
        depth += 1
      }
    }
  }
  if (openAt >= 0) raw.push({ kind: 'quote', from: openAt, to: src.length, closed: false })
  else if (spanFrom < src.length) raw.push({ kind: 'narration', from: spanFrom, to: src.length })

  const units: DialogueUnit[] = []
  for (const r of raw) {
    const pieces: Array<[number, number]> = r.kind === 'quote' ? [[r.from, r.to]] : splitNarration(starts, r.from, r.to)
    for (const [a, b] of pieces) {
      const body = src.slice(a, b)
      if (!body.trim()) continue
      const lead = body.length - body.replace(/^\s+/, '').length
      const from = a + lead
      const isQuote = r.kind === 'quote'
      const innerFrom = isQuote ? from + 1 : from
      const innerTo = isQuote ? b - (r.closed ? 1 : 0) : b
      const inner = src.slice(innerFrom, Math.max(innerFrom, innerTo))
      units.push({
        kind: r.kind,
        from,
        to: b,
        closed: isQuote ? !!r.closed : true,
        para: paragraphOf(starts, from),
        text: body.trim(),
        inner: isQuote ? inner : body.trim(),
        chars: charCount(isQuote ? inner : body),
      })
    }
  }
  return units
}

/** 同段窗口：先按段落截，再做正则判断。 */
function sameLineWindow(text: string, from: number, to: number): { before: string; after: string } {
  const beforeRaw = text.slice(Math.max(0, from - QUOTE_LABEL_BEFORE), from)
  const afterRaw = text.slice(to, Math.min(text.length, to + QUOTE_LABEL_AFTER))
  const nlB = beforeRaw.lastIndexOf('\n')
  const nlA = afterRaw.indexOf('\n')
  return {
    before: nlB >= 0 ? beforeRaw.slice(nlB + 1) : beforeRaw,
    after: nlA >= 0 ? afterRaw.slice(0, nlA) : afterRaw,
  }
}

export interface AttributeDialogueResult {
  units: DialogueUnit[]
  quotes: AttribQuotation[]
  utterances: Utterance[]
  turns: DialogueTurn[]
  stats: DialogueStats
}

/** 归属：先让 craft attributeSpeakers 出 prefix/postfix/pronoun，再补群体/跨段续说/动作 beat/同段借用。 */
export function attributeDialogue(src: string, units: DialogueUnit[], opts: { known?: Set<string> | string[]; minBorrow?: number } = {}): AttributeDialogueResult {
  const text = String(src ?? '')
  const roster = opts.known instanceof Set ? new Set(opts.known) : new Set(Array.isArray(opts.known) ? opts.known : [])
  const declared = new Set(roster)
  const minBorrow = Number(opts.minBorrow) >= 0 ? Number(opts.minBorrow) : 0
  const quoteRefs = units.filter((u) => u.kind === 'quote')

  if (!quoteRefs.length) return emptyResult(units, text)

  const attributed = attributeSpeakers(text, quoteRefs.map((q) => ({ from: q.from, to: q.to, inner: q.inner, open: '「', close: '」', depth: 1 })), { known: roster })
  const meta = new Map<number, { speaker: string | null; layer: string; group?: boolean; undeclared?: boolean }>()
  for (let i = 0; i < quoteRefs.length; i += 1) {
    const a = attributed[i]
    meta.set(quoteRefs[i].from, { speaker: a.speaker, layer: a.layer })
  }

  // ① 群体优先
  for (const u of quoteRefs) {
    const a = meta.get(u.from)!
    const w = sameLineWindow(text, u.from, u.to)
    const win = `${w.before}\n${w.after}`
    if (GROUP_TAG.test(win) && SPEAK_TAG.test(win)) {
      a.speaker = '群体'
      a.layer = 'group'
      a.group = true
    }
  }

  // ①b 动作 beat
  for (const u of quoteRefs) {
    const a = meta.get(u.from)!
    if (a.speaker) continue
    const w = sameLineWindow(text, u.from, u.to)
    const name = actionName(w.after) ?? actionName(w.before)
    if (name) {
      a.speaker = name
      a.layer = 'action'
      roster.add(name)
    }
  }

  // ② 跨段续说
  let prev: DialogueUnit | null = null
  for (const u of quoteRefs) {
    const a = meta.get(u.from)!
    if (!a.speaker && prev && prev.closed === false && /^\s*$/.test(text.slice(prev.to, u.from))) {
      const pa = meta.get(prev.from)
      if (pa?.speaker) { a.speaker = pa.speaker; a.layer = 'inherit' }
    }
    prev = u
  }

  // ③ 同段借用
  for (let pass = 0; pass <= (minBorrow > 0 ? minBorrow : 2); pass += 1) {
    let changed = false
    for (const u of quoteRefs) {
      const a = meta.get(u.from)!
      if (a.speaker) continue
      let best: typeof a | null = null
      let bestGap = Infinity
      for (const v of quoteRefs) {
        if (v.para !== u.para || v.from === u.from) continue
        const va = meta.get(v.from)
        if (!va?.speaker || va.speaker === '群体') continue
        const gap = Math.abs(v.from - u.from)
        if (gap < bestGap) { bestGap = gap; best = va }
      }
      if (best) { a.speaker = best.speaker; a.layer = 'borrow'; changed = true }
    }
    if (!changed) break
  }

  // ④ 花名册外名字只打标不改归属
  for (const u of quoteRefs) {
    const a = meta.get(u.from)!
    if (a.speaker && a.speaker !== '群体' && declared.size && !declared.has(a.speaker)) a.undeclared = true
  }

  const quotes: AttribQuotation[] = quoteRefs.map((u) => {
    const a = meta.get(u.from)!
    return { ...u, speaker: a?.speaker ?? null, layer: a?.layer ?? 'unresolved', group: a?.group === true, undeclared: a?.undeclared === true }
  })

  // ⑤ 插入式标签合并
  const utterances: Utterance[] = []
  for (const q of quotes) {
    const last = utterances[utterances.length - 1]
    if (last && q.speaker && last.speaker === q.speaker && q.layer === 'prefix') {
      const gap = text.slice(last.to, q.from)
      if (gap.length <= 30 && !/[。！？!?…]/.test(gap)) {
        last.inner += q.inner
        last.text = last.inner
        last.to = q.to
        last.chars += q.chars
        last.parts = (last.parts ?? 1) + 1
        continue
      }
    }
    utterances.push({ ...q, parts: 1 })
  }

  const turns = buildTurns(utterances)
  const stats = summarize(units, quotes, utterances, turns)
  return { units, quotes, utterances, turns, stats }
}

/** 连续同一说话人 → 一个对话轮次。 */
export function buildTurns(utterances: Utterance[]): DialogueTurn[] {
  const turns: DialogueTurn[] = []
  for (const u of utterances) {
    const last = turns[turns.length - 1]
    if (last && u.speaker && last.speaker === u.speaker) {
      last.lines += 1
      last.chars += u.chars
      last.texts.push(u.inner)
      continue
    }
    turns.push({ speaker: u.speaker, lines: 1, chars: u.chars, texts: [u.inner] })
  }
  return turns
}

function summarize(units: DialogueUnit[], quotes: AttribQuotation[], utterances: Utterance[], turns: DialogueTurn[]): DialogueStats {
  const dialogueChars = quotes.reduce((n, q) => n + q.chars, 0)
  const narrationChars = units.filter((u) => u.kind === 'narration').reduce((n, u) => n + u.chars, 0)
  const resolved = quotes.filter((q) => q.speaker && q.speaker !== '群体').length
  const group = quotes.filter((q) => q.speaker === '群体').length
  const byLayer: Record<string, number> = {}
  for (const q of quotes) byLayer[q.layer] = (byLayer[q.layer] ?? 0) + 1
  const speakers = new Map<string, number>()
  for (const q of utterances) {
    if (!q.speaker) continue
    speakers.set(q.speaker, (speakers.get(q.speaker) ?? 0) + 1)
  }
  const soloRuns = turns.filter((t) => t.lines >= 2).length
  return {
    quotes: quotes.length,
    utterances: utterances.length,
    turns: turns.length,
    resolved,
    group,
    unresolved: quotes.length - resolved - group,
    resolvedRatio: quotes.length ? resolved / quotes.length : 0,
    byLayer,
    speakers: [...speakers.entries()].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines),
    dialogueChars,
    narrationChars,
    dialogueRatio: dialogueChars + narrationChars ? dialogueChars / (dialogueChars + narrationChars) : 0,
    avgUtteranceChars: utterances.length ? dialogueChars / utterances.length : 0,
    avgTurnLines: turns.length ? utterances.length / turns.length : 0,
    soloTurns: soloRuns,
  }
}

function emptyResult(units: DialogueUnit[], text: string): AttributeDialogueResult {
  return {
    units,
    quotes: [],
    utterances: [],
    turns: [],
    stats: {
      quotes: 0, utterances: 0, turns: 0, resolved: 0, group: 0, unresolved: 0,
      resolvedRatio: 0, byLayer: {}, speakers: [],
      dialogueChars: 0, narrationChars: charCount(text), dialogueRatio: 0,
      avgUtteranceChars: 0, avgTurnLines: 0, soloTurns: 0,
    },
  }
}
