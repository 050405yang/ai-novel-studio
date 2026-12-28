import type { DatabaseSync } from 'node:sqlite'
import { callLlmJson } from '../jsonSafe'
import { getPromptTemplate, renderPromptTemplate } from '../../prompts/promptAsset'
import { SETTLE_PROMPT_SEEDS } from '../../prompts/seedAssets'
import type { ExtractedCandidate } from './extract'
import { parseEntityCandidates, type EntityKind } from './settleEntities'

// 战役十一（D180）：settle_chapter_summary 的 LLM 抽取
// 许可与来源（只读思路、自写实现，未复制任何代码/提示词原文/阈值表）：
// - txt2world（Apache-2.0）`chunk_plot_reader_user_prompt.txt:14-16,34-36`：章节摘要须保留剧情事件与状态变化、未结束事件不写结论 → 由既有种子模板承载，本轮不改模板；
// - storysphere（MIT）`backend/storysphere/services/extraction_service.py:32-53,350-368`：JSON 字段级宽松强转（越界夹取、缺省回落、非法整条丢弃前先逐字段宽容）→ parseChapterSummaryCandidates；
// - novel-graphrag（MIT）`novel_project/core/chapter_parser.py:439-449`：单块失败用确定性兜底、向上不抛 → 由 settleRunner 的 processSettleRunLlm 统一回退；
// - recap（无 LICENSE，仅设计参考）：超长文本先截头尾走单次摘要，不做分块二次合并 → truncateChapterContent。
//
// 战役十一（D181）：扩展 settle_foreshadow / settle_timeline_event 两类 LLM 抽取
// 许可与来源（只读思路、自写实现，未复制任何代码/提示词原文/阈值表）：
// - txt2world（Apache-2.0）`chunk_plot_reader_user_prompt.txt:14-16`（线索保留）、`compact_memory_user_prompt.txt:5,20-21`（只写输入内已有事实）→ 由既有种子模板承载，本轮不改模板；
// - storysphere（MIT）`backend/storysphere/services/extraction_service.py:147-149,170-176`（事件顺序 + 时间提示）、`:137`（只抽具名实体）→ 由既有模板与 payload 字段 title/content/timeRef 承载；
// - AI-Summary（无 LICENSE，仅设计参考）`summarize.py:214,493`（线索三态、未回收线索单独列的设计思路）→ 本轮不搬三态字段、不新增表。

const CONTENT_PRESERVE_LIMIT = 12000
const CONTENT_HEAD_CHARS = 9000
const CONTENT_TAIL_CHARS = 2000
const SUMMARY_MAX_CHARS = 120
const CONTEXT_MAX_NAMES = 40
const CONTEXT_MAX_CHARS = 1200
const QUOTE_MAX_CHARS = 300
const STRUCTURED_CONTENT_MAX_CHARS = 300
const FORESHADOW_HINT_MAX_CHARS = 120
const TIMELINE_TITLE_MAX_CHARS = 24
const TIMELINE_TIME_REF_MAX_CHARS = 40
const MAX_STRUCTURED_CANDIDATES = 3
const STRUCTURED_LLM_MAX_TOKENS = 800

export interface SettleLlmResult {
  candidates: ExtractedCandidate[]
  degraded: boolean
  reason?: string
}

export function truncateChapterContent(content: string): string {
  if (content.length <= CONTENT_PRESERVE_LIMIT) return content
  return content.slice(0, CONTENT_HEAD_CHARS) + '\n…（中略）…\n' + content.slice(-CONTENT_TAIL_CHARS)
}

