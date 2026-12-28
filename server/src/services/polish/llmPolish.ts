// 战役九（暂存，待集成）：润色三批 LLM 分支核心（依赖注入，不直连 DB / 路由）
// 复用战役四/五已种入的 polish_expression / polish_rhythm / polish_platform 提示词资产（变量：${content}，platform 另有 ${platformProfile}）；
// 失败一律回退确定性结果并带 degraded:true，不抛错；保真失败/长度越界同样回退。
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'

export type PolishBatchKind = 'expression' | 'rhythm' | 'platform'

export const POLISH_TASK_TYPES: Record<PolishBatchKind, string> = {
  expression: 'polish_expression',
  rhythm: 'polish_rhythm',
  platform: 'polish_platform'
}

export const POLISH_BATCH_KINDS: PolishBatchKind[] = ['expression', 'rhythm', 'platform']
export const POLISH_DEFAULT_MAX_TOKENS = 4096
/** 相对参考正文的长度安全区间（基线确定性链路无长度门槛，这里为 LLM 输出自定防护，可在集成时调） */
export const POLISH_LENGTH_RATIO = { min: 0.5, max: 1.5 } as const

export interface PolishBatchInput {
  chapterId?: number
  content: string
  before?: string
}

export interface PolishMessage {
  role: 'system' | 'user'
  content: string
}

export interface PolishCallContext {
  taskType: string
  batchKind: PolishBatchKind
  chapterId?: number
}

export interface FidelityLike {
  ok: boolean
  reason?: string
}

export interface LlmPolishDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: PolishMessage[], ctx: PolishCallContext) => Promise<unknown>
  platformProfile?: string
  checkFidelity?: (before: string, after: string) => FidelityLike
}

export interface LlmPolishResult {
  content: string
  degraded: boolean
  reason?: string
  batchKind: PolishBatchKind
}

export interface PolishLengthBounds {
  minRatio?: number
  maxRatio?: number
}

export function isPolishBatchKind(v: unknown): v is PolishBatchKind {
  return v === 'expression' || v === 'rhythm' || v === 'platform'
}

export function buildPolishMessages(
  template: string,
  batch: PolishBatchInput,
  kind: PolishBatchKind,
  platformProfile?: string
): PolishMessage[] {
  const vars: Record<string, string> = {
    content: String(batch?.content ?? batch?.before ?? '')
  }
  if (kind === 'platform') {
    vars.platformProfile = String(platformProfile ?? '').trim() || '未指定（保持通用格式，不套用特定平台规则）'
  } else if (typeof platformProfile === 'string' && platformProfile.trim()) {
    vars.platformProfile = platformProfile.trim()
  }
  return [{ role: 'user', content: renderPromptTemplate(String(template ?? ''), vars) }]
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

export function normalizePolishOutput(raw: unknown, _beforeContent: string): string | null {
  const parsed = parseLoose(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const content = (parsed as Record<string, unknown>).content
  if (typeof content !== 'string' || content.trim().length === 0) return null
  return content
}

export function lengthRatioOf(before: string, after: string): number {
  const b = String(before ?? '').length
  const a = String(after ?? '').length
  if (b <= 0) return a > 0 ? Number.POSITIVE_INFINITY : 1
  return a / b
}

export async function polishBatchWithLlm(
  deps: LlmPolishDeps,
  batch: PolishBatchInput,
  kind: PolishBatchKind,
  bounds: PolishLengthBounds = {}
): Promise<LlmPolishResult> {
  const fallback = String(batch?.before ?? batch?.content ?? '')
  const input = String(batch?.content ?? fallback)
  if (!isPolishBatchKind(kind)) return { content: fallback, degraded: true, reason: 'unknown_batch_kind', batchKind: kind }
  const taskType = POLISH_TASK_TYPES[kind]
  try {
    const template = String(deps.getTemplate(taskType) ?? '')
    const messages = buildPolishMessages(template, { ...batch, content: input }, kind, deps.platformProfile)
    const raw = await deps.callJson(messages, { taskType, batchKind: kind, chapterId: batch?.chapterId })
    const text = normalizePolishOutput(raw, fallback)
    if (text === null) return { content: fallback, degraded: true, reason: 'invalid_output', batchKind: kind }
    const minRatio = Number.isFinite(Number(bounds.minRatio)) ? Number(bounds.minRatio) : POLISH_LENGTH_RATIO.min
    const maxRatio = Number.isFinite(Number(bounds.maxRatio)) ? Number(bounds.maxRatio) : POLISH_LENGTH_RATIO.max
    const ratio = lengthRatioOf(fallback, text)
    if (ratio < minRatio || ratio > maxRatio) return { content: fallback, degraded: true, reason: 'length_out_of_range', batchKind: kind }
    if (typeof deps.checkFidelity === 'function') {
      const f = deps.checkFidelity(fallback, text)
      if (!f || f.ok !== true) return { content: fallback, degraded: true, reason: f?.reason || 'fidelity_failed', batchKind: kind }
    }
    return { content: text, degraded: false, batchKind: kind }
  } catch {
    return { content: fallback, degraded: true, reason: 'llm_error', batchKind: kind }
  }
}

// 集成点（待接线，本轮不动路由）：
// 1) routes/polish.ts:31-51（POST /:novelId/chapters/:chapterId/polish/preview）与 :53-82（/polish/apply）
//    body 增加 engine: z.enum(['rule','llm']).optional()，缺省 'rule' 时完全走现有 applyPolishBatches（零行为变化）。
// 2) engine='llm' 时按请求 batches 顺序逐个（或逐批）调用 polishBatchWithLlm：
//    deps = {
//      getTemplate: (taskType) => getPromptTemplate(db, taskType, FALLBACK[taskType]),
//      callJson: (messages, ctx) => callLlmJson(db, 'extraction', { novelId, messages, maxTokens: 4096 }, (o) => o, `polish-${ctx.batchKind}`),
//      platformProfile: buildPlatformBrief(db, profile),   // 仅 platform 批需要（publishKit.ts:143-147）
//      checkFidelity: (before, after) => checkFidelity(before, after, protectedFor(novelId))  // 返回 FidelityReport（含 ok）
//    }
//    多批同时选时按 POLISH_BATCHES 顺序串行处理，下一批的输入为上一批输出；任一批 degraded → 该批保留其 fallback。
// 3) preview 响应加 `engine: 'rule'|'llm'` 与 `degraded: boolean`（任一批降级即 true）、`reasons?: string[]`；
//    apply 的 engine='llm' 路径失败/降级时回退为确定性 applyPolishBatches 结果（保持 changed/versionId/fidelity 既有字段），
//    降级批次不得写库（或只写最终未降级结果），并避免 LLM 输出绕过 checkFidelity 直接落库。
// 4) 失败语义统一：回退既有确定性结果 + degraded:true，HTTP 200，不得 500。
