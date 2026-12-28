// 战役九（暂存，待集成）：analyze_batch（参考作品分批分析）LLM 分支核心（依赖注入，不直连 DB/路由）
// 基线：server/src/services/reference/analyze.ts（9c78c95）
//   - RawBatch/RefObservation/RefHypothesis/RawMechanism（analyze.ts:5-12）
//   - 批次证据范围校验：analyze.ts:163-168（机制卡 evidenceQuote 必须落在本批 [start,end) 且逐字匹配）
//   - validateMechanismEvidence：analyze.ts:54-63（非空 / ≤300 字 / offset 为合法整数 / slice 逐字相等）
// 提示词资产：analyze_batch（prompts/seedAssets.ts:234-241 ANALYZE_PROMPT；db/seed.ts:561-564 声明变量契约）
// 真实模板变量：${batch}、${range}、${prior}；输出严格 JSON：{observations[],hypotheses[],mechanisms[]}。
// 校验不过/LLM 抛错 → 回退 deterministic() + degraded:true，绝不抛、不写库。
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import type { RawBatch, RawMechanism, RefHypothesis, RefObservation } from './analyze.ts'

export const ANALYZE_BATCH_TASK_TYPE = 'analyze_batch'
export const ANALYZE_MAX_QUOTE_CHARS = 300
export const ANALYZE_DEFAULT_PRIOR = '（无前序批次摘要；上下文不完整，仅依据本批正文分析）'
export const ANALYZE_OBSERVATION_KINDS = ['event', 'disclosure', 'knowledge', 'relationship', 'rhythm'] as const

export const ANALYZE_BATCH_ERRORS = {
  parse: 'parse_failed',
  notObject: 'not_object',
  missingField: 'missing_field',
  noMechanismEvidence: 'no_mechanism_evidence',
  outOfRange: 'out_of_range',
  evidenceTooLong: 'evidence_too_long',
  evidenceMismatch: 'evidence_mismatch',
  llmError: 'llm_error'
} as const
export type AnalyzeBatchErrorCode = (typeof ANALYZE_BATCH_ERRORS)[keyof typeof ANALYZE_BATCH_ERRORS]

export interface AnalyzeBatchMessage {
  role: 'system' | 'user'
  content: string
}

export interface AnalyzeBatchRangeLabel {
  chapterFrom?: number
  chapterTo?: number
  fromChapter?: number
  toChapter?: number
  from?: number
  to?: number
}

export interface AnalyzeBatchPromptInput {
  batch: string
  range?: string | AnalyzeBatchRangeLabel
  prior?: string
}

/** 批范围校验上下文（对应基线 analyze.ts:157-172）：
 *  - 优先 { text, start, end }：与基线 runReferenceAnalysis 一致（text.indexOf(quote, start) 并验 [start,end)）；
 *  - 否则 { batchText }：在批正文内 indexOf；两者都不给时只做非空与 ≤300 字校验。 */
export interface AnalyzeBatchRange {
  text?: string
  batchText?: string
  start?: number
  end?: number
  chapterIndex?: number
}

export interface NormalizeAnalyzeBatchResult {
  batch: RawBatch | null
  reason: AnalyzeBatchErrorCode | null
}

export interface AnalyzeBatchInput extends AnalyzeBatchPromptInput {
  batchRange?: AnalyzeBatchRange
  label?: string
}

export interface AnalyzeBatchDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: AnalyzeBatchMessage[], ctx: { taskType: string; label: string }) => Promise<unknown>
  deterministic: () => RawBatch
}

export interface AnalyzeBatchResult {
  batch: RawBatch
  degraded: boolean
  reason?: AnalyzeBatchErrorCode
}

export interface AnalyzeBatchItem {
  index: number
  chapterFrom: number
  chapterTo: number
  start: number
  end: number
  chars?: number
  batchText?: string
  prior?: string
}

export interface AnalyzeBatchesOptions {
  fullText?: string
  prior?: string
  labelPrefix?: string
  /** 逐批确定性回退（绑定当前批）；缺省回退 deps.deterministic()。 */
  deterministic?: (item: AnalyzeBatchItem) => RawBatch
}

