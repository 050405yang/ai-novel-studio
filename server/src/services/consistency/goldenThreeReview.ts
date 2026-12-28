// 战役九（暂存，待集成）：黄金三章体检审读 LLM 分支核心（读后诊断，依赖注入，不直连 DB/路由）
// 复用战役七已种入的 golden_three_review 提示词资产（变量：${metrics}、${excerpts}、${framing}）；
// 不修改体检 report；失败/非法一律回退 {review:null, degraded:true}，绝不抛错。
import { matchQuote, type QuoteMatchResult } from './quoteMatch.ts'
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import type { GoldenThreeReport } from './goldenThree.ts'

export const GOLDEN_THREE_VERDICTS = ['approve', 'concerns', 'reject'] as const
export type GoldenThreeVerdict = (typeof GOLDEN_THREE_VERDICTS)[number]

export const GOLDEN_REVIEW_MAX_FINDINGS = 8
export const GOLDEN_REVIEW_MAX_STRENGTHS = 6
export const GOLDEN_REVIEW_EXCERPT_CHARS = 300

export type ReviewSeverity = 'block' | 'warn' | 'info'
export type ReviewMatchFn = (sourceText: string, rawQuote: string) => QuoteMatchResult

export interface ReviewMessage {
  role: 'system' | 'user'
  content: string
}

export interface GoldenThreeReviewFinding {
  chapterNo?: number
  code?: string
  severity?: ReviewSeverity
  metric?: string
  quote?: string
  note: string
  fixHint?: string
}

export interface GoldenThreeReview {
  verdict: GoldenThreeVerdict
  summary: string
  strengths: string[]
  findings: GoldenThreeReviewFinding[]
  degraded: boolean
}

export interface DroppedFinding {
  index: number
  chapterNo?: number
  quote?: string
  reason: 'quote_not_found' | 'limit_exceeded'
}

export interface NormalizeGoldenThreeResult {
  review: GoldenThreeReview | null
  droppedFindings: DroppedFinding[]
  degraded: boolean
}

export interface GoldenThreeReviewDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: ReviewMessage[], ctx: { taskType: string; label: string }) => Promise<unknown>
  match?: ReviewMatchFn
}

export interface GoldenReviewChaptersInput {
  chapterNo?: number
  title?: string
  content: string
}

export interface ReviewGoldenThreeParams {
  report: GoldenThreeReport
  /** 正文（用于 score/quote 校验与节选）；未给时可退而用 chapters 拼接 */
  content?: string
  chapters?: GoldenReviewChaptersInput[]
  framing?: string
}

export interface RunGoldenThreeReviewResult {
  review: GoldenThreeReview | null
  droppedFindings: DroppedFinding[]
  degraded: boolean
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
    try { return JSON.parse(a) } catch { /* 尝试下一种 */ }
  }
  return null
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

function validVerdict(v: unknown): GoldenThreeVerdict | null {
  const s = String(v ?? '').trim().toLowerCase()
  return (GOLDEN_THREE_VERDICTS as readonly string[]).includes(s) ? s as GoldenThreeVerdict : null
}

function validSeverity(v: unknown): ReviewSeverity | undefined {
  const s = String(v ?? '').trim().toLowerCase()
  return s === 'block' || s === 'warn' || s === 'info' ? s : undefined
}

function stringList(v: unknown, limit: number, maxLen = 200): string[] {
  const src = Array.isArray(v) ? v : []
  const out: string[] = []
  for (const it of src) {
    const s = typeof it === 'string' ? it.trim() : ''
    if (s) out.push(s.slice(0, maxLen))
    if (out.length >= limit) break
  }
  return out
}

/**
 * 校验并规范化体检审读输出；`{}`/无 verdict/非法 verdict 视为非法（review:null, degraded:true）。
 * 非空 quote 若在给定正文中找不到 → 丢弃整条 finding（reason:'quote_not_found'），不造证据；
 * 未提供正文（content 与 chapters 都为空）时不校验 quote（集成时应尽量传入节选正文）。
 */
