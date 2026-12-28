// 战役九（暂存，待集成）：读者视角独立审读（A8-1，纯函数 + 可注入核心，不直连 DB/LLM）
// 读者视角字段结构与「只给正文+平台、不给大纲人物卡」思路参考 novel-creation-and-quality-analysis（MIT）与 general-novel-skill（MIT）；
// 字段名/提示词/阈值/文案全部本项目自写，未复制代码或原文。
import { matchQuote, type QuoteMatchResult } from '../consistency/quoteMatch.ts'
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import { makeFindingId, makeStableFactKey } from './identity.ts'

export type ReaderSeverity = 'block' | 'warn' | 'info'
export type ReaderMatchFn = (sourceText: string, rawQuote: string) => QuoteMatchResult

export const READER_SOURCE = 'reader_perspective'
export const READER_MODULE = 'reader'
export const READER_ORIGIN = 'ai'
export const READER_DROP_CODE = 'READER_DROP_POINT'
export const READER_SCORE_MIN = 0
export const READER_SCORE_MAX = 100

export const READER_LIMITS = {
  dropPoints: 5,
  wantNext: 5,
  complaints: 4,
  praise: 3
} as const

export const SEVERITY_TABLE: ReadonlyArray<{ minDropPoints: number; severity: ReaderSeverity }> = [
  { minDropPoints: 3, severity: 'block' },
  { minDropPoints: 2, severity: 'warn' },
  { minDropPoints: 1, severity: 'info' }
]

export interface ReaderChapter {
  chapterNo: number
  title?: string
  content: string
}

export interface ReaderPerspectiveInput {
  novelId: number
  chapterId: number
  chapters: ReaderChapter[]
  platformProfile?: string
}

export interface ReaderDropPoint {
  chapterNo: number
  quote: string
  why: string
}

export interface ReaderScores {
  attraction: number | null
  emotion: number | null
  curiosity: number | null
  payoff: number | null
}

export interface ReaderReview {
  wouldContinue: boolean | null
  dropPoints: ReaderDropPoint[]
  wantNext: string[]
  scores: ReaderScores
  oneLiner: string
  complaints: string[]
  praise: string[]
  degraded: boolean
}

export interface DroppedQuote {
  chapterNo: number
  quote: string
  reason: string
}

export interface NormalizeReaderResult {
  review: ReaderReview
  droppedQuotes: DroppedQuote[]
}

export interface ReaderMessage {
  role: 'system' | 'user'
  content: string
}

export interface ReaderFinding {
  module: 'reader'
  code: string
  severity: ReaderSeverity
  message: string
  quote: string
  fixHint: string
  chapterNo: number
  findingId: string
  stableFactKey: string
  source: 'reader_perspective'
  origin: 'ai'
}

export interface ReaderDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: ReaderMessage[], ctx: { novelId: number; taskType: 'review'; label: string }) => Promise<unknown>
  persistFindings?: (findings: ReaderFinding[], review: ReaderReview) => void | Promise<void>
  match?: ReaderMatchFn
}

export interface RunReaderParams {
  novelId: number
  chapterId: number
  chapters: ReaderChapter[]
  platformProfile?: string
}

export interface RunReaderResult {
  review: ReaderReview
  findings: ReaderFinding[]
  droppedQuotes: DroppedQuote[]
  degraded: boolean
}

export function emptyReaderReview(degraded = true): ReaderReview {
  return {
    wouldContinue: null,
    dropPoints: [],
    wantNext: [],
    scores: { attraction: null, emotion: null, curiosity: null, payoff: null },
    oneLiner: '',
    complaints: [],
    praise: [],
    degraded
  }
}

export function severityForDropPoints(count: number): ReaderSeverity {
  const n = Math.max(0, Math.floor(Number(count) || 0))
  for (const row of SEVERITY_TABLE) if (n >= row.minDropPoints) return row.severity
  return 'info'
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

function parseLoose(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw
  const text = raw.trim()
  if (!text) return null
  const attempts: string[] = [text]
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fenced && fenced[1]) attempts.push(fenced[1].trim())
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) attempts.push(text.slice(first, last + 1))
  for (const a of attempts) {
    try { return JSON.parse(a) } catch { /* 继续尝试下一种 */ }
  }
  return null
}

