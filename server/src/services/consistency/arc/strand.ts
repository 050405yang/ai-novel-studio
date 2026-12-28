/**
 * consistency/arc/strand.ts —— 三线交织（线束平衡）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/arc/strand.mjs。
 */
import { compareChinese } from '../../../utils/compareChinese'
import { alignByChapter, maxRun, ratioOf, round, toChapter } from './series'

const ALIASES = new Map<string, string>([
  ['主线', '主线'], ['quest', '主线'], ['main', '主线'], ['主线剧情', '主线'], ['主线线', '主线'],
  ['战斗', '主线'], ['任务', '主线'], ['升级', '主线'], ['推进', '主线'],
  ['感情', '感情'], ['fire', '感情'], ['romance', '感情'], ['情感', '感情'], ['感情线', '感情'],
  ['恋爱', '感情'], ['人际', '感情'], ['互动', '感情'],
  ['世界观', '世界观'], ['constellation', '世界观'], ['world', '世界观'], ['设定', '世界观'],
  ['背景', '世界观'], ['势力', '世界观'], ['世界观展开', '世界观'], ['考据', '世界观'],
  ['支线', '支线'], ['subplot', '支线'], ['sub', '支线'], ['副本', '支线'],
  ['番外', '番外'], ['side', '番外'],
])

const STRANDS = ['主线', '感情', '世界观', '支线', '番外']

export const STRAND_DEFAULTS = {
  targets: {
    主线: [0.55, 0.65],
    感情: [0.20, 0.30],
    世界观: [0.10, 0.20],
  },
  limits: {
    主线: { maxRun: 5 },
    感情: { maxGap: 10 },
    世界观: { maxGap: 15 },
  } as Record<string, { maxRun?: number; maxGap?: number }>,
}

const lineLabel = (s: string): string => (s.endsWith('线') ? s : `${s}线`)

export function normalizeStrand(raw: unknown): string | null {
  const text = String(raw ?? '').trim()
  if (!text) return null
  const key = text.toLowerCase()
  return ALIASES.get(text) ?? ALIASES.get(key) ?? null
}

export interface StrandInputRow {
  chapter?: unknown
  strand?: unknown
  dominant?: unknown
  line?: unknown
}

export interface StrandViolation {
  code: string
  strand?: string
  level: 'BLOCK' | 'WARN' | 'INFO'
  detail: string
  value: number
  bound?: number
  chapters?: number[]
}

export interface StrandPer {
  count: number
  ratio: number
  maxRun: number
  maxRunAt: [number, number] | null
  maxGap: number
  maxGapAt: [number, number] | null
  tailGap: number
  lastAt: number | null
}

export interface StrandResult {
  ok: boolean
  total: number
  span: [number, number] | null
  currentChapter: number
  ratios: Record<string, { count: number; ratio: number }>
  per: Record<string, StrandPer>
  starvation: Array<{ strand: string; ratio: number; deficit: number; score: number }>
  alternation: number
  dup: number
  unparsed: number
  unlabeled: number
  violations: StrandViolation[]
}

