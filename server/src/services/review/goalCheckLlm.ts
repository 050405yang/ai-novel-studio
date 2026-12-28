// 战役九（暂存，待集成）：章节目标冻结核对 LLM 分支核心（依赖注入，不直连 DB/路由）
// 复用战役六已种入的 review_goal_freeze 提示词资产（变量：${content}、${chapter}、${goal}）；
// quote 不命中即丢弃该条；失败/非法一律回退 {items:[], degraded:true}，绝不抛错、不写库。
import { matchQuote, sectionRefFor, type QuoteMatchResult } from '../consistency/quoteMatch.ts'
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import { makeFindingId, makeStableFactKey } from './identity.ts'
import type { GoalFindingDraft, GoalSnapshotData } from './chapterGoalFreeze.ts'

export const GOAL_CODES = [
  'GOAL_MUST_APPEAR_MISSING',
  'GOAL_KEY_EVENT_MISSING',
  'GOAL_MUST_AVOID_HIT',
  'GOAL_CLUE_OVERDUE'
] as const
export type GoalCode = (typeof GOAL_CODES)[number]

export const GOAL_LLM_MAX_FINDINGS = 8
export type GoalSeverity = 'block' | 'warn' | 'info'
export type GoalReviewMatchFn = (sourceText: string, rawQuote: string) => QuoteMatchResult

export interface GoalReviewMessage {
  role: 'system' | 'user'
  content: string
}

export interface LlmGoalFinding {
  module: 'goal'
  code: GoalCode
  severity: GoalSeverity
  message: string
  quote: string
  fixHint: string
  evidenceMissing: boolean
  source: 'llm'
}

export interface DroppedGoalItem {
  index: number
  code?: string
  quote?: string
  reason: 'quote_not_found' | 'quote_required' | 'invalid_code' | 'empty_message' | 'limit_exceeded'
}

export interface NormalizeGoalCheckResult {
  items: LlmGoalFinding[]
  dropped: DroppedGoalItem[]
  degraded: boolean
}

export interface GoalCheckLlmDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: GoalReviewMessage[], ctx: { taskType: string; label: string }) => Promise<unknown>
  match?: GoalReviewMatchFn
}

export interface GoalCheckLlmParams {
  snapshot: GoalSnapshotData
  content: string
  chapter?: string
}

export type GoalCheckLlmResult = NormalizeGoalCheckResult

export type MergedGoalFinding = GoalFindingDraft & { source?: 'deterministic' | 'llm' }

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

function validCode(v: unknown): GoalCode | null {
  const s = String(v ?? '').trim().toUpperCase()
  return (GOAL_CODES as readonly string[]).includes(s) ? s as GoalCode : null
}

function validSeverity(v: unknown): GoalSeverity | undefined {
  const s = String(v ?? '').trim().toLowerCase()
  return s === 'block' || s === 'warn' || s === 'info' ? s : undefined
}

function asBool(v: unknown): boolean {
  return v === true || v === 1 || v === 'true' || v === '1'
}

/**
 * 校验并规范化目标核对 LLM 输出。
 * - 无 findings 数组（如 `{}`）/非对象/非 JSON → 非法（degraded:true）；
 * - `{"findings":[]}` 合法（无问题，items:[]，degraded:false）；
 * - code 不在 4 个目标代码内 → 丢弃；message 为空 → 丢弃；
 * - 非空 quote 必须 `match` 命中正文，否则丢弃整条（reason:'quote_not_found'）；空 quote 的 GOAL_MUST_AVOID_HIT 丢弃（reason:'quote_required'）；
 * - 空 quote 的其余三类保留并置 evidenceMissing:true（缺证据型结论）；上限 8 条，超出 reason:'limit_exceeded'；
 * - findings 非空但**全部**被丢弃 → 视为无有效结论（items:[], degraded:true）；部分保留则 degraded:false。
 */