function clampScore(v: unknown): number | null {
  if (typeof v === 'string' && !v.trim()) return null
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return Math.max(READER_SCORE_MIN, Math.min(READER_SCORE_MAX, Math.round(n)))
}

function asStringList(v: unknown, limit: number, maxLen = 200): string[] {
  const src = Array.isArray(v) ? v : []
  const out: string[] = []
  for (const it of src) {
    const s = typeof it === 'string' ? it.trim() : (asRecord(it) ? String(asRecord(it)!.text ?? asRecord(it)!.content ?? '').trim() : '')
    if (s) out.push(s.slice(0, maxLen))
    if (out.length >= limit) break
  }
  return out
}

function asContinue(v: unknown): boolean | null {
  if (v === true || v === 1 || v === 'true' || v === '1') return true
  if (v === false || v === 0 || v === 'false' || v === '0') return false
  return null
}

export function normalizeReaderReview(
  raw: unknown,
  content: string,
  match: ReaderMatchFn = matchQuote
): NormalizeReaderResult {
  const parsed = parseLoose(raw)
  const root = asRecord(parsed)
  const src = asRecord(parsed && typeof parsed === 'object' && asRecord(parsed)?.review) ?? root
  if (!src) return { review: emptyReaderReview(true), droppedQuotes: [] }

  const source = String(content ?? '')
  const droppedQuotes: DroppedQuote[] = []
  const dropPoints: ReaderDropPoint[] = []
  const rawDrops = Array.isArray(src.dropPoints) ? src.dropPoints : []
  for (const it of rawDrops) {
    const o = asRecord(it)
    const quote = o ? String(o.quote ?? '').trim() : (typeof it === 'string' ? it.trim() : '')
    if (!quote) continue
    const chapterNoRaw = o ? Number(o.chapterNo ?? o.chapter ?? 1) : 1
    const chapterNo = Number.isFinite(chapterNoRaw) && chapterNoRaw > 0 ? Math.floor(chapterNoRaw) : 1
    const why = o ? String(o.why ?? o.reason ?? o.problem ?? '').trim().slice(0, 200) : ''
    const m = match(source, quote)
    if (!m || m.ok !== true) {
      droppedQuotes.push({ chapterNo, quote: quote.slice(0, 120), reason: 'quote_not_found' })
      continue
    }
    dropPoints.push({ chapterNo, quote, why })
    if (dropPoints.length >= READER_LIMITS.dropPoints) break
  }

  const rawScores = asRecord(src.scores) ?? {}
  const scores: ReaderScores = {
    attraction: clampScore(rawScores.attraction),
    emotion: clampScore(rawScores.emotion),
    curiosity: clampScore(rawScores.curiosity),
    payoff: clampScore(rawScores.payoff)
  }
  const oneLiner = typeof src.oneLiner === 'string' ? src.oneLiner.trim().slice(0, 240) : ''
  const wantNext = asStringList(src.wantNext, READER_LIMITS.wantNext)
  const complaints = asStringList(src.complaints, READER_LIMITS.complaints)
  const praise = asStringList(src.praise, READER_LIMITS.praise)
  const wouldContinue = asContinue(src.wouldContinue)
  const hasScore = Object.values(scores).some((v) => v !== null)
  const hasSignal = wouldContinue !== null || hasScore || dropPoints.length > 0 || wantNext.length > 0 || complaints.length > 0 || praise.length > 0 || oneLiner.length > 0
  if (!hasSignal) return { review: emptyReaderReview(true), droppedQuotes }

  return {
    review: {
      wouldContinue,
      dropPoints,
      wantNext,
      scores,
      oneLiner,
      complaints,
      praise,
      degraded: src.degraded === true
    },
    droppedQuotes
  }
}

function formatChapters(chapters: ReaderChapter[]): string {
  const list = Array.isArray(chapters) ? chapters : []
  return list.map((c) => {
    const no = Number.isFinite(Number(c?.chapterNo)) ? Math.floor(Number(c.chapterNo)) : 1
    const title = String(c?.title ?? '').trim()
    return `第${no}章${title ? ` ${title}` : ''}\n${String(c?.content ?? '')}`
  }).join('\n\n') || '（无正文）'
}

