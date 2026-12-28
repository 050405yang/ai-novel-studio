// 战役九（暂存，待集成）：审读发现 → 按段修稿合同 LLM 分支核心（依赖注入，不直连 DB/路由）
// 复用战役六已种入的 review_fix 提示词资产（真实变量：${content}、${findings}、${authorGuidance}、${segments}）；
// 输出同构 RevisionContract；失败/非法/preview 不过 → 回退调用方 fallback() + degraded:true，绝不抛、不写库。
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import type { ContractIssue, RevisionContract, RevisionInstruction } from './revisionContract.ts'

export const REVISION_LLM_ACTIONS = ['replace', 'insert_after', 'delete'] as const
export type RevisionLlmAction = (typeof REVISION_LLM_ACTIONS)[number]

export const REVISION_LLM_ERRORS = {
  parse: 'parse_failed',
  notObject: 'not_object',
  emptyContract: 'empty_contract',
  missingField: 'missing_field',
  authorGuidanceSkipped: 'author_guidance_skipped',
  llmError: 'llm_error',
  previewFailed: 'preview_failed'
} as const
export type RevisionLlmErrorCode = (typeof REVISION_LLM_ERRORS)[keyof typeof REVISION_LLM_ERRORS] | string

export interface RevisionMessage {
  role: 'system' | 'user'
  content: string
}

export interface RevisionFindingRef {
  findingId?: string
  severity?: string
  message?: string
  quote?: string
  fixHint?: string
}

export interface RevisionContractPromptInput {
  content: string
  findings?: RevisionFindingRef[] | string
  authorGuidance?: string
  segments?: string | Array<number | string>
}

export interface DroppedInstruction {
  index: number
  reason: 'invalid_target' | 'invalid_action' | 'missing_text' | 'skip_reason_required'
}

export interface NormalizeRevisionContractResult {
  contract: RevisionContract | null
  reason: RevisionLlmErrorCode | null
  dropped: DroppedInstruction[]
  droppedRefs: string[]
  shapeErrors: ContractIssue[]
}

export interface RevisionContractDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: RevisionMessage[], ctx: { taskType: string; label: string }) => Promise<unknown>
  preview?: (contract: RevisionContract) => { ok: boolean; reason?: string }
  fallback: () => RevisionContract
  findingsRef?: string[]
}

export interface DraftRevisionContractResult {
  contract: RevisionContract
  degraded: boolean
  reason?: RevisionLlmErrorCode
  dropped: DroppedInstruction[]
  droppedRefs: string[]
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

function parseTarget(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw
  if (typeof raw === 'string') {
    const m = raw.trim().match(/^\[?\s*(\d+)\s*\]?$/)
    if (m) { const n = Number(m[1]); return n > 0 ? n : null }
  }
  return null
}

function asBool(v: unknown): boolean {
  return v === true || v === 1 || v === 'true' || v === '1'
}

function asLinked(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean)
  if (typeof v === 'string' && v.trim()) return [v.trim()]
  return []
}

function validateInstruction(rawCh: Record<string, unknown>): { ins: RevisionInstruction | null; reason?: DroppedInstruction['reason'] } {
  const targetRaw = rawCh.target ?? rawCh.segment ?? rawCh.unit ?? rawCh.index
  const target = parseTarget(targetRaw)
  if (target === null) return { ins: null, reason: 'invalid_target' }
  const action = String(rawCh.action ?? '').trim()
  if (!(REVISION_LLM_ACTIONS as readonly string[]).includes(action)) return { ins: null, reason: 'invalid_action' }
  const skipped = asBool(rawCh.skipped)
  const text = String(rawCh.text ?? rawCh.content ?? rawCh.replacement ?? '').trim()
  const reason = String(rawCh.reason ?? '').trim()
  const evidence = String(rawCh.evidence ?? rawCh.evidenceQuote ?? '').trim()
  if (!skipped && (action === 'replace' || action === 'insert_after') && !text) return { ins: null, reason: 'missing_text' }
  if (skipped && reason.length < 2 && !evidence) return { ins: null, reason: 'skip_reason_required' }
  return {
    ins: {
      target,
      action: action as RevisionLlmAction,
      text,
      linked: asLinked(rawCh.linked ?? rawCh.linkedFindings),
      reason,
      skipped,
      evidence
    }
  }
}