function parseAliases(raw: unknown): string[] {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return Array.isArray(v) ? v.map(String).map((s) => s.trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

/** 既有名册摘要：世界书条目名/别名 + 角色名，去重、最多 40 个、总长 ≤1200 字 */
export function buildSettleContext(db: DatabaseSync, novelId: number): string {
  const seen = new Set<string>()
  const names: string[] = []
  const add = (raw: unknown): void => {
    const s = String(raw ?? '').trim()
    if (!s || seen.has(s)) return
    seen.add(s)
    names.push(s)
  }
  const entries = db.prepare('SELECT name, aliases_json FROM world_entry WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ name: string; aliases_json: string }>
  for (const e of entries) {
    add(e.name)
    for (const a of parseAliases(e.aliases_json)) add(a)
  }
  const chars = db.prepare('SELECT name FROM character WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ name: string }>
  for (const c of chars) add(c.name)
  const picked: string[] = []
  let used = 0
  for (const n of names) {
    if (picked.length >= CONTEXT_MAX_NAMES) break
    const sep = picked.length > 0 ? 1 : 0
    if (used + sep + n.length > CONTEXT_MAX_CHARS) break
    picked.push(n)
    used += sep + n.length
  }
  return picked.join('、')
}

function chapterLabel(db: DatabaseSync, novelId: number, chapterId: number): string {
  const ids = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ id: number }>
  const idx = ids.findIndex((r) => Number(r.id) === chapterId)
  const order = idx >= 0 ? idx + 1 : 1
  const row = db.prepare('SELECT title FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as { title?: string } | undefined
  return `第${order}章 ${String(row?.title ?? '').trim()}`.trim()
}

/** 宽松强转 + 逐条过滤；只收 chapter_summary；过滤后为空返回 null（交由 callLlmJson 重试/抛错） */
export function parseChapterSummaryCandidates(raw: unknown): ExtractedCandidate[] | null {
  if (!Array.isArray(raw)) return null
  const out: ExtractedCandidate[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    if (r.kind !== 'chapter_summary') continue
    const payload = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload) ? (r.payload as Record<string, unknown>) : {}
    const summary = typeof payload.summary === 'string' ? payload.summary.trim() : ''
    if (!summary) continue
    const quote = typeof r.evidenceQuote === 'string' ? r.evidenceQuote.trim() : ''
    if (!quote) continue
    const rawConf = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? r.confidence : 0.5
    out.push({
      kind: 'chapter_summary',
      op: r.op === 'add' ? 'add' : 'update',
      payload: { summary: summary.slice(0, SUMMARY_MAX_CHARS) },
      evidenceQuote: quote.slice(0, 300),
      confidence: Math.min(1, Math.max(0, rawConf))
    })
  }
  return out.length > 0 ? out : null
}

export async function extractChapterSummaryWithLlm(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  content: string
): Promise<SettleLlmResult> {
  const template = getPromptTemplate(db, 'settle_chapter_summary', SETTLE_PROMPT_SEEDS['settle_chapter_summary'] ?? '')
  const rendered = renderPromptTemplate(template, {
    content: truncateChapterContent(content),
    chapter: chapterLabel(db, novelId, chapterId),
    context: buildSettleContext(db, novelId)
  })
  const candidates = await callLlmJson<ExtractedCandidate[]>(
    db,
    'extraction',
    { novelId, messages: [{ role: 'user', content: rendered }], maxTokens: 600 },
    parseChapterSummaryCandidates,
    'settle-chapter-summary'
  )
  return { candidates, degraded: false }
}

export type SettleLlmKind = 'foreshadow' | 'timeline_event' | EntityKind

function parseStructuredCandidates(
  raw: unknown,
  kind: SettleLlmKind,
  buildPayload: (payload: Record<string, unknown>) => Record<string, unknown> | null
): ExtractedCandidate[] | null {
  if (!Array.isArray(raw)) return null
  const out: ExtractedCandidate[] = []
  for (const item of raw) {
    if (out.length >= MAX_STRUCTURED_CANDIDATES) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const r = item as Record<string, unknown>
    if (r.kind !== kind) continue
    const payload = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload) ? (r.payload as Record<string, unknown>) : {}
    const normalized = buildPayload(payload)
    if (!normalized) continue
    const quote = typeof r.evidenceQuote === 'string' ? r.evidenceQuote.trim() : ''
    if (!quote) continue
    const rawConf = typeof r.confidence === 'number' && Number.isFinite(r.confidence) ? r.confidence : 0.5
    out.push({
      kind,
      op: r.op === 'update' ? 'update' : 'add',
      payload: normalized,
      evidenceQuote: quote.slice(0, QUOTE_MAX_CHARS),
      confidence: Math.min(1, Math.max(0, rawConf))
    })
  }
  if (out.length === 0 && raw.length > 0) return null
  return out
}

function buildForeshadowPayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  const content = typeof payload.content === 'string' ? payload.content.trim() : ''
  if (!content) return null
  const out: Record<string, unknown> = { content: content.slice(0, STRUCTURED_CONTENT_MAX_CHARS) }
  const hint = typeof payload.hint === 'string' ? payload.hint.trim() : ''
  if (hint) out.hint = hint.slice(0, FORESHADOW_HINT_MAX_CHARS)
  return out
}

function buildTimelineEventPayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  const content = typeof payload.content === 'string' ? payload.content.trim() : ''
  if (!content) return null
  const title = (typeof payload.title === 'string' ? payload.title.trim() : '') || content
  const timeRef = typeof payload.timeRef === 'string' ? payload.timeRef.trim() : ''
  return {
    title: title.slice(0, TIMELINE_TITLE_MAX_CHARS),
    content: content.slice(0, STRUCTURED_CONTENT_MAX_CHARS),
    timeRef: timeRef.slice(0, TIMELINE_TIME_REF_MAX_CHARS)
  }
}

