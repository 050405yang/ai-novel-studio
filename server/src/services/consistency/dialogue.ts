/**
 * consistency/dialogue.ts —— 对话工程组合层：切分 → 归属 → 轮次 → 指纹 → 病理 → 判定。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/dialogue/analyze.mjs。
 * 判定合取纪律：三类以上不同毛病同时出现才算 high；两类 watch；一类 note；
 * 只有统计性提示 → single。同一种毛病出现一百次也只算一类。
 */
import { attributeDialogue, segmentDialogue, type Utterance } from './dialogue/turns'
import { analyzeVoices, summarizeVoices, type VoicesResult } from './dialogue/voices'
import { scanDialogue, formatHit, type MannerHit } from './dialogue/manner'

const LEVEL_TEXT: Record<string, string> = {
  high: 'high —— 三类以上不同毛病同时出现，先修',
  watch: 'watch —— 两类同时出现，值得改',
  note: 'note —— 只有一类，可能是风格选择',
  single: 'single —— 只测到统计性提示，不足以上升',
  clean: 'clean —— 没有测到问题',
  none: 'none —— 没有可分析的引语',
}

export interface DialogueChapterInput {
  number?: number
  index?: number
  text?: string
  body?: string
  content?: string
}

export interface DialogueHitAgg {
  kind: string
  label: string
  level: string
  count: number
  chapters: number[]
  detail: string
  firstChapter: number
  evidence: Array<{ text: string; chapter: number }>
}

export interface DialogueSummary {
  quotes: number
  utterances: number
  turns: number
  resolved: number
  group: number
  unresolved: number
  resolvedRatio: number
  dialogueChars: number
  narrationChars: number
  dialogueRatio: number
  avgUtteranceChars: number
}

export interface DialogueResult {
  ok: boolean
  mode: string
  level: string
  levelText: string
  chapters: number
  summary: DialogueSummary
  hits: DialogueHitAgg[]
  perChapter: Array<{ number: number; stats: unknown; hits: MannerHit[] }>
  voices: VoicesResult | null
  undeclared: string[]
  report: string
}

const rank = (lvl: string): number => (lvl === 'high' ? 2 : lvl === 'watch' ? 1 : 0)

export function analyzeDialogue(args: {
  chapters?: DialogueChapterInput[]
  characters?: string[]
  mode?: string
  maxReport?: number
  maxQuoteChars?: number
  runLines?: number
  flatAvg?: number
  minLines?: number
  swapWarn?: number
  minBorrow?: number
} = {}): DialogueResult {
  const chapters = (Array.isArray(args.chapters) ? args.chapters : []).filter((c) => c && typeof c === 'object')
  const roster = Array.isArray(args.characters) ? args.characters.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []
  const mode = ['turns', 'voices', 'manner', 'all'].includes(args.mode ?? '') ? (args.mode as string) : 'all'
  const opts = {
    maxQuoteChars: args.maxQuoteChars, runLines: args.runLines, flatAvg: args.flatAvg,
    minLines: args.minLines, swapWarn: args.swapWarn, minBorrow: args.minBorrow, maxEvidence: 3,
  }
  const wantHits = mode === 'manner' || mode === 'all'
  const wantVoices = mode === 'voices' || mode === 'all'

  const perChapter: DialogueResult['perChapter'] = []
  const allUtterances: Utterance[] = []
  const kindMap = new Map<string, DialogueHitAgg>()
  let quotesTotal = 0
  let resolvedTotal = 0
  let groupTotal = 0
  const undeclared = new Set<string>()
  let dialogueChars = 0
  let narrationChars = 0
  let turnsTotal = 0

  for (const ch of chapters) {
    const text = typeof ch.text === 'string' ? ch.text : typeof ch.body === 'string' ? ch.body : typeof ch.content === 'string' ? ch.content : ''
    const number = ch.number ?? ch.index ?? perChapter.length + 1
    if (!text.trim()) continue
    const units = segmentDialogue(text)
    const d = attributeDialogue(text, units, { known: roster, minBorrow: args.minBorrow })
    quotesTotal += d.stats.quotes
    resolvedTotal += d.stats.resolved
    groupTotal += d.stats.group
    dialogueChars += d.stats.dialogueChars
    narrationChars += d.stats.narrationChars
    turnsTotal += d.stats.turns
    for (const q of d.utterances) {
      allUtterances.push({ ...q, chapter: number })
      if (q.undeclared && q.speaker) undeclared.add(q.speaker)
    }
    const hits = scanDialogue(d, opts)
    for (const h of hits) {
      const rec = kindMap.get(h.kind) ?? { kind: h.kind, label: h.label, level: h.level, count: 0, chapters: [], detail: h.detail, firstChapter: number, evidence: [] }
      rec.count += h.count
      rec.chapters.push(number)
      if (rank(h.level) > rank(rec.level)) rec.level = h.level
      for (const e of h.evidence) if (rec.evidence.length < 3) rec.evidence.push({ ...e, chapter: number })
      kindMap.set(h.kind, rec)
    }
    perChapter.push({ number, stats: d.stats, hits })
  }

  const hits = [...kindMap.values()].sort((a, b) => rank(b.level) - rank(a.level) || b.count - a.count)
  const over = hits.filter((h) => h.level === 'high' || h.level === 'watch')
  const level = quotesTotal === 0 ? 'none'
    : over.length >= 3 ? 'high'
      : over.length === 2 ? 'watch'
        : over.length === 1 ? 'note'
          : hits.length ? 'single' : 'clean'

  const voices = wantVoices ? analyzeVoices(allUtterances, { minLines: args.minLines, swapWarn: args.swapWarn }) : null
  const result: DialogueResult = {
    ok: true,
    mode,
    level,
    levelText: LEVEL_TEXT[level],
    chapters: perChapter.length,
    summary: {
      quotes: quotesTotal,
      utterances: allUtterances.length,
      turns: turnsTotal,
      resolved: resolvedTotal,
      group: groupTotal,
      unresolved: quotesTotal - resolvedTotal - groupTotal,
      resolvedRatio: quotesTotal ? resolvedTotal / quotesTotal : 0,
      dialogueChars,
      narrationChars,
      dialogueRatio: dialogueChars + narrationChars ? dialogueChars / (dialogueChars + narrationChars) : 0,
      avgUtteranceChars: allUtterances.length ? dialogueChars / allUtterances.length : 0,
    },
    hits: wantHits ? hits : [],
    perChapter: wantHits ? perChapter : [],
    voices,
    undeclared: [...undeclared],
    report: '',
  }
  result.report = buildReport(result)
  return result
}