export function buildReaderMessages(
  template: string,
  chapters: ReaderChapter[],
  opts: { platformProfile?: string } = {}
): ReaderMessage[] {
  const content = renderPromptTemplate(String(template ?? ''), {
    chapters: formatChapters(chapters),
    platformProfile: String(opts.platformProfile ?? '').trim() || '未指定（按通用读者视角审读）'
  })
  return [{ role: 'user', content }]
}

export function buildReaderFindings(chapterId: number, dropPoints: ReaderDropPoint[]): ReaderFinding[] {
  const list = Array.isArray(dropPoints) ? dropPoints : []
  const countByChapter = new Map<number, number>()
  for (const dp of list) countByChapter.set(dp.chapterNo, (countByChapter.get(dp.chapterNo) ?? 0) + 1)
  return list.map((dp) => {
    const severity = severityForDropPoints(countByChapter.get(dp.chapterNo) ?? 0)
    const why = dp.why || '读者可能在此处失去继续阅读的意愿'
    const stableFactKey = makeStableFactKey(READER_MODULE, READER_DROP_CODE, dp.quote || why)
    return {
      module: READER_MODULE,
      code: READER_DROP_CODE,
      severity,
      message: `读者视角：第${dp.chapterNo}章弃书点——${why}`,
      quote: dp.quote,
      fixHint: '对照原文核对这一处是否让读者失去耐心，再决定是否修改；读者视角仅作参考，不自动改稿',
      chapterNo: dp.chapterNo,
      findingId: makeFindingId(chapterId, stableFactKey),
      stableFactKey,
      source: READER_SOURCE,
      origin: READER_ORIGIN
    }
  })
}

export async function runReaderReviewWithDeps(deps: ReaderDeps, params: RunReaderParams): Promise<RunReaderResult> {
  const chapters = Array.isArray(params?.chapters) ? params.chapters : []
  const content = chapters.map((c) => String(c?.content ?? '')).join('\n')
  try {
    const template = String(deps.getTemplate('reader_perspective') ?? '')
    const messages = buildReaderMessages(template, chapters, { platformProfile: params.platformProfile })
    const raw = await deps.callJson(messages, { novelId: params.novelId, taskType: 'review', label: 'reader-perspective' })
    const match = typeof deps.match === 'function' ? deps.match : matchQuote
    const normalized = normalizeReaderReview(raw, content, match)
    if (normalized.review.degraded) {
      return { review: emptyReaderReview(true), findings: [], droppedQuotes: normalized.droppedQuotes, degraded: true }
    }
    const findings = buildReaderFindings(params.chapterId, normalized.review.dropPoints)
    if (typeof deps.persistFindings === 'function') await deps.persistFindings(findings, normalized.review)
    return { review: normalized.review, findings, droppedQuotes: normalized.droppedQuotes, degraded: false }
  } catch {
    return { review: emptyReaderReview(true), findings: [], droppedQuotes: [], degraded: true }
  }
}

// 集成时的 DB 包装建议（本文件不直连 db）：
//   async function runReaderPerspective(db: DatabaseSync, novelId: number, chapterId: number) {
//     const chapters = 取前 3 章（SELECT chapter_no/title/content FROM chapter WHERE novel_id=? ORDER BY ...）
//     const match = undefined
//     const { review, findings } = await runReaderReviewWithDeps({
//       getTemplate: (taskType) => getPromptTemplate(db, taskType, FALLBACK),
//       callJson: (messages, ctx) => callLlmJson(db, 'review', { novelId: ctx.novelId, messages, maxTokens: 2048 }, (o) => o, 'reader-perspective'),
//       persistFindings: (fs) => { BEGIN; INSERT review_round + review_finding（module='reader'/source='reader_perspective'/origin='ai'，列同 chapterGoalFreeze.ts:244-272）; COMMIT }
//     }, { novelId, chapterId, chapters, platformProfile })
//     return { review, findings, degraded: review.degraded }
//   }

/** 战役九（D178）：自动修链路显式排除读者视角 findings（读者审读只给观察，不触发自动修） */
export function nonReaderFindings<T extends { module?: string; source?: string }>(items: T[]): T[] {
  return (Array.isArray(items) ? items : []).filter((f) => f?.module !== READER_MODULE && f?.source !== READER_SOURCE)
}