export interface AnalyzeBatchOutcome {
  index: number
  batch: RawBatch
  degraded: boolean
  reason?: AnalyzeBatchErrorCode
}

export interface AnalyzeBatchesResult {
  results: AnalyzeBatchOutcome[]
  degradedBatches: number[]
  degradedCount: number
  total: number
  allDegraded: boolean
}

const REQUIRED_MECHANISM_FIELDS = [
  'title', 'observation', 'explanation', 'expectation', 'choicesConsequences',
  'conditions', 'failures', 'questions', 'noCopy'
] as const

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

function nonEmptyString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function rawString(v: unknown): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v)
}

function intOrNull(v: unknown): number | null {
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return Math.trunc(n)
}

function formatAnalyzeRange(range: AnalyzeBatchPromptInput['range']): string {
  if (typeof range === 'string') return range.trim()
  const obj = asRecord(range)
  if (!obj) return '（未提供章节范围）'
  const from = intOrNull(obj.chapterFrom ?? obj.fromChapter ?? obj.from)
  const to = intOrNull(obj.chapterTo ?? obj.toChapter ?? obj.to)
  if (from !== null && to !== null) return from === to ? `第${from}章` : `第${from}-${to}章`
  if (from !== null) return `第${from}章起`
  if (to !== null) return `至第${to}章`
  return '（未提供章节范围）'
}

function checkEvidenceQuote(quote: string, range?: AnalyzeBatchRange): AnalyzeBatchErrorCode | null {
  if (!quote.trim()) return ANALYZE_BATCH_ERRORS.noMechanismEvidence
  if (quote.length > ANALYZE_MAX_QUOTE_CHARS) return ANALYZE_BATCH_ERRORS.evidenceTooLong
  if (!range) return null
  if (typeof range.text === 'string') {
    const start = intOrNull(range.start) ?? 0
    const off = range.text.indexOf(quote, start)
    const end = intOrNull(range.end)
    if (off < start || (end !== null && off >= end)) return ANALYZE_BATCH_ERRORS.outOfRange
    if (!Number.isInteger(off) || off < 0 || range.text.slice(off, off + quote.length) !== quote) {
      return ANALYZE_BATCH_ERRORS.evidenceMismatch
    }
    return null
  }
  if (typeof range.batchText === 'string') {
    const off = range.batchText.indexOf(quote)
    if (off < 0) return ANALYZE_BATCH_ERRORS.outOfRange
    if (range.batchText.slice(off, off + quote.length) !== quote) return ANALYZE_BATCH_ERRORS.evidenceMismatch
    return null
  }
  return null
}

function normalizeObservations(v: unknown, chapterIndex: number): { list: RefObservation[] | null; reason: AnalyzeBatchErrorCode | null } {
  if (v === undefined || v === null) return { list: [], reason: null }
  if (!Array.isArray(v)) return { list: null, reason: ANALYZE_BATCH_ERRORS.missingField }
  const list: RefObservation[] = []
  for (const item of v) {
    const o = asRecord(item)
    if (!o) continue
    const summary = nonEmptyString(o.summary)
    if (!summary) continue
    const kind = nonEmptyString(o.kind) || 'event'
    const ci = intOrNull(o.chapterIndex)
    list.push({
      kind,
      summary,
      evidenceQuote: rawString(o.evidenceQuote),
      chapterIndex: ci ?? chapterIndex
    })
  }
  return { list, reason: null }
}

function normalizeHypotheses(v: unknown): { list: RefHypothesis[] | null; reason: AnalyzeBatchErrorCode | null } {
  if (v === undefined || v === null) return { list: [], reason: null }
  if (!Array.isArray(v)) return { list: null, reason: ANALYZE_BATCH_ERRORS.missingField }
  const list: RefHypothesis[] = []
  for (const item of v) {
    const h = asRecord(item)
    if (!h) continue
    const text = nonEmptyString(h.text)
    if (!text) continue
    list.push({ text, basis: nonEmptyString(h.basis) })
  }
  return { list, reason: null }
}

