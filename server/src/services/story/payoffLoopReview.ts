// 战役九（暂存，待集成）：爽点循环审读 LLM 分支核心（读后诊断，依赖注入，不直连 DB/路由）
// 复用战役七已种入的 payoff_loop_review 提示词资产（变量：${loops}、${chapters}、${policy}）；
// 不修改爽点循环分析 result；失败/非法一律回退 {review:null, degraded:true}，绝不抛错。
import { matchQuote, type QuoteMatchResult } from '../consistency/quoteMatch.ts'
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import type { PayoffLoopResult } from './payoffLoop.ts'

export const PAYOFF_REVIEW_VERDICTS = ['approve', 'concerns', 'reject'] as const
export type PayoffReviewVerdict = (typeof PAYOFF_REVIEW_VERDICTS)[number]

export const PAYOFF_REVIEW_MAX_FINDINGS = 8

export type PayoffReviewSeverity = 'block' | 'warn' | 'info'
export type PayoffReviewMatchFn = (sourceText: string, rawQuote: string) => QuoteMatchResult

export interface PayoffReviewMessage {
  role: 'system' | 'user'
  content: string
}

export interface PayoffLoopReviewFinding {
  cycleId?: string
  code?: string
  severity?: PayoffReviewSeverity
  chapterNo?: number
  quote?: string
  note: string
  fixHint?: string
}

export interface PayoffLoopReview {
  verdict: PayoffReviewVerdict
  summary: string
  strengths: string[]
  findings: PayoffLoopReviewFinding[]
  degraded: boolean
}

export interface PayoffDroppedFinding {
  index: number
  cycleId?: string
  quote?: string
  reason: 'cycle_not_found' | 'quote_not_found' | 'limit_exceeded'
}

export interface NormalizePayoffLoopResult {
  review: PayoffLoopReview | null
  droppedFindings: PayoffDroppedFinding[]
  degraded: boolean
}

export interface PayoffLoopReviewDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: PayoffReviewMessage[], ctx: { taskType: string; label: string }) => Promise<unknown>
  match?: PayoffReviewMatchFn
}

export interface PayoffReviewChaptersInput {
  chapterNo?: number
  title?: string
  content?: string
  excerpt?: string
}

export interface ReviewPayoffLoopParams {
  result: PayoffLoopResult
  /** 正文/节选（用于 quote 校验与 ${chapters} 变量）；缺省不校验 quote */
  content?: string
  chaptersText?: string
  chapters?: PayoffReviewChaptersInput[]
  policy?: string
}

export interface RunPayoffLoopReviewResult {
  review: PayoffLoopReview | null
  droppedFindings: PayoffDroppedFinding[]
  degraded: boolean
}

type CyclesLike = PayoffLoopResult | Array<{ cycleId?: string | null }> | null | undefined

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

function validVerdict(v: unknown): PayoffReviewVerdict | null {
  const s = String(v ?? '').trim().toLowerCase()
  return (PAYOFF_REVIEW_VERDICTS as readonly string[]).includes(s) ? s as PayoffReviewVerdict : null
}