/**
 * 容错解析并规范化为基线 `RevisionContract` 同构对象：
 * - 支持 `{...}`、`raw.contract` 包裹、JSON 字符串/围栏/首尾截取；
 * - authorGuidance 支持字符串或 {text|content, skipped}；skipped=true → 非法（reason `author_guidance_skipped`）；
 * - instructions 逐条校验：target 合法（1..N 或 '[n]'）、action 合法、replace/insert_after 非 skipped 需 text、skipped 需 reason(≥2)或 evidence；
 *   不合格条目**丢弃**并记入 `dropped`（不保留半残条目）；
 * - `findingsRef`（已知 findingId 列表）提供时：`linked` 中不存在的 id 被移除并记入 `droppedRefs`（条目本身保留）；
 * - 无任何有效指令且无 authorGuidance → 非法（reason `empty_contract`）。
 */
export function normalizeRevisionContractLlm(raw: unknown, findingsRef?: string[]): NormalizeRevisionContractResult {
  const parsed = parseLoose(raw)
  if (parsed === null || parsed === undefined) return { contract: null, reason: REVISION_LLM_ERRORS.parse, dropped: [], droppedRefs: [], shapeErrors: [] }
  const root = asRecord(parsed)
  if (!root) return { contract: null, reason: REVISION_LLM_ERRORS.notObject, dropped: [], droppedRefs: [], shapeErrors: [] }
  const src = asRecord(root.contract) ?? root

  let guidance = ''
  const g = src.authorGuidance ?? src.author_guidance ?? src.guidance
  if (typeof g === 'string') guidance = g.trim()
  else if (g && typeof g === 'object') {
    const go = g as Record<string, unknown>
    if (asBool(go.skipped)) return { contract: null, reason: REVISION_LLM_ERRORS.authorGuidanceSkipped, dropped: [], droppedRefs: [], shapeErrors: [] }
    guidance = String(go.text ?? go.content ?? '').trim()
  }

  const listRaw = Array.isArray(src.instructions) ? src.instructions : Array.isArray(src.segments) ? src.segments : null
  if (listRaw === null && !guidance) return { contract: null, reason: REVISION_LLM_ERRORS.missingField, dropped: [], droppedRefs: [], shapeErrors: [] }

  const dropped: DroppedInstruction[] = []
  const droppedRefs: string[] = []
  const knownRefs = Array.isArray(findingsRef) ? new Set(findingsRef.map((x) => String(x).trim()).filter(Boolean)) : null
  const instructions: RevisionInstruction[] = []
  const rawList = Array.isArray(listRaw) ? listRaw : []
  for (let i = 0; i < rawList.length; i++) {
    const o = asRecord(rawList[i])
    if (!o) { dropped.push({ index: i, reason: 'invalid_action' }); continue }
    // 与基线一致：指令把作者总体指导标成 skipped 也视为不可跳过
    const kind = String(o.kind ?? o.type ?? '')
    const skippedRaw = asBool(o.skipped)
    if (skippedRaw && (kind === 'author_guidance' || kind === 'guidance' || String(o.target ?? '') === 'authorGuidance')) {
      return { contract: null, reason: REVISION_LLM_ERRORS.authorGuidanceSkipped, dropped, droppedRefs, shapeErrors: [] }
    }
    const v = validateInstruction(o)
    if (!v.ins) { dropped.push({ index: i, reason: v.reason ?? 'invalid_action' }); continue }
    if (knownRefs) {
      const filtered: string[] = []
      for (const id of v.ins.linked) {
        if (knownRefs.has(id)) filtered.push(id)
        else droppedRefs.push(id)
      }
      v.ins.linked = filtered
    }
    instructions.push(v.ins)
  }
  if (instructions.length === 0 && !guidance) {
    return { contract: null, reason: REVISION_LLM_ERRORS.emptyContract, dropped, droppedRefs, shapeErrors: [{ code: 'EMPTY_CONTRACT', message: '合同至少包含作者总体指导或一条有效段落指令' }] }
  }
  return {
    contract: { authorGuidance: guidance, authorGuidanceSkipped: false, instructions },
    reason: null,
    dropped,
    droppedRefs,
    shapeErrors: []
  }
}

function formatFindings(findings: RevisionContractPromptInput['findings']): string {
  if (typeof findings === 'string') return findings.trim() || '（无 findings）'
  const list = Array.isArray(findings) ? findings : []
  const lines = list.map((f) => {
    const bits: string[] = []
    bits.push(`[${String(f.findingId ?? '未知')}]`)
    if (f.severity) bits.push(`(${String(f.severity)})`)
    if (f.message) bits.push(String(f.message).trim())
    if (f.quote) bits.push(`引文：「${String(f.quote).trim()}」`)
    if (f.fixHint) bits.push(`建议：${String(f.fixHint).trim()}`)
    return `- ${bits.join(' ')}`
  }).filter(Boolean)
  return lines.length ? lines.join('\n') : '（无 findings）'
}

