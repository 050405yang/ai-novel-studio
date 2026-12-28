// 战役九（暂存，待集成）：开篇三章方案 LLM 分支核心（依赖注入，不直连 DB/路由）
// 复用战役七已种入的 opening_plan 提示词资产（真实变量：${title}、${framing}、${template}、${templateBeats}、${wordTarget}、${chapters}）；
// 结构校验不过/LLM 抛错 → 回退 fallback() + degraded:true，绝不抛、不写库。
import { HOOK_TYPES } from '../../data/hookTypes.ts'
import { renderPromptTemplate } from '../../prompts/promptAsset.ts'
import type { OpeningChapterPlan, OpeningPlanData, OpeningTemplate } from './openingPlan.ts'

export const OPENING_PLAN_CHAPTER_COUNT = 3

export const OPENING_PLAN_ERRORS = {
  parse: 'parse_failed',
  notObject: 'not_object',
  chaptersNotArray: 'chapters_not_array',
  chapterCount: 'chapter_count_not_3',
  chapterNotObject: 'chapter_not_object',
  invalidChapterNo: 'invalid_chapter_no',
  missingTitle: 'missing_title',
  missingPositioning: 'missing_positioning',
  mustIncludeEmpty: 'must_include_empty',
  invalidOpeningHook: 'invalid_opening_hook_type',
  invalidEndingHook: 'invalid_ending_hook_type',
  invalidWordTarget: 'invalid_word_target',
  invalidConflictLevel: 'invalid_conflict_level'
} as const
export type OpeningPlanErrorCode = (typeof OPENING_PLAN_ERRORS)[keyof typeof OPENING_PLAN_ERRORS] | 'llm_error'

export const OPEN_HOOK_IDS: string[] = HOOK_TYPES.filter((t) => t.side === 'open').map((t) => t.id)
export const CLOSE_HOOK_IDS: string[] = HOOK_TYPES.filter((t) => t.side === 'close' && t.id !== 'none').map((t) => t.id)

export interface OpeningPlanMessage {
  role: 'system' | 'user'
  content: string
}

export interface OpeningPlanPromptInput {
  title: string
  framing: string
  templateName: string
  templateBeats: string | string[]
  wordTarget: number
  chapters?: string | Array<{ chapterNo?: number; title?: string }>
}

export interface OpeningPlanNormalizeContext {
  template?: Pick<OpeningTemplate, 'id' | 'name'>
  templateId?: string
  templateName?: string
  generatedAt?: string
  chapterIds?: Array<number | null>
}

export interface NormalizeOpeningPlanResult {
  plan: OpeningPlanData | null
  reason: OpeningPlanErrorCode | null
}

export interface OpeningPlanDeps {
  getTemplate: (taskType: string) => string
  callJson: (messages: OpeningPlanMessage[], ctx: { taskType: string; label: string }) => Promise<unknown>
  fallback: () => OpeningPlanData
}

export interface DraftOpeningPlanParams {
  title: string
  framing: string
  template: Pick<OpeningTemplate, 'id' | 'name' | 'beats'>
  wordTarget: number
  chapters?: string | Array<{ chapterNo?: number; title?: string }>
  chapterIds?: Array<number | null>
}

