/**
 * consistency/arc/tension.ts —— 全书张力全景（曲线形状）+ 张力度量。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/arc/tension.mjs
 * 与 modules/craft/deconstruct.mjs 的 measureTension。
 * 只报形状问题：一直不动、没有峰、开场就顶格、收尾掉下去、长坡下滑。
 */
import { charCount, extractQuotes } from '../relation/craftText'
import { splitSentences } from '../parse'
import { alignByChapter, maxRun, mean, round, sampleStdev, segmentMeans, slope, toChapter, toScore } from './series'

const CONFLICT_WORDS = [
  '不', '别', '凭什么', '滚', '杀', '打', '抢', '夺', '威胁', '逼', '骂', '冷笑',
  '刀', '血', '死', '恨', '怒', '吼', '吼叫', '断然', '拒绝', '撕', '砸', '拦',
]

function per100(count: number, chars: number): number {
  if (!chars) return 0
  return (count * 100) / chars
}

/** 一场戏的张力度量（与 craft/deconstruct.mjs 同口径：对话比 0.4 + 冲突词密度 0.35 + 短句比 0.25）。 */
export function measureTension(sceneText: string): { tension: number; dialogueRatio: number; conflictDensity: number; shortRatio: number } {
  const chars = Math.max(1, charCount(sceneText))
  const quotes = extractQuotes(sceneText)
  const quoteChars = quotes.reduce((s, q) => s + charCount(q.inner), 0)
  const sentences = splitSentences(sceneText)
  const short = sentences.filter((s) => s.chars > 0 && s.chars <= 12).length
  const conflict = CONFLICT_WORDS.reduce((n, w) => n + (sceneText.split(w).length - 1), 0)
  const d = Math.min(1, quoteChars / chars / 0.5)
  const c = Math.min(1, per100(conflict, chars) / 3)
  const s = sentences.length ? Math.min(1, short / sentences.length / 0.6) : 0
  return {
    tension: round(0.4 * d + 0.35 * c + 0.25 * s),
    dialogueRatio: round(quoteChars / chars),
    conflictDensity: round(per100(conflict, chars), 2),
    shortRatio: round(sentences.length ? short / sentences.length : 0),
  }
}

const TENSION_DEFAULTS = {
  window: 4,
  flatSpread: 0.08,
  peakFloor: 0.55,
  peakGapMax: 6,
  openingWindow: 3,
  openingHot: 0.78,
  closingWindow: 3,
}

export interface TensionRow {
  chapter?: unknown
  tension?: unknown
  t?: unknown
  score?: unknown
  text?: unknown
}

/** 把一章的张力取出来：给了数字就用数字，给了正文就现场算；都不给返回 null。 */
export function tensionOf(row: TensionRow | undefined): number | null {
  const given = toScore(row?.tension ?? row?.t ?? row?.score)
  if (given !== null) return Math.max(0, Math.min(1, given))
  const text = typeof row?.text === 'string' ? row.text : ''
  if (!text.trim()) return null
  const measured = measureTension(text)
  const value = measured?.tension
  return Number.isFinite(value) ? round(Math.max(0, Math.min(1, value)), 3) : null
}

export interface TensionViolation {
  code: string
  level: 'WARN' | 'INFO'
  detail: string
  span?: [number, number]
  value?: number
  bound?: number
}

export interface TensionResult {
  ok: boolean
  series: Array<{ chapter: number; tension: number }>
  stats?: { n: number; mean: number; sd: number; min: number; max: number; peakChapter: number; troughChapter: number }
  peaks?: Array<{ chapter: number; tension: number }>
  flats?: Array<{ from: number; to: number; spread: number; mean: number }>
  segments?: Array<{ from: number; to: number; mean: number; n: number }>
  lastPeak?: number | null
  peakDue?: number | null
  currentChapter?: number
  missing?: number
  dup?: number
  unparsed?: number
  violations: TensionViolation[]
  config?: typeof TENSION_DEFAULTS
  note?: string
}