/** 宽松强转 + 逐条过滤；只收 foreshadow；[] 为合法空结果，非空全拒收返回 null */
export function parseForeshadowCandidates(raw: unknown): ExtractedCandidate[] | null {
  return parseStructuredCandidates(raw, 'foreshadow', buildForeshadowPayload)
}

/** 宽松强转 + 逐条过滤；只收 timeline_event；[] 为合法空结果，非空全拒收返回 null */
export function parseTimelineEventCandidates(raw: unknown): ExtractedCandidate[] | null {
  return parseStructuredCandidates(raw, 'timeline_event', buildTimelineEventPayload)
}

const SETTLE_KIND_LLM: Record<SettleLlmKind, { templateKey: string; label: string; parse: (raw: unknown, db: DatabaseSync, novelId: number) => ExtractedCandidate[] | null }> = {
  foreshadow: { templateKey: 'settle_foreshadow', label: 'settle-foreshadow', parse: parseForeshadowCandidates },
  timeline_event: { templateKey: 'settle_timeline_event', label: 'settle-timeline-event', parse: parseTimelineEventCandidates },
  world_fact: { templateKey: 'settle_world_fact', label: 'settle-world-fact', parse: (raw, db, id) => parseEntityCandidates(db, id, 'world_fact', raw) },
  character_update: { templateKey: 'settle_character_update', label: 'settle-character-update', parse: (raw, db, id) => parseEntityCandidates(db, id, 'character_update', raw) },
  character_relation: { templateKey: 'settle_character_relation', label: 'settle-character-relation', parse: (raw, db, id) => parseEntityCandidates(db, id, 'character_relation', raw) },
  memory_entry: { templateKey: 'settle_memory_entry', label: 'settle-memory-entry', parse: (raw, db, id) => parseEntityCandidates(db, id, 'memory_entry', raw) }
}

export async function extractSettleKindWithLlm(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  content: string,
  kind: SettleLlmKind
): Promise<SettleLlmResult> {
  const spec = SETTLE_KIND_LLM[kind]
  const template = getPromptTemplate(db, spec.templateKey, SETTLE_PROMPT_SEEDS[spec.templateKey] ?? '')
  const rendered = renderPromptTemplate(template, {
    content: truncateChapterContent(content),
    chapter: chapterLabel(db, novelId, chapterId),
    context: buildSettleContext(db, novelId)
  })
  const candidates = await callLlmJson<ExtractedCandidate[]>(
    db,
    'extraction',
    { novelId, messages: [{ role: 'user', content: rendered }], maxTokens: STRUCTURED_LLM_MAX_TOKENS },
    raw => spec.parse(raw, db, novelId),
    spec.label
  )
  return { candidates, degraded: false }
}