function normalizeMechanisms(v: unknown, range?: AnalyzeBatchRange): { list: RawMechanism[] | null; reason: AnalyzeBatchErrorCode | null } {
  if (!Array.isArray(v)) return { list: null, reason: ANALYZE_BATCH_ERRORS.missingField }
  if (v.length === 0) return { list: null, reason: ANALYZE_BATCH_ERRORS.noMechanismEvidence }
  const list: RawMechanism[] = []
  for (const item of v) {
    const m = asRecord(item)
    if (!m) return { list: null, reason: ANALYZE_BATCH_ERRORS.missingField }
    const evidenceQuote = rawString(m.evidenceQuote)
    if (!evidenceQuote.trim()) return { list: null, reason: ANALYZE_BATCH_ERRORS.noMechanismEvidence }
    const fields: Record<string, string> = {}
    for (const key of REQUIRED_MECHANISM_FIELDS) {
      const val = nonEmptyString(m[key])
      if (!val) return { list: null, reason: ANALYZE_BATCH_ERRORS.missingField }
      fields[key] = val
    }
    const err = checkEvidenceQuote(evidenceQuote, range)
    if (err) return { list: null, reason: err }
    list.push({
      title: fields.title,
      observation: fields.observation,
      explanation: fields.explanation,
      expectation: fields.expectation,
      choicesConsequences: fields.choicesConsequences,
      conditions: fields.conditions,
      failures: fields.failures,
      questions: fields.questions,
      noCopy: fields.noCopy,
      evidenceQuote
    })
  }
  return { list, reason: null }
}

/** 容错解析 LLM 输出并归一为基线 RawBatch（结构同 analyzeBatchDeterministic 返回值）。
 * 不合法返回 {batch:null, reason}；不会修改入参。 */
export function normalizeAnalyzeBatchLlm(raw: unknown, batchRange?: AnalyzeBatchRange): NormalizeAnalyzeBatchResult {
  const parsed = parseLoose(raw)
  if (parsed === null || parsed === undefined) {
    return { batch: null, reason: typeof raw === 'string' ? ANALYZE_BATCH_ERRORS.parse : ANALYZE_BATCH_ERRORS.notObject }
  }
  let root = asRecord(parsed)
  if (!root) return { batch: null, reason: ANALYZE_BATCH_ERRORS.notObject }
  if (!('mechanisms' in root) && !('observations' in root) && !('hypotheses' in root)) {
    const wrapped = asRecord(root.batch)
    if (wrapped) root = wrapped
  }
  const chapterIndex = intOrNull(batchRange?.chapterIndex) ?? 1
  const observations = normalizeObservations(root.observations, chapterIndex)
  if (!observations.list) return { batch: null, reason: observations.reason ?? ANALYZE_BATCH_ERRORS.missingField }
  const hypotheses = normalizeHypotheses(root.hypotheses)
  if (!hypotheses.list) return { batch: null, reason: hypotheses.reason ?? ANALYZE_BATCH_ERRORS.missingField }
  const mechanisms = normalizeMechanisms(root.mechanisms, batchRange)
  if (!mechanisms.list) return { batch: null, reason: mechanisms.reason ?? ANALYZE_BATCH_ERRORS.missingField }
  return {
    batch: { observations: observations.list, hypotheses: hypotheses.list, mechanisms: mechanisms.list },
    reason: null
  }
}

export function buildAnalyzeBatchMessages(template: string, input: AnalyzeBatchPromptInput): AnalyzeBatchMessage[] {
  const content = renderPromptTemplate(String(template ?? ''), {
    batch: rawString(input?.batch),
    range: formatAnalyzeRange(input?.range),
    prior: nonEmptyString(input?.prior) || ANALYZE_DEFAULT_PRIOR
  })
  return [{ role: 'user', content }]
}

function safeDeterministic(deps: AnalyzeBatchDeps): RawBatch {
  try {
    const r = deps.deterministic()
    if (r && Array.isArray(r.observations) && Array.isArray(r.hypotheses) && Array.isArray(r.mechanisms)) return r
    if (r) return { observations: r.observations ?? [], hypotheses: r.hypotheses ?? [], mechanisms: r.mechanisms ?? [] }
  } catch { /* deterministic 自身抛错也不外溢 */ }
  return { observations: [], hypotheses: [], mechanisms: [] }
}