function formatSegments(segments: RevisionContractPromptInput['segments']): string {
  if (Array.isArray(segments)) return segments.map((x) => String(x)).filter(Boolean).join('、') || '（未指定，按 findings 关联段落）'
  if (typeof segments === 'string' && segments.trim()) return segments.trim()
  return '（未指定，按 findings 关联段落）'
}

export function buildRevisionContractMessages(template: string, input: RevisionContractPromptInput): RevisionMessage[] {
  const content = renderPromptTemplate(String(template ?? ''), {
    content: String(input?.content ?? ''),
    findings: formatFindings(input?.findings),
    authorGuidance: String(input?.authorGuidance ?? '').trim() || '（未提供作者总体指导）',
    segments: formatSegments(input?.segments)
  })
  return [{ role: 'user', content }]
}

export async function draftRevisionContractWithDeps(
  deps: RevisionContractDeps,
  params: RevisionContractPromptInput
): Promise<DraftRevisionContractResult> {
  try {
    const template = String(deps.getTemplate('review_fix') ?? '')
    const messages = buildRevisionContractMessages(template, {
      content: params?.content ?? '',
      findings: params?.findings,
      authorGuidance: params?.authorGuidance,
      segments: params?.segments
    })
    const raw = await deps.callJson(messages, { taskType: 'review_fix', label: 'revision-contract' })
    const normalized = normalizeRevisionContractLlm(raw, deps.findingsRef)
    if (!normalized.contract) {
      return {
        contract: deps.fallback(), degraded: true,
        ...(normalized.reason ? { reason: normalized.reason } : {}),
        dropped: normalized.dropped, droppedRefs: normalized.droppedRefs
      }
    }
    if (typeof deps.preview === 'function') {
      const p = deps.preview(normalized.contract)
      if (!p || p.ok !== true) {
        return {
          contract: deps.fallback(), degraded: true,
          reason: p?.reason || REVISION_LLM_ERRORS.previewFailed,
          dropped: normalized.dropped, droppedRefs: normalized.droppedRefs
        }
      }
    }
    return { contract: normalized.contract, degraded: false, dropped: normalized.dropped, droppedRefs: normalized.droppedRefs }
  } catch {
    return { contract: deps.fallback(), degraded: true, reason: REVISION_LLM_ERRORS.llmError, dropped: [], droppedRefs: [] }
  }
}

// 集成点（待接线，本轮不动路由）：
// 1) routes/review.ts:254-266（POST /:novelId/chapters/:chapterId/revision/preview）body 扩可选 `autoDraft: z.boolean().optional()`，
//    或新增 POST /:novelId/chapters/:chapterId/revision/draft（返回 { contract, degraded, reason? } 供 preview/apply 沿用）。
//    缺省（无 autoDraft / 无新路由）时与基线逐字一致：只用调用方传入的 contract。
// 2) autoDraft=true 时：
//    findings = 本章未解决 findings（findingId/severity/message/quote/fixHint），findingsRef = 这些 findingId；
//    segments = findings 的 sectionRef/段号映射（可空 → 不传）；
//    deps = {
//      getTemplate: (t) => getPromptTemplate(db, t, REVIEW_CLOSED_LOOP_PROMPT_SEEDS.review_fix),
//      callJson: (messages, ctx) => callLlmJson(db, 'review', { novelId, messages, maxTokens: 4096 }, (o) => o, 'review-fix'),
//      preview: (contract) => { const p = previewRevisionContract(before, contract, protectedNamesFor(novelId)); return { ok: p.ok, reason: p.errors[0]?.code } },
//      fallback: () => 确定性合同（如 normalizeRevisionContract({ authorGuidance, instructions: findings.map(f => ({target:1, action:'replace', skipped:true, reason:`待处理：${f.message}`, linked:[f.findingId], text:'', evidence:'' })) }).contract）,
//      findingsRef
//    }
// 3) 失败/降级：返回 fallback 合同 + degraded:true（HTTP 200），preview 阶段仍按现有 previewRevisionContract 正常计算 errors/长度/保真；
//    apply 仍走既有 applyRevisionContract（不改其校验与 409/400 语义）。不写库由路由/apply 层决定。