export function analyzeStrands(input: { chapters?: StrandInputRow[]; targets?: Record<string, [number, number]>; limits?: Record<string, { maxRun?: number; maxGap?: number }>; currentChapter?: unknown } = {}): StrandResult {
  const { list, dup, unparsed } = alignByChapter(input.chapters ?? [], {
    pick: (row) => ({ strand: normalizeStrand(row.strand ?? row.dominant ?? row.line), raw: row.strand ?? row.dominant ?? row.line }),
  })
  const targets = { ...STRAND_DEFAULTS.targets, ...(input.targets ?? {}) }
  const limits = { ...STRAND_DEFAULTS.limits, ...(input.limits ?? {}) }

  const labeled = list.filter((r) => r.strand) as Array<Record<string, unknown> & { chapter: number; strand: string }>
  const unknownLabels = list.filter((r) => !r.strand)
  const chapters = labeled.map((r) => r.chapter)
  const lastChapter = list.length ? list[list.length - 1].chapter : 0
  const current = toChapter(input.currentChapter) ?? lastChapter

  const ratios = ratioOf(labeled.map((r) => r.strand))
  const violations: StrandViolation[] = []

  for (const [strand, [lo, hi]] of Object.entries(targets)) {
    const ratio = ratios[strand]?.ratio ?? 0
    if (!labeled.length) break
    if (ratio < lo) {
      violations.push({ code: 'STRAND_LOW', strand, level: 'WARN', detail: `${lineLabel(strand)}占比 ${(ratio * 100).toFixed(1)}% 低于目标下限 ${(lo * 100).toFixed(0)}%`, value: ratio, bound: lo })
    } else if (ratio > hi) {
      violations.push({ code: 'STRAND_HIGH', strand, level: 'WARN', detail: `${lineLabel(strand)}占比 ${(ratio * 100).toFixed(1)}% 高于目标上限 ${(hi * 100).toFixed(0)}%`, value: ratio, bound: hi })
    }
  }

  const per: Record<string, StrandPer> = {}
  for (const strand of STRANDS) {
    const marks = labeled.map((r) => r.strand === strand)
    const run = maxRun(marks)
    let maxGap = 0
    let maxGapAt: [number, number] | null = null
    let prev: number | null = null
    for (const ch of labeled.filter((r) => r.strand === strand).map((r) => r.chapter)) {
      if (prev !== null && ch - prev - 1 > maxGap) {
        maxGap = ch - prev - 1
        maxGapAt = [prev + 1, ch - 1]
      }
      prev = ch
    }
    const tail = prev === null ? (labeled.length ? current : 0) : (current > prev ? current - prev : 0)
    if (prev === null && labeled.length) {
      maxGap = current
      maxGapAt = [1, current]
    }
    const lim = limits[strand] ?? {}
    per[strand] = {
      count: ratios[strand]?.count ?? 0,
      ratio: ratios[strand]?.ratio ?? 0,
      maxRun: run.len,
      maxRunAt: run.len ? [labeled[run.from]?.chapter, labeled[run.to]?.chapter] : null,
      maxGap,
      maxGapAt,
      tailGap: tail,
      lastAt: prev,
    }
    if (lim.maxRun && run.len > lim.maxRun) {
      const at = per[strand].maxRunAt!
      violations.push({ code: 'STRAND_RUN', strand, level: 'WARN', detail: `${lineLabel(strand)}连续 ${run.len} 章（限 ${lim.maxRun} 章），第 ${at[0]}–${at[1]} 章`, value: run.len, bound: lim.maxRun })
    }
    const gap = Math.max(maxGap, tail)
    if (lim.maxGap && gap > lim.maxGap) {
      const where = tail >= maxGap && tail > 0
        ? `从第 ${(prev ?? 0) + 1} 章起至今（${tail} 章）`
        : `第 ${maxGapAt?.[0]}–${maxGapAt?.[1]} 章（${maxGap} 章）`
      violations.push({
        code: tail >= maxGap && tail > 0 ? 'STRAND_GAP_TAIL' : 'STRAND_GAP',
        strand, level: gap >= lim.maxGap * 1.5 ? 'BLOCK' : 'WARN',
        detail: `${lineLabel(strand)}断档 ${gap} 章（限 ${lim.maxGap} 章）：${where}`, value: gap, bound: lim.maxGap,
      })
    }
  }

  if (unknownLabels.length) {
    violations.push({
      code: 'UNLABELED', level: 'INFO',
      detail: `${unknownLabels.length} 章线别未标注或无法识别（占比与曲线只基于 ${labeled.length} 章）`,
      value: unknownLabels.length, chapters: unknownLabels.slice(0, 8).map((r) => r.chapter),
    })
  }

  const starvation = Object.entries(targets)
    .map(([strand, [lo]]) => {
      const ratio = ratios[strand]?.ratio ?? 0
      return { strand, ratio, deficit: round(Math.max(0, lo - ratio), 4), score: round(Math.max(0, lo - ratio) / lo, 3) }
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || compareChinese(a.strand, b.strand))

  const switches = labeled.reduce((n, r, i) => (i > 0 && r.strand !== labeled[i - 1].strand ? n + 1 : n), 0)
  const alternation = labeled.length > 1 ? round(switches / (labeled.length - 1), 3) : 0

  return {
    ok: labeled.length > 0,
    total: labeled.length,
    span: chapters.length ? [chapters[0], chapters[chapters.length - 1]] : null,
    currentChapter: current,
    ratios, per, starvation, alternation, dup, unparsed, unlabeled: unknownLabels.length,
    violations,
  }
}

export function summarizeStrands(s: StrandResult): string {
  if (!s.ok) return '三线交织：没有可识别的线别数据（chapters 里需给 strand 字段）'
  const fmt = (x: number): string => `${(x * 100).toFixed(0)}%`
  const head = `三线交织（${s.total} 章，第 ${s.span![0]}–${s.span![1]} 章）：` +
    STRANDS.filter((k) => s.ratios[k]).map((k) => `${k} ${fmt(s.ratios[k].ratio)}`).join(' / ')
  const lines = [head]
  if (s.starvation.length) lines.push(`最饿：${s.starvation.map((x) => `${x.strand}缺 ${(x.deficit * 100).toFixed(1)} 点`).join('、')}`)
  lines.push(...s.violations.map((v) => `  [${v.level}] ${v.detail}`))
  if (s.alternation < 0.15 && s.total >= 10) lines.push(`  提示：线别切换率 ${s.alternation}，几乎不交替（读者会疲劳）`)
  return lines.join('\n')
}