export interface DraftOpeningPlanResult {
  plan: OpeningPlanData
  degraded: boolean
  reason?: OpeningPlanErrorCode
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

function nonEmptyString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function mustIncludeList(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
}

function intInRange(v: unknown, min: number, max: number): number | null {
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  const i = Math.round(n)
  return i >= min && i <= max ? i : null
}

/** 纯结构校验：返回 null 表示通过，否则返回错误码（见 OPENING_PLAN_ERRORS）。 */
export function openingPlanStructureError(obj: unknown): OpeningPlanErrorCode | null {
  const root = asRecord(obj)
  if (!root) return OPENING_PLAN_ERRORS.notObject
  if (!Array.isArray(root.chapters)) return OPENING_PLAN_ERRORS.chaptersNotArray
  const chapters = root.chapters as unknown[]
  if (chapters.length !== OPENING_PLAN_CHAPTER_COUNT) return OPENING_PLAN_ERRORS.chapterCount
  const nos = new Set<number>()
  for (const rawCh of chapters) {
    const ch = asRecord(rawCh)
    if (!ch) return OPENING_PLAN_ERRORS.chapterNotObject
    const no = intInRange(ch.chapterNo, 1, OPENING_PLAN_CHAPTER_COUNT)
    if (no === null || nos.has(no)) return OPENING_PLAN_ERRORS.invalidChapterNo
    nos.add(no)
    if (!nonEmptyString(ch.title)) return OPENING_PLAN_ERRORS.missingTitle
    if (!nonEmptyString(ch.positioning)) return OPENING_PLAN_ERRORS.missingPositioning
    if (mustIncludeList(ch.mustInclude).length === 0) return OPENING_PLAN_ERRORS.mustIncludeEmpty
    if (!OPEN_HOOK_IDS.includes(nonEmptyString(ch.openingHookType))) return OPENING_PLAN_ERRORS.invalidOpeningHook
    if (!CLOSE_HOOK_IDS.includes(nonEmptyString(ch.endingHookType))) return OPENING_PLAN_ERRORS.invalidEndingHook
    const wt = Number(ch.wordTarget)
    if (!Number.isFinite(wt) || wt < 100 || wt > 50000) return OPENING_PLAN_ERRORS.invalidWordTarget
    if (intInRange(ch.conflictLevel, 1, 5) === null) return OPENING_PLAN_ERRORS.invalidConflictLevel
  }
  for (let i = 1; i <= OPENING_PLAN_CHAPTER_COUNT; i++) if (!nos.has(i)) return OPENING_PLAN_ERRORS.invalidChapterNo
  return null
}

/**
 * 校验并规范化 LLM 返回的三章规划。结构不合法 → `{plan:null, reason}`；合法 → 组装为基线 `OpeningPlanData`
 * （chapterId 取 ctx.chapterIds[i] 或 null；按 chapterNo 升序排；title/positioning 截断 120/300 字；mustInclude 上限 8 条）。
 */
export function normalizeOpeningPlanLlm(raw: unknown, ctx: OpeningPlanNormalizeContext = {}): NormalizeOpeningPlanResult {
  const parsed = parseLoose(raw)
  if (parsed === null || parsed === undefined) return { plan: null, reason: OPENING_PLAN_ERRORS.parse }
  const err = openingPlanStructureError(parsed)
  if (err) return { plan: null, reason: err }
  const root = asRecord(parsed)!
  const chapters = (root.chapters as Array<Record<string, unknown>>)
    .map((ch) => ({
      chapterNo: intInRange(ch.chapterNo, 1, OPENING_PLAN_CHAPTER_COUNT)!,
      title: nonEmptyString(ch.title).slice(0, 120),
      positioning: nonEmptyString(ch.positioning).slice(0, 300),
      mustInclude: mustIncludeList(ch.mustInclude).slice(0, 8).map((s) => s.slice(0, 160)),
      openingHookType: nonEmptyString(ch.openingHookType),
      endingHookType: nonEmptyString(ch.endingHookType),
      wordTarget: Math.round(Number(ch.wordTarget)),
      conflictLevel: intInRange(ch.conflictLevel, 1, 5)!
    }))
    .sort((a, b) => a.chapterNo - b.chapterNo)
  const chapterIds = Array.isArray(ctx.chapterIds) ? ctx.chapterIds : []
  const planChapters: OpeningChapterPlan[] = chapters.map((ch) => {
    const idRaw = chapterIds[ch.chapterNo - 1]
    const chapterId = typeof idRaw === 'number' && Number.isFinite(idRaw) ? idRaw : null
    return { ...ch, chapterId }
  })
  const templateId = ctx.template?.id ?? ctx.templateId ?? nonEmptyString(root.templateId)
  const templateName = ctx.template?.name ?? ctx.templateName ?? ''
  return {
    plan: {
      templateId,
      templateName,
      generatedAt: ctx.generatedAt ?? new Date().toISOString(),
      chapters: planChapters
    },
    reason: null
  }
}

export function buildOpeningPlanMessages(template: string, input: OpeningPlanPromptInput): OpeningPlanMessage[] {
  const beats = Array.isArray(input?.templateBeats) ? input.templateBeats.join('；') : String(input?.templateBeats ?? '')
  let chaptersText = ''
  if (typeof input?.chapters === 'string') chaptersText = input.chapters.trim()
  else if (Array.isArray(input?.chapters)) {
    chaptersText = input.chapters.map((c, i) => `第${Number.isFinite(Number(c?.chapterNo)) ? Math.floor(Number(c.chapterNo)) : i + 1}章 ${String(c?.title ?? '').trim()}`.trim()).join('；')
  }
  const content = renderPromptTemplate(String(template ?? ''), {
    title: String(input?.title ?? ''),
    framing: String(input?.framing ?? ''),
    template: String(input?.templateName ?? ''),
    templateBeats: beats,
    wordTarget: String(input?.wordTarget ?? ''),
    chapters: chaptersText || '（暂无章节，仅做规划）'
  })
  return [{ role: 'user', content }]
}

export async function draftOpeningPlanLlmWithDeps(
  deps: OpeningPlanDeps,
  params: DraftOpeningPlanParams
): Promise<DraftOpeningPlanResult> {
  const tpl = params?.template
  if (!tpl || !tpl.id) return { plan: deps.fallback(), degraded: true, reason: 'llm_error' }
  try {
    const template = String(deps.getTemplate('opening_plan') ?? '')
    const messages = buildOpeningPlanMessages(template, {
      title: params.title,
      framing: params.framing,
      templateName: tpl.name,
      templateBeats: tpl.beats,
      wordTarget: params.wordTarget,
      chapters: params.chapters
    })
    const raw = await deps.callJson(messages, { taskType: 'opening_plan', label: 'opening-plan' })
    const normalized = normalizeOpeningPlanLlm(raw, {
      template: { id: tpl.id, name: tpl.name },
      templateId: tpl.id,
      templateName: tpl.name,
      chapterIds: params.chapterIds
    })
    if (!normalized.plan) {
      return { plan: deps.fallback(), degraded: true, ...(normalized.reason ? { reason: normalized.reason } : {}) }
    }
    return { plan: normalized.plan, degraded: false }
  } catch {
    return { plan: deps.fallback(), degraded: true, reason: 'llm_error' }
  }
}

// 集成点（待接线，本轮不动路由）：
// 1) routes/consistency.ts:487-495（POST /:novelId/opening-plan）body 加 llm: z.boolean().optional()；
//    缺省或 llm!==true 时完全走 saveOpeningPlan(db, novelId, body.template)（零行为变化）。
// 2) llm===true 时：
//    const template = getOpeningTemplate(body.template) → 未知套路仍 400（不调模型）；
//    const lp = getLengthPolicy(db, novelId)；chapters = 取现有前三章 {chapterNo,title} + chapterIds；
//    const r = await draftOpeningPlanLlmWithDeps({
//      getTemplate: (t) => getPromptTemplate(db, t, CAMPAIGN7_PROMPT_SEEDS.opening_plan),
//      callJson: (messages, ctx) => callLlmJson(db, 'planning', { novelId, messages, maxTokens: 2048 }, (o) => o, 'opening-plan'),
//      fallback: () => buildOpeningPlanData(db, novelId, body.template)
//    }, { title: novel.title, framing: ..., template, wordTarget: lp.target, chapters, chapterIds })
//    成功：把 r.plan 写入 novel.opening_plan_json（同 saveOpeningPlan 的 UPDATE，或加 saveOpeningPlanData(db, novelId, plan) 小助手）；
//    降级：使用 r.plan（即 fallback 的 buildOpeningPlanData 结果）保存，响应追加 degraded: r.degraded、planSource: r.degraded ? 'rule' : 'ai'、reason?。
// 3) 失败一律回退确定性方案 + degraded:true，HTTP 200 不 500；响应保留现有字段 {ok, novelId, saved, plan, suggestions}。