export function normalizeGoalCheckLlm(
  raw: unknown,
  content: string,
  match: GoalReviewMatchFn = matchQuote
): NormalizeGoalCheckResult {
  const parsed = parseLoose(raw)
  const root = asRecord(parsed)
  const src = asRecord(root?.review) ?? root
  if (!src) return { items: [], dropped: [], degraded: true }
  if (!Array.isArray(src.findings)) return { items: [], dropped: [], degraded: true }
  const rawFindings = src.findings as unknown[]
  const source = String(content ?? '')
  const items: LlmGoalFinding[] = []
  const dropped: DroppedGoalItem[] = []
  for (let i = 0; i < rawFindings.length; i++) {
    const o = asRecord(rawFindings[i])
    if (!o) continue
    const codeRaw = String(o.code ?? '').trim()
    const code = validCode(o.code)
    const quote = typeof o.quote === 'string' ? o.quote.trim() : ''
    if (!code) { dropped.push({ index: i, ...(codeRaw ? { code: codeRaw.slice(0, 60) } : {}), ...(quote ? { quote: quote.slice(0, 120) } : {}), reason: 'invalid_code' }); continue }
    const message = String(o.message ?? '').trim().slice(0, 300)
    if (!message) { dropped.push({ index: i, code, ...(quote ? { quote: quote.slice(0, 120) } : {}), reason: 'empty_message' }); continue }
    if (quote) {
      const m = match(source, quote)
      if (!m || m.ok !== true) { dropped.push({ index: i, code, quote: quote.slice(0, 120), reason: 'quote_not_found' }); continue }
    } else if (code === 'GOAL_MUST_AVOID_HIT') {
      dropped.push({ index: i, code, reason: 'quote_required' })
      continue
    }
    if (items.length >= GOAL_LLM_MAX_FINDINGS) {
      dropped.push({ index: i, code, ...(quote ? { quote: quote.slice(0, 120) } : {}), reason: 'limit_exceeded' })
      continue
    }
    const evidenceMissing = !quote || asBool(o.evidenceMissing)
    items.push({
      module: 'goal',
      code,
      severity: validSeverity(o.severity) ?? 'warn',
      message,
      quote,
      fixHint: typeof o.fixHint === 'string' ? o.fixHint.trim().slice(0, 300) : '',
      evidenceMissing,
      source: 'llm'
    })
  }
  if (rawFindings.length > 0 && items.length === 0) return { items: [], dropped, degraded: true }
  return { items, dropped, degraded: false }
}

export function buildGoalCheckMessages(template: string, input: { snapshot: GoalSnapshotData; content: string; chapter?: string }): GoalReviewMessage[] {
  const snap = input?.snapshot
  const chapterNo = Number.isFinite(Number(snap?.chapterNo)) ? Math.floor(Number(snap.chapterNo)) : 1
  const chapter = String(input?.chapter ?? `第 ${chapterNo} 章${snap?.title ? ` ${snap.title}` : ''}`).trim()
  const goal = JSON.stringify({
    chapterNo: snap?.chapterNo,
    title: snap?.title,
    keyEvents: snap?.keyEvents ?? [],
    markers: snap?.markers ?? [],
    mustAvoid: snap?.mustAvoid ?? [],
    clueDeadlines: snap?.clueDeadlines ?? []
  })
  const content = renderPromptTemplate(String(template ?? ''), {
    content: String(input?.content ?? ''),
    chapter,
    goal
  })
  return [{ role: 'user', content }]
}

export async function checkGoalWithLlmWithDeps(
  deps: GoalCheckLlmDeps,
  params: GoalCheckLlmParams
): Promise<GoalCheckLlmResult> {
  try {
    const snapshot = params?.snapshot
    if (!snapshot || typeof snapshot !== 'object') return { items: [], dropped: [], degraded: true }
    const template = String(deps.getTemplate('review_goal_freeze') ?? '')
    const messages = buildGoalCheckMessages(template, { snapshot, content: String(params.content ?? ''), chapter: params.chapter })
    const raw = await deps.callJson(messages, { taskType: 'review_goal_freeze', label: 'review-goal-freeze' })
    const match = typeof deps.match === 'function' ? deps.match : matchQuote
    const normalized = normalizeGoalCheckLlm(raw, String(params.content ?? ''), match)
    if (normalized.degraded) return { items: [], dropped: normalized.dropped, degraded: true }
    return { items: normalized.items, dropped: normalized.dropped, degraded: false }
  } catch {
    return { items: [], dropped: [], degraded: true }
  }
}