function validSeverity(v: unknown): PayoffReviewSeverity | undefined {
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

function cycleIdSet(cycles: CyclesLike): Set<string> {
  const list = Array.isArray(cycles) ? cycles : (Array.isArray(cycles?.cycles) ? cycles!.cycles : [])
  const out = new Set<string>()
  for (const c of list) {
    const id = String(c?.cycleId ?? '').trim()
    if (id) out.add(id)
  }
  return out
}

/**
 * 校验并规范化爽点循环审读输出；`{}`/无 verdict/非法 verdict 视为非法（review:null, degraded:true）。
 * - findings 上限 8（与黄金三章审读同口径，自定）；
 * - cycleId 给出但不在传入 cycles 中 → 丢弃（reason:'cycle_not_found'）；未给 cycleId 的保留；
 * - 非空 quote 在给定正文中找不到 → 丢弃（reason:'quote_not_found'）；未提供正文时不校验 quote；
 * - findings 全部被丢弃时**不降级**：verdict/summary 仍有效，findings 为空数组（droppedFindings 里可查原因）。
 */
export function normalizePayoffLoopReview(
  raw: unknown,
  cycles: CyclesLike,
  content?: string,
  match: PayoffReviewMatchFn = matchQuote
): NormalizePayoffLoopResult {
  const parsed = parseLoose(raw)
  const root = asRecord(parsed)
  const src = asRecord(root?.review) ?? root
  if (!src) return { review: null, droppedFindings: [], degraded: true }
  const verdict = validVerdict(src.verdict)
  if (!verdict) return { review: null, droppedFindings: [], degraded: true }
  const ids = cycleIdSet(cycles)
  const source = String(content ?? '')
  const canCheckQuote = source.trim().length > 0
  const rawFindings = Array.isArray(src.findings) ? src.findings : []
  const droppedFindings: PayoffDroppedFinding[] = []
  const kept: PayoffLoopReviewFinding[] = []
  for (let i = 0; i < rawFindings.length; i++) {
    const o = asRecord(rawFindings[i])
    if (!o) continue
    const cycleId = typeof o.cycleId === 'string' && o.cycleId.trim() ? o.cycleId.trim().slice(0, 60) : undefined
    const quoteRaw = typeof o.quote === 'string' ? o.quote.trim() : ''
    if (cycleId && !ids.has(cycleId)) {
      droppedFindings.push({ index: i, cycleId, ...(quoteRaw ? { quote: quoteRaw.slice(0, 120) } : {}), reason: 'cycle_not_found' })
      continue
    }
    if (quoteRaw && canCheckQuote) {
      const m = match(source, quoteRaw)
      if (!m || m.ok !== true) {
        droppedFindings.push({ index: i, ...(cycleId ? { cycleId } : {}), quote: quoteRaw.slice(0, 120), reason: 'quote_not_found' })
        continue
      }
    }
    if (kept.length >= PAYOFF_REVIEW_MAX_FINDINGS) {
      droppedFindings.push({ index: i, ...(cycleId ? { cycleId } : {}), ...(quoteRaw ? { quote: quoteRaw.slice(0, 120) } : {}), reason: 'limit_exceeded' })
      continue
    }
    const chapterNoRaw = Number(o.chapterNo)
    const chapterNo = Number.isFinite(chapterNoRaw) && chapterNoRaw > 0 ? Math.floor(chapterNoRaw) : undefined
    const noteSrc = o.problem ?? o.note ?? o.message ?? ''
    kept.push({
      note: String(noteSrc).trim().slice(0, 300),
      ...(cycleId ? { cycleId } : {}),
      ...(typeof o.code === 'string' && o.code.trim() ? { code: o.code.trim().slice(0, 60) } : {}),
      ...(validSeverity(o.severity) ? { severity: validSeverity(o.severity) } : {}),
      ...(chapterNo !== undefined ? { chapterNo } : {}),
      ...(quoteRaw ? { quote: quoteRaw } : {}),
      ...(typeof o.fixHint === 'string' && o.fixHint.trim() ? { fixHint: o.fixHint.trim().slice(0, 300) } : {})
    })
  }
  return {
    review: {
      verdict,
      summary: typeof src.summary === 'string' ? src.summary.trim().slice(0, 300) : '',
      strengths: stringList(src.strengths, 6),
      findings: kept,
      degraded: src.degraded === true
    },
    droppedFindings,
    degraded: false
  }
}

export function buildPayoffLoopReviewMessages(
  template: string,
  result: CyclesLike,
  opts: { chaptersText?: string; chapters?: PayoffReviewChaptersInput[]; content?: string; policy?: string } = {}
): PayoffReviewMessage[] {
  const loops = Array.isArray(result)
    ? { cycles: result, issues: [] }
    : { cycles: Array.isArray(result?.cycles) ? result!.cycles : [], issues: Array.isArray(result?.issues) ? result!.issues : [], summary: result?.summary }
  const chapters = Array.isArray(opts.chapters) ? opts.chapters : []
  let chaptersText = ''
  if (chapters.length > 0) {
    chaptersText = chapters.map((c) => {
      const no = Number.isFinite(Number(c.chapterNo)) ? Math.floor(Number(c.chapterNo)) : 1
      const body = String(c.excerpt ?? c.content ?? '')
      return `第${no}章${c.title ? ` ${c.title}` : ''}\n${body.slice(0, 300)}`
    }).join('\n\n')
  } else {
    chaptersText = String(opts.chaptersText ?? opts.content ?? '').trim() || '（未提供章节节选，仅按循环索引审读）'
  }
  const payload = renderPromptTemplate(String(template ?? ''), {
    loops: JSON.stringify(loops),
    chapters: chaptersText,
    policy: String(opts.policy ?? '').trim() || '（未提供卷目标）'
  })
  return [{ role: 'user', content: payload }]
}

export async function reviewPayoffLoopWithDeps(
  deps: PayoffLoopReviewDeps,
  params: ReviewPayoffLoopParams
): Promise<RunPayoffLoopReviewResult> {
  try {
    const result = params?.result
    if (!result || typeof result !== 'object') return { review: null, droppedFindings: [], degraded: true }
    const template = String(deps.getTemplate('payoff_loop_review') ?? '')
    const messages = buildPayoffLoopReviewMessages(template, result, {
      chaptersText: params.chaptersText,
      chapters: params.chapters,
      content: params.content,
      policy: params.policy
    })
    const raw = await deps.callJson(messages, { taskType: 'payoff_loop_review', label: 'payoff-loop-review' })
    const content = params.content ?? (Array.isArray(params.chapters) ? params.chapters.map((c) => String(c?.excerpt ?? c?.content ?? '')).join('\n') : params.chaptersText)
    const match = typeof deps.match === 'function' ? deps.match : matchQuote
    const normalized = normalizePayoffLoopReview(raw, result, content, match)
    if (!normalized.review) return { review: null, droppedFindings: normalized.droppedFindings, degraded: true }
    return { review: normalized.review, droppedFindings: normalized.droppedFindings, degraded: false }
  } catch {
    return { review: null, droppedFindings: [], degraded: true }
  }
}

// 集成点（待接线，本轮不动路由）：
// - routes/consistency.ts:497-500（GET /:novelId/payoff-loop）从 query 读 review=1 时才调用本模块；
//   缺省不调用 LLM，response 与基线零模型路径完全一致。
// - deps 包装：getTemplate = (t) => getPromptTemplate(db, t, CAMPAIGN7_PROMPT_SEEDS[t])；
//   callJson = (messages, ctx) => callLlmJson(db, 'review', { novelId, messages, maxTokens: 2048 }, (o) => o, 'payoff-loop-review')；
//   chapters/chaptersText = 相关章节摘要与节选（result 本身只含索引，不含正文）。
// - review=1 响应追加 { review: review|null, reviewDegraded: boolean }；失败时 review:null + degraded:true，原 result 结构不变，HTTP 200。