export async function analyzeBatchWithLlmWithDeps(
  deps: AnalyzeBatchDeps,
  batchInput: AnalyzeBatchInput
): Promise<AnalyzeBatchResult> {
  const degrade = (reason: AnalyzeBatchErrorCode): AnalyzeBatchResult => ({
    batch: safeDeterministic(deps),
    degraded: true,
    reason
  })
  try {
    const template = String(deps.getTemplate(ANALYZE_BATCH_TASK_TYPE) ?? '')
    const messages = buildAnalyzeBatchMessages(template, batchInput ?? { batch: '' })
    const raw = await deps.callJson(messages, {
      taskType: ANALYZE_BATCH_TASK_TYPE,
      label: batchInput?.label ?? 'analyze-batch'
    })
    const normalized = normalizeAnalyzeBatchLlm(raw, batchInput?.batchRange)
    if (!normalized.batch) return degrade(normalized.reason ?? ANALYZE_BATCH_ERRORS.parse)
    return { batch: normalized.batch, degraded: false }
  } catch {
    return degrade(ANALYZE_BATCH_ERRORS.llmError)
  }
}

function summarizeOutcomes(results: AnalyzeBatchOutcome[]): AnalyzeBatchesResult {
  const degradedBatches = results.filter((r) => r.degraded).map((r) => r.index)
  return {
    results,
    degradedBatches,
    degradedCount: degradedBatches.length,
    total: results.length,
    allDegraded: results.length > 0 && degradedBatches.length === results.length
  }
}

function outcomeFor(index: number, r: AnalyzeBatchResult): AnalyzeBatchOutcome {
  return r.reason !== undefined
    ? { index, batch: r.batch, degraded: r.degraded, reason: r.reason }
    : { index, batch: r.batch, degraded: r.degraded }
}

function batchDepsFor(deps: AnalyzeBatchDeps, item: AnalyzeBatchItem, opts: AnalyzeBatchesOptions): AnalyzeBatchDeps {
  if (!opts.deterministic) return deps
  const fn = opts.deterministic
  return { ...deps, deterministic: () => fn(item) }
}

function promptInputFor(item: AnalyzeBatchItem, opts: AnalyzeBatchesOptions): AnalyzeBatchInput & { batchRange: AnalyzeBatchRange } {
  const batchText = typeof item.batchText === 'string'
    ? item.batchText
    : typeof opts.fullText === 'string' ? opts.fullText.slice(item.start, item.end) : ''
  const batchRange: AnalyzeBatchRange = typeof opts.fullText === 'string'
    ? { text: opts.fullText, start: item.start, end: item.end, chapterIndex: item.chapterFrom }
    : { batchText, start: item.start, end: item.end, chapterIndex: item.chapterFrom }
  return {
    batch: batchText,
    range: { chapterFrom: item.chapterFrom, chapterTo: item.chapterTo },
    prior: item.prior ?? opts.prior,
    batchRange,
    label: `${opts.labelPrefix ?? 'analyze-batch'}-${item.index}`
  }
}

async function analyzeItemSafely(
  deps: AnalyzeBatchDeps, item: AnalyzeBatchItem, opts: AnalyzeBatchesOptions
): Promise<AnalyzeBatchOutcome> {
  const itemDeps = batchDepsFor(deps, item, opts)
  try {
    const res = await analyzeBatchWithLlmWithDeps(itemDeps, promptInputFor(item, opts))
    return outcomeFor(item.index, res)
  } catch {
    return { index: item.index, batch: safeDeterministic(itemDeps), degraded: true, reason: ANALYZE_BATCH_ERRORS.llmError }
  }
}

/** runReferenceAnalysis 的可注入异步版本：逐批调用 LLM，单批失败只回退该批确定性，不中断整轮。 */
export async function analyzeBatchesWithDeps(
  deps: AnalyzeBatchDeps,
  batches: AnalyzeBatchItem[],
  opts: AnalyzeBatchesOptions = {}
): Promise<AnalyzeBatchesResult> {
  const results: AnalyzeBatchOutcome[] = []
  for (const item of Array.isArray(batches) ? batches : []) {
    results.push(await analyzeItemSafely(deps, item, opts))
  }
  return summarizeOutcomes(results)
}