export function dedupeByStableFactKey<T extends { stableFactKey?: string; code?: string; quote?: string; message?: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const it of Array.isArray(items) ? items : []) {
    if (!it) continue
    const key = it.stableFactKey || makeStableFactKey('goal', String(it.code ?? ''), String(it.quote || it.message || ''))
    if (seen.has(key)) continue
    seen.add(key)
    out.push(it)
  }
  return out
}

export function llmFindingToDraft(chapterId: number, item: LlmGoalFinding, content = ''): GoalFindingDraft {
  const stableFactKey = makeStableFactKey('goal', item.code, item.quote || item.message)
  const quote = item.quote
  const sectionRef = quote ? (sectionRefFor(content, quote) || 'para-1@0') : 'para-1@0'
  return {
    module: 'goal',
    code: item.code,
    severity: item.severity,
    message: item.message,
    quote,
    fixHint: item.fixHint,
    evidenceMissing: item.evidenceMissing,
    findingId: makeFindingId(chapterId, stableFactKey),
    stableFactKey,
    sectionRef
  }
}

/**
 * 确定性结论优先：保留 deterministic 原条目（不改任何既有字段），仅追加 LLM 独有且 stableFactKey 不重复的新条目，
 * 新条目附 `source:'llm'` 以便落库/回执区分；LLM 条目 quote 合法性已在 normalizeGoalCheckLlm 中校验（或无 quote 的缺证据型）。
 */
export function mergeGoalCheckResults(
  deterministic: GoalFindingDraft[],
  llmItems: LlmGoalFinding[],
  chapterId: number,
  content = ''
): MergedGoalFinding[] {
  const base: MergedGoalFinding[] = dedupeByStableFactKey(Array.isArray(deterministic) ? deterministic : [])
  const existing = new Set(base.map((d) => d.stableFactKey || makeStableFactKey('goal', String(d.code ?? ''), String(d.quote || d.message || ''))))
  const out: MergedGoalFinding[] = [...base]
  for (const it of Array.isArray(llmItems) ? llmItems : []) {
    const draft = llmFindingToDraft(chapterId, it, content)
    if (existing.has(draft.stableFactKey)) continue
    existing.add(draft.stableFactKey)
    out.push({ ...draft, source: 'llm' })
  }
  return out
}

// 集成点（待接线，本轮不动路由）：
// 1) services/review/chapterGoalFreeze.ts 的 runChapterGoalCheck(db, novelId, chapterId, opts) 增加 opts.useLlm?: boolean（缺省 false）；
//    useLlm !== true 时完全走现有 checkGoalAgainstContent，零行为变化。
// 2) routes/review.ts:192-199（POST /:novelId/review/goal-check）把 body.useLlm 透传到 opts；
//    useLlm=true 时在 runChapterGoalCheck 内先取确定性 findings，再调用本模块：
//      deps = {
//        getTemplate: (t) => getPromptTemplate(db, t, REVIEW_CLOSED_LOOP_PROMPT_SEEDS.review_goal_freeze),
//        callJson: (messages, ctx) => callLlmJson(db, 'review', { novelId, messages, maxTokens: 2048 }, (o) => o, 'review-goal-freeze')
//      }
//      merged = mergeGoalCheckResults(deterministic, result.items, chapterId, content)
//    落库沿用 chapterGoalFreeze.ts:244-272 的 INSERT（LLM 独有条仍以 source='goal_freeze' 或按需扩为 'goal_freeze_llm' 由路由层决定；
//    如需在计数里区分，可在 counts_json 追加 `llmAdded` 数值）。
// 3) 失败语义：checkGoalWithLlmWithDeps 不抛错，degraded:true 时回退确定性 findings；响应可加 `degraded: boolean`，HTTP 200 不得 500。
// 4) 本模块不写库、不改 snapshot；是否持久化由路由层决定（默认建议 persist 保持现有语义）。