function buildReport(r: DialogueResult): string {
  const s = r.summary
  const rows = [`对话体检（${r.chapters} 章）`, `判定：${r.levelText}`, '']
  if (r.level === 'none') {
    rows.push(
      '没有抽到任何引语。三种可能，按可能性排：',
      '  1. 全书采用**无引号排版**（直接叙述式对话）——本工具只认带引号的台词，这是真实局限，不是 bug；',
      '  2. 引号用了不常见的字符（如 ‹› «»）；',
      '  3. 文本没有正确读入（chapters 的 text 为空时会静默跳过空章）。',
    )
    return rows.join('\n')
  }
  rows.push(
    `规模：引语 ${s.quotes} 条 → 合并后台词 ${s.utterances} 条｜对话 ${s.dialogueChars} 字，占全文 ${(s.dialogueRatio * 100).toFixed(1)}%｜轮次 ${s.turns}（平均 ${(s.utterances / Math.max(1, s.turns)).toFixed(2)} 条/轮）`,
    `归属：已定 ${s.resolved}（${(s.resolvedRatio * 100).toFixed(0)}%）｜群体 ${s.group}｜未定 ${s.unresolved}\u3000\u3000**口径：可归属率，不是准确率**（没有人工 gold，准确率无从计算）`,
  )
  if (r.undeclared.length) {
    rows.push(`未在花名册里出现的说话人（可能是新角色或别名，未合并）：${r.undeclared.slice(0, 12).join('、')}`)
  }
  rows.push('')
  if (r.mode !== 'turns' && r.mode !== 'voices' && r.hits.length) {
    rows.push(`命中 ${r.hits.length} 类：`)
    for (const h of r.hits.slice(0, 12)) {
      const many = h.chapters.length > 1
      rows.push(`  [${h.level === 'watch' || h.level === 'high' ? '注' : '记'}] ${h.label}（${h.count} 处，第 ${h.chapters.slice(0, 4).join('/')} 章）`)
      rows.push(`      ${many ? `首章（第 ${h.chapters[0]} 章）情形：` : ''}${h.detail}`)
      if (many) rows.push(`      全书合计 ${h.count} 处、涉及 ${h.chapters.length} 章。`)
      for (const e of h.evidence.slice(0, 2)) rows.push(`      例（第 ${e.chapter} 章）：「${e.text}」`)
    }
  } else if (r.mode !== 'turns' && r.mode !== 'voices') {
    rows.push('没有命中任何对白病理。')
  }
  if (r.voices) {
    rows.push('')
    rows.push(summarizeVoices(r.voices))
  }
  if (r.mode === 'manner' || r.mode === 'all') {
    const worst = r.perChapter.filter((c) => c.hits.length).sort((a, b) => rank(b.hits[0].level) - rank(a.hits[0].level))
    if (worst.length > 1) {
      rows.push('', '逐章最重一条：')
      for (const c of worst.slice(0, 6)) rows.push(`  第 ${c.number} 章｜${formatHit(c.hits[0])}`)
    }
  }
  rows.push('', '说明：单指标不定罪；同一种毛病出现多次仍只算一类。别名未归并，同一角色的不同称呼会各算一份台词指纹。')
  return rows.join('\n')
}