/** 对上一轮失败批次重试一次；仍失败保留确定性回退，已成功批次不重复调用。 */
export async function retryFailedWithDeps(
  deps: AnalyzeBatchDeps,
  batches: AnalyzeBatchItem[],
  previous: AnalyzeBatchesResult,
  opts: AnalyzeBatchesOptions = {}
): Promise<AnalyzeBatchesResult> {
  const prevByIndex = new Map<number, AnalyzeBatchOutcome>()
  for (const r of previous?.results ?? []) prevByIndex.set(r.index, r)
  const failed = new Set<number>(previous?.degradedBatches ?? [])
  const results: AnalyzeBatchOutcome[] = []
  for (const item of Array.isArray(batches) ? batches : []) {
    const prev = prevByIndex.get(item.index)
    if (prev && !failed.has(item.index)) {
      results.push({ ...prev })
      continue
    }
    results.push(await analyzeItemSafely(deps, item, opts))
  }
  return summarizeOutcomes(results)
}

// 集成点（待接线，本轮不动路由）：
// 1) services/reference/analyze.ts:
//    - runReferenceAnalysis 改 async；opts.analyzer 放宽为
//      `(batchText: string, batchStart: number, chapterIndex: number) => RawBatch | Promise<RawBatch>`，
//      `const res = await analyzer(batchText, r.start, r.chapterFrom)`（兼容旧同步调用方，缺省仍 analyzeBatchDeterministic）。
//    - retryFailedBatches 同步改 async 与上述 opts.analyzer 类型，`await analyzer(...)`。
//    - 每批仍保留基线证据校验（analyze.ts:163-168 + validateMechanismEvidence:54-63）；失败只把该批 status 标 failed，
//      由错误信息决定 failedReason，主循环继续（不因单批异常中断整轮）。
//    推荐接法：analyzer 用 async 包装 analyzeBatchWithLlmWithDeps：
//      const { batch } = await analyzeBatchWithLlmWithDeps({
//        getTemplate: (t) => getPromptTemplate(db, t, ANALYZE_PROMPT),
//        callJson: (messages, ctx) => callLlmJson(db, 'extraction', { novelId, messages, maxTokens: 4096 }, (o) => o, ctx.label),
//        deterministic: () => analyzeBatchDeterministic(batchText, batchStart, chapterIndex)
//      }, { batch: batchText, range: { chapterFrom, chapterTo }, prior, batchRange: { text, start: r.start, end: r.end, chapterIndex: r.chapterFrom } });
//      返回的 batch 已是 RawBatch，degraded 时即确定性结果（不会抛）。
// 2) routes/campaign4.ts:131-139（POST /reference/analyze）与 :146-152（POST /reference/books/:id/retry）改 async 路由：
//    `router.post('/reference/analyze', async (req, res, next) => { try { ... res.json({ ok: true, ...(await runReferenceAnalysis(db, input)) }) } catch (err) { next(err) } })`。
//    允许可选 body.llm?: boolean 开关；缺省保持纯确定性（零行为变化）。LLM 逐批失败回退确定性，HTTP 200 不 500。
// 3) 若接入多批 LLM：用 analyzeBatchesWithDeps(sharedDeps, items, { fullText: text, deterministic: (item) => analyzeBatchDeterministic(item.batchText ?? text.slice(item.start, item.end), item.start, item.chapterFrom) })
//    汇总 degradedBatches；重试用 retryFailedWithDeps(sharedDeps, items, previousResult, opts)。
// 4) 调用 LLM 的 callLlmJson 位于 services/jsonSafe.ts:27；其 taskType 取 db/seed.ts:15-25 的 TASK_TYPES 联合（不含 'analyze_batch'），
//    拆书分析建议传 'extraction'（或 'analysis'）；提示词资产 task_type='analyze_batch' 仅用于 getPromptTemplate。