export function normalizeGoldenThreeReview(
  raw: unknown,
  report: GoldenThreeReport,
  content?: string,
  match: ReviewMatchFn = matchQuote
): NormalizeGoldenThreeResult {
  const parsed = parseLoose(raw)
  const root = asRecord(parsed)
  const src = asRecord(root?.review) ?? root
  if (!src) return { review: null, droppedFindings: [], degraded: true }
  const verdict = validVerdict(src.verdict)
  if (!verdict) return { review: null, droppedFindings: [], degraded: true }
  const source = String(content ?? '')
  const canCheckQuote = source.trim().length > 0
  const rawFindings = Array.isArray(src.findings) ? src.findings : []
  const droppedFindings: DroppedFinding[] = []
  const kept: GoldenThreeReviewFinding[] = []
  for (let i = 0; i < rawFindings.length; i++) {
    const o = asRecord(rawFindings[i])
    if (!o) continue
    const quoteRaw = typeof o.quote === 'string' ? o.quote.trim() : ''
    const chapterNoRaw = Number(o.chapterNo)
    const chapterNo = Number.isFinite(chapterNoRaw) && chapterNoRaw > 0 ? Math.floor(chapterNoRaw) : undefined
    if (quoteRaw && canCheckQuote) {
      const m = match(source, quoteRaw)
      if (!m || m.ok !== true) {
        droppedFindings.push({ index: i, ...(chapterNo !== undefined ? { chapterNo } : {}), quote: quoteRaw.slice(0, 120), reason: 'quote_not_found' })
        continue
      }
    }
    if (kept.length >= GOLDEN_REVIEW_MAX_FINDINGS) {
      droppedFindings.push({ index: i, ...(chapterNo !== undefined ? { chapterNo } : {}), ...(quoteRaw ? { quote: quoteRaw.slice(0, 120) } : {}), reason: 'limit_exceeded' })
      continue
    }
    const noteSrc = o.problem ?? o.note ?? o.message ?? ''
    const finding: GoldenThreeReviewFinding = {
      ...(chapterNo !== undefined ? { chapterNo } : {}),
      note: String(noteSrc).trim().slice(0, 300),
      ...(typeof o.code === 'string' && o.code.trim() ? { code: o.code.trim().slice(0, 60) } : {}),
      ...(validSeverity(o.severity) ? { severity: validSeverity(o.severity) } : {}),
      ...(typeof o.metric === 'string' && o.metric.trim() ? { metric: o.metric.trim().slice(0, 60) } : {}),
      ...(quoteRaw ? { quote: quoteRaw } : {}),
      ...(typeof o.fixHint === 'string' && o.fixHint.trim() ? { fixHint: o.fixHint.trim().slice(0, 300) } : {})
    }
    kept.push(finding)
  }
  void report
  return {
    review: {
      verdict,
      summary: typeof src.summary === 'string' ? src.summary.trim().slice(0, 300) : '',
      strengths: stringList(src.strengths, GOLDEN_REVIEW_MAX_STRENGTHS),
      findings: kept,
      degraded: src.degraded === true
    },
    droppedFindings,
    degraded: false
  }
}

export function buildGoldenThreeReviewMessages(
  template: string,
  report: GoldenThreeReport,
  opts: { content?: string; chapters?: GoldenReviewChaptersInput[]; framing?: string } = {}
): ReviewMessage[] {
  const metricsPayload = {
    summary: report?.summary,
    chapters: Array.isArray(report?.chapters) ? report.chapters.map((c) => ({
      chapterNo: c.chapterNo,
      title: c.title,
      chars: c.chars,
      paragraphs: c.paragraphs,
      metrics: c.metrics,
      hook: c.hook,
      openingHook: c.openingHook,
      goldenFinger: c.goldenFinger,
      issues: c.issues
    })) : []
  }
  const chapters = Array.isArray(opts.chapters) ? opts.chapters : []
  const excerpts = chapters.length > 0
    ? chapters.map((c) => `第${Number.isFinite(Number(c.chapterNo)) ? Math.floor(Number(c.chapterNo)) : 1}章${c.title ? ` ${c.title}` : ''}\n${String(c.content ?? '').slice(0, GOLDEN_REVIEW_EXCERPT_CHARS)}`).join('\n\n')
    : (opts.content ? String(opts.content).slice(0, GOLDEN_REVIEW_EXCERPT_CHARS * 3) : '（未提供正文节选，仅按体检数字审读）')
  const content = renderPromptTemplate(String(template ?? ''), {
    metrics: JSON.stringify(metricsPayload),
    excerpts,
    framing: String(opts.framing ?? '').trim() || '（未提供题目与卖点，仅按体检数字与节选审读）'
  })
  return [{ role: 'user', content }]
}

export async function reviewGoldenThreeWithDeps(
  deps: GoldenThreeReviewDeps,
  params: ReviewGoldenThreeParams
): Promise<RunGoldenThreeReviewResult> {
  try {
    const report = params?.report
    if (!report || typeof report !== 'object') return { review: null, droppedFindings: [], degraded: true }
    const template = String(deps.getTemplate('golden_three_review') ?? '')
    const messages = buildGoldenThreeReviewMessages(template, report, {
      content: params.content,
      chapters: params.chapters,
      framing: params.framing
    })
    const raw = await deps.callJson(messages, { taskType: 'golden_three_review', label: 'golden-three-review' })
    const content = params.content ?? (Array.isArray(params.chapters) ? params.chapters.map((c) => String(c?.content ?? '')).join('\n') : undefined)
    const match = typeof deps.match === 'function' ? deps.match : matchQuote
    const normalized = normalizeGoldenThreeReview(raw, report, content, match)
    if (!normalized.review) return { review: null, droppedFindings: normalized.droppedFindings, degraded: true }
    return { review: normalized.review, droppedFindings: normalized.droppedFindings, degraded: false }
  } catch {
    return { review: null, droppedFindings: [], degraded: true }
  }
}

// 集成点（待接线，本轮不动路由）：
// - routes/consistency.ts:461-473（GET /:novelId/golden-three）从 query 读 review=1 时才调用本模块；
//   缺省（无 review 参数）不调用 LLM，响应与基线零模型路径完全一致。
// - deps 包装：getTemplate = (t) => getPromptTemplate(db, t, CAMPAIGN7_PROMPT_SEEDS[t])；
//   callJson = (messages, ctx) => callLlmJson(db, 'review', { novelId, messages, maxTokens: 2048 }, (o) => o, 'golden-three-review')；
//   content = 前三章正文拼接（report 本身不含正文），chapters = 前三章 {chapterNo,title,content}。
// - review=1 响应追加 { review: review|null, reviewDegraded: boolean }（或嵌在 thresholdVerdict 同级）；失败时 review:null + degraded:true，
//   report.summary 原样不动，HTTP 200；不得把 review 结果写库或改动硬门禁。