export function analyzeTension(input: { chapters?: TensionRow[]; currentChapter?: unknown; options?: Partial<typeof TENSION_DEFAULTS> } = {}): TensionResult {
  const cfg = { ...TENSION_DEFAULTS, ...(input.options ?? {}) }
  const { list, dup, unparsed } = alignByChapter(input.chapters ?? [], { pick: (row) => ({ row }) })
  const series: Array<{ chapter: number; tension: number }> = []
  let missing = 0
  for (const item of list) {
    const row = item.row as TensionRow | undefined
    const t = tensionOf(row)
    if (t === null) { missing += 1; continue }
    series.push({ chapter: item.chapter, tension: t })
  }
  if (!series.length) {
    return { ok: false, series: [], missing, dup, unparsed, violations: [], note: '没有可用的张力数据（需 tension 数值或 text 正文）' }
  }

  const values = series.map((s) => s.tension)
  const chapters = series.map((s) => s.chapter)
  const problems: TensionViolation[] = []
  const stats = {
    n: values.length,
    mean: round(mean(values), 3),
    sd: round(sampleStdev(values), 3),
    min: round(Math.min(...values), 3),
    max: round(Math.max(...values), 3),
    peakChapter: chapters[values.indexOf(Math.max(...values))],
    troughChapter: chapters[values.indexOf(Math.min(...values))],
  }

  const peaks: Array<{ chapter: number; tension: number }> = []
  for (let i = 0; i < values.length; i++) {
    const v = values[i]
    const prev = i > 0 ? values[i - 1] : v
    const next = i < values.length - 1 ? values[i + 1] : v
    const leftStrict = i === 0 ? v > next : v > prev
    const rightStrict = i === values.length - 1 ? v > prev : v > next
    if (v >= cfg.peakFloor && v >= prev && v >= next && (leftStrict || rightStrict)) peaks.push({ chapter: chapters[i], tension: v })
  }
  const mergedPeaks: Array<{ chapter: number; tension: number }> = []
  for (const p of peaks) {
    const last = mergedPeaks[mergedPeaks.length - 1]
    if (last && p.chapter - last.chapter <= 1) {
      if (p.tension > last.tension) mergedPeaks[mergedPeaks.length - 1] = p
    } else mergedPeaks.push(p)
  }

  if (mergedPeaks.length === 0) {
    problems.push({ code: 'NO_PEAK', level: 'WARN', detail: `全书 ${values.length} 章没有一个 ≥${cfg.peakFloor} 的峰（最高 ${stats.max} 在第 ${stats.peakChapter} 章）` })
  } else {
    let prevPeak = mergedPeaks[0].chapter
    for (const p of mergedPeaks.slice(1)) {
      const gap = p.chapter - prevPeak
      if (gap > cfg.peakGapMax) {
        problems.push({ code: 'PEAK_GAP', level: 'WARN', detail: `第 ${prevPeak} 章到第 ${p.chapter} 章之间有 ${gap} 章没有峰（限 ${cfg.peakGapMax} 章）`, span: [prevPeak + 1, p.chapter - 1], value: gap, bound: cfg.peakGapMax })
      }
      prevPeak = p.chapter
    }
    const tail = (chapters[chapters.length - 1] ?? 0) - prevPeak
    if (tail > cfg.peakGapMax) {
      problems.push({ code: 'PEAK_GAP_TAIL', level: 'WARN', detail: `最后一个峰在第 ${prevPeak} 章，之后已 ${tail} 章没有峰`, span: [prevPeak + 1, chapters[chapters.length - 1]], value: tail, bound: cfg.peakGapMax })
    }
  }

  const rawFlats: number[] = []
  for (let i = 0; i + cfg.window <= values.length; i++) {
    const win = values.slice(i, i + cfg.window)
    const spread = Math.max(...win) - Math.min(...win)
    if (spread <= cfg.flatSpread) rawFlats.push(i)
  }
  const flats: Array<{ from: number; to: number; spread: number; mean: number }> = []
  for (const i of rawFlats) {
    const from = chapters[i]
    const to = chapters[i + cfg.window - 1]
    const last = flats[flats.length - 1]
    if (last && from <= last.to) last.to = Math.max(last.to, to)
    else flats.push({ from, to, spread: 0, mean: 0 })
  }
  for (const f of flats) {
    const win = series.filter((s) => s.chapter >= f.from && s.chapter <= f.to).map((s) => s.tension)
    f.spread = round(Math.max(...win) - Math.min(...win), 3)
    f.mean = round(mean(win), 3)
  }
  for (const f of flats.slice(0, 4)) {
    problems.push({ code: 'FLAT', level: 'WARN', detail: `第 ${f.from}–${f.to} 章张力几乎不动（极差 ${f.spread}，均值 ${f.mean}）——连续多章同一强度，读者会走神`, span: [f.from, f.to], value: f.spread })
  }

  const head = values.slice(0, cfg.openingWindow)
  if (head.length >= 2 && mean(head) >= cfg.openingHot) {
    problems.push({ code: 'OPENING_HOT', level: 'INFO', detail: `前 ${head.length} 章均值 ${round(mean(head), 3)}，一上来就顶格——后面很难再升，建议开篇压一档`, value: round(mean(head), 3), bound: cfg.openingHot })
  }
  const tailVals = values.slice(-cfg.closingWindow)
  if (tailVals.length >= 2 && mean(tailVals) < mean(values) - 0.1) {
    problems.push({ code: 'ENDING_FLAT', level: 'INFO', detail: `最后 ${tailVals.length} 章均值 ${round(mean(tailVals), 3)}，比全书均值 ${stats.mean} 低 ${round(stats.mean - mean(tailVals), 3)}——收尾泄气`, value: round(mean(tailVals), 3), bound: stats.mean })
  }
  const tailCount = Math.max(5, Math.round(values.length * 0.3))
  const tailSlope = slope(values.slice(-tailCount))
  if (tailSlope < -0.01) {
    problems.push({ code: 'DECLINING', level: 'WARN', detail: `最近 ${tailCount} 章整体下滑（每章 ${round(tailSlope, 4)}）——长坡下滑比突然掉下去更难察觉`, value: round(tailSlope, 4) })
  }

  const lastPeak = mergedPeaks.length ? mergedPeaks[mergedPeaks.length - 1].chapter : null
  const current = toChapter(input.currentChapter) ?? (chapters[chapters.length - 1] ?? 0)
  const peakDue = lastPeak === null ? current : lastPeak + cfg.peakGapMax

  return {
    ok: true, series, stats, peaks: mergedPeaks, flats,
    segments: segmentMeans(values, 10),
    lastPeak, peakDue, currentChapter: current,
    missing, dup, unparsed, violations: problems, config: cfg,
  }
}

export function summarizeTension(t: TensionResult): string {
  if (!t.ok) return `张力全景：${t.note}`
  const stats = t.stats!
  const lines = [
    `张力全景（${stats.n} 章）：均 ${stats.mean}｜最高 ${stats.max}@第${stats.peakChapter}章｜最低 ${stats.min}@第${stats.troughChapter}章` +
      (t.peaks!.length ? '' : '（曲线没有起伏）'),
    `分段均值：${t.segments!.map((s) => `${s.from + 1}-${s.to + 1}ch ${s.mean}`).join(' | ')}`,
    `峰位置：${t.peaks!.map((p) => `第${p.chapter}章 ${p.tension}`).join('、') || '无'}` +
      (t.peaks!.length && t.peakDue ? `（下次该起峰不晚于第 ${t.peakDue} 章）` : ''),
  ]
  if (t.missing) lines.push(`缺测 ${t.missing} 章（未给 tension 也没给 text）`)
  lines.push(...t.violations.map((v) => `  [${v.level}] ${v.detail}`))
  return lines.join('\n')
}

export { maxRun }
