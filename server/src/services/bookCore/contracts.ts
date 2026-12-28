import type { DatabaseSync } from 'node:sqlite'

// 战役一（D167）：作品契约六部 + 三态留白 + 章节篇幅解析（长度策略）
export const CONTRACT_PART_DEFS = [
  { key: 'genre_positioning', label: '题材与读者定位' },
  { key: 'core_appeal', label: '核心看点与差异化' },
  { key: 'reading_experience', label: '阅读体验与情绪承诺' },
  { key: 'protagonist_principles', label: '主角原则与关系边界' },
  { key: 'narrative_style', label: '叙事方式与文风基调' },
  { key: 'taboos', label: '创作禁区与不可妥协项' }
] as const
export const CONTRACT_KEYS = CONTRACT_PART_DEFS.map((d) => d.key)
export const CONTRACT_STATES = ['confirmed', 'tentative', 'blank'] as const
export type ContractState = (typeof CONTRACT_STATES)[number]

export const LENGTH_POLICY_DEFAULTS = { target: 2000, min: 1800, max: 3200 }

export interface ContractPart {
  key: string
  label: string
  state: ContractState
  body: string
  version: number
  updatedAt: string
}

export interface LengthPolicy {
  target: number
  min: number
  max: number
  source: 'default' | 'novel' | 'contract' | 'mixed'
  warnings: string[]
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}

function normalizeState(state: unknown, body: string): ContractState {
  if (state === 'confirmed' || state === 'tentative' || state === 'blank') return state
  if (state == null || state === '') return body.trim() ? 'tentative' : 'blank'
  throw badRequest('state 必须是 confirmed/tentative/blank')
}

export function listContractParts(db: DatabaseSync, novelId: number): {
  parts: ContractPart[]
  readiness: { confirmed: number; tentative: number; blank: number; total: number; ready: boolean; pct: number }
} {
  const rows = db
    .prepare('SELECT key, state, body, version, updated_at FROM contract_part WHERE novel_id = ?')
    .all(novelId) as Array<{ key: string; state: string; body: string; version: number; updated_at: string }>
  const byKey = new Map(rows.map((r) => [r.key, r]))
  const parts: ContractPart[] = CONTRACT_PART_DEFS.map((def) => {
    const r = byKey.get(def.key)
    const state = (CONTRACT_STATES as readonly string[]).includes(String(r?.state))
      ? (r!.state as ContractState)
      : 'blank'
    const body = String(r?.body ?? '')
    return {
      key: def.key,
      label: def.label,
      state: body.trim() ? state : 'blank',
      body,
      version: Number(r?.version ?? 0),
      updatedAt: String(r?.updated_at ?? '')
    }
  })
  const confirmed = parts.filter((p) => p.state === 'confirmed' && p.body.trim()).length
  const tentative = parts.filter((p) => p.state === 'tentative' && p.body.trim()).length
  const blank = parts.length - confirmed - tentative
  return {
    parts,
    readiness: {
      confirmed,
      tentative,
      blank,
      total: parts.length,
      ready: confirmed >= 4,
      pct: Math.round((confirmed / parts.length) * 100)
    }
  }
}

export function saveContractPart(
  db: DatabaseSync,
  novelId: number,
  key: string,
  input: { body: string; state?: unknown }
): { ok: boolean; part: ContractPart } {
  if (!(CONTRACT_KEYS as readonly string[]).includes(key)) {
    throw badRequest(`未知契约部：${key}`)
  }
  const body = String(input.body ?? '').slice(0, 20_000)
  const state = normalizeState(input.state, body)
  const existing = db
    .prepare('SELECT version FROM contract_part WHERE novel_id = ? AND key = ?')
    .get(novelId, key) as { version: number } | undefined
  const version = Number(existing?.version ?? 0) + 1
  db.prepare(
    `INSERT INTO contract_part (novel_id, key, state, body, version, updated_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(novel_id, key) DO UPDATE SET
       state = excluded.state, body = excluded.body, version = excluded.version, updated_at = datetime('now')`
  ).run(novelId, key, state, body, version)
  return { ok: true, part: listContractParts(db, novelId).parts.find((p) => p.key === key)! }
}

/** 从阅读体验正文的「### 章节篇幅」子节解析目标/下限/上限（如「目标 2200 字，下限 1800 字，上限 3200 字」） */
export function parseLengthPolicyText(text: string): Partial<{ target: number; min: number; max: number }> {
  const m = String(text ?? '').match(/章节篇幅([\s\S]{0,300})/)
  if (!m) return {}
  const seg = m[1]
  const out: Partial<{ target: number; min: number; max: number }> = {}
  const pick = (re: RegExp): number | undefined => {
    const hit = seg.match(re)
    if (!hit) return undefined
    const n = Number(hit[1])
    return Number.isFinite(n) ? Math.floor(n) : undefined
  }
  const target = pick(/(?:目标|目标字数)\s*[:：]?\s*(\d+)/)
  const min = pick(/(?:下限|最小|至少)\s*[:：]?\s*(\d+)/)
  const max = pick(/(?:上限|最大|最多)\s*[:：]?\s*(\d+)/)
  if (target !== undefined) out.target = target
  if (min !== undefined) out.min = min
  if (max !== undefined) out.max = max
  return out
}

/**
 * 纯解析器：默认 2000/1800/3200；书级 length_policy_json 覆写；契约 reading_experience 子节次之；
 * 非法值（非正整数 / min>target / max<target）逐个回退默认并记录 warnings，绝不抛错。
 */
export function parseLengthPolicy(novelRaw: unknown, contractText?: string): LengthPolicy {
  const warnings: string[] = []
  const result = { ...LENGTH_POLICY_DEFAULTS }
  let novelSource = false
  let contractSource = false
  let raw: Record<string, unknown> = {}
  if (novelRaw && typeof novelRaw === 'object') raw = novelRaw as Record<string, unknown>
  else if (typeof novelRaw === 'string' && novelRaw.trim()) {
    try {
      const parsed = JSON.parse(novelRaw) as unknown
      if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>
    } catch {
      warnings.push('length_policy_json 解析失败，已使用默认篇幅')
    }
  }
  const apply = (key: 'target' | 'min' | 'max', value: unknown, source: 'novel' | 'contract'): void => {
    if (value === undefined || value === null || value === '') return
    const n = Number(value)
    if (!Number.isFinite(n) || !Number.isInteger(n) || n <= 0) {
      warnings.push(`${key} 非法（${String(value)}），回退默认 ${LENGTH_POLICY_DEFAULTS[key]}`)
      return
    }
    result[key] = n
    if (source === 'novel') novelSource = true
    else contractSource = true
  }
  apply('target', raw.target, 'novel')
  apply('min', raw.min, 'novel')
  apply('max', raw.max, 'novel')
  const fromContract = parseLengthPolicyText(contractText ?? '')
  // 契约子节只填书级未覆盖的键
  if (raw.target === undefined) apply('target', fromContract.target, 'contract')
  if (raw.min === undefined) apply('min', fromContract.min, 'contract')
  if (raw.max === undefined) apply('max', fromContract.max, 'contract')
  if (result.min > result.target) {
    warnings.push(`下限 ${result.min} 大于目标 ${result.target}，下限回退默认 ${LENGTH_POLICY_DEFAULTS.min}`)
    result.min = Math.min(LENGTH_POLICY_DEFAULTS.min, result.target)
  }
  if (result.max < result.target) {
    warnings.push(`上限 ${result.max} 小于目标 ${result.target}，上限回退默认 ${LENGTH_POLICY_DEFAULTS.max}`)
    result.max = Math.max(LENGTH_POLICY_DEFAULTS.max, result.target)
  }
  const source: LengthPolicy['source'] =
    novelSource && contractSource ? 'mixed' : novelSource ? 'novel' : contractSource ? 'contract' : 'default'
  return { ...result, source, warnings }
}

export function getLengthPolicy(db: DatabaseSync, novelId: number): LengthPolicy {
  const row = db.prepare('SELECT length_policy_json FROM novel WHERE id = ?').get(novelId) as
    | { length_policy_json?: string }
    | undefined
  const part = db
    .prepare("SELECT body FROM contract_part WHERE novel_id = ? AND key = 'reading_experience'")
    .get(novelId) as { body?: string } | undefined
  return parseLengthPolicy(row?.length_policy_json ?? '{}', part?.body ?? '')
}

export function saveLengthPolicy(
  db: DatabaseSync,
  novelId: number,
  input: { target?: unknown; min?: unknown; max?: unknown }
): LengthPolicy {
  const numeric = (v: unknown, key: string): number | undefined => {
    if (v === undefined) return undefined
    const n = Number(v)
    if (!Number.isInteger(n) || n <= 0) throw badRequest(`${key} 必须为正整数`)
    return n
  }
  const target = numeric(input.target, 'target')
  const min = numeric(input.min, 'min')
  const max = numeric(input.max, 'max')
  const current = getLengthPolicy(db, novelId)
  const next = {
    target: target ?? current.target,
    min: min ?? current.min,
    max: max ?? current.max
  }
  if (next.min > next.target) throw badRequest('下限不能大于目标字数')
  if (next.max < next.target) throw badRequest('上限不能小于目标字数')
  db.prepare("UPDATE novel SET length_policy_json = ?, updated_at = datetime('now') WHERE id = ?").run(
    JSON.stringify(next),
    novelId
  )
  return getLengthPolicy(db, novelId)
}

// 战役七（D176）：开书 brief（14 字段，author_locked | ai_suggested）+ 第 3/10/30 章兑现契约
export const BRIEF_FIELDS = [
  { key: 'alt_titles', label: '备选书名' },
  { key: 'logline', label: '一句话卖点' },
  { key: 'core_conflict', label: '核心冲突' },
  { key: 'protagonist_path', label: '主角路径' },
  { key: 'hook_strategy', label: '钩子策略' },
  { key: 'mechanics_summary', label: '机制摘要' },
  { key: 'ai_assumptions', label: 'AI 暂定假设' },
  { key: 'progression_loop', label: '推进循环' },
  { key: 'first30_promise', label: '前30章承诺' },
  { key: 'ending_direction', label: '结局方向' },
  { key: 'target_audience', label: '目标读者' },
  { key: 'tone_keywords', label: '基调词' },
  { key: 'default_chapter_length', label: '默认章长' },
  { key: 'reference_carryover_summary', label: '参考继承摘要' }
] as const
export const BRIEF_KEYS = BRIEF_FIELDS.map((f) => f.key)
export const BRIEF_STATUSES = ['author_locked', 'ai_suggested'] as const
export type BriefStatus = (typeof BRIEF_STATUSES)[number]
export interface BriefFieldView { key: string; label: string; value: string; status: BriefStatus | 'blank'; source: string; confirmed: boolean; updatedAt: string }
export interface BriefView { ok: true; novelId: number; fields: BriefFieldView[]; readiness: { authorLocked: number; aiSuggested: number; blank: number; total: number; pct: number; ready: boolean } }

function parseBriefStore(raw: unknown): Record<string, { value?: string; status?: string; source?: string; updatedAt?: string }> {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw
    const fields = v && typeof v === 'object' ? (v as { fields?: unknown }).fields : {}
    return fields && typeof fields === 'object' ? fields as Record<string, { value?: string; status?: string; source?: string; updatedAt?: string }> : {}
  } catch { return {} }
}

export function getBrief(db: DatabaseSync, novelId: number): BriefView {
  const row = db.prepare('SELECT brief_json FROM novel WHERE id = ?').get(novelId) as { brief_json?: string } | undefined
  const store = parseBriefStore(row?.brief_json)
  const fields: BriefFieldView[] = BRIEF_FIELDS.map((def) => {
    const r = store[def.key]
    const value = String(r?.value ?? '')
    const rawStatus = String(r?.status ?? '')
    const status: BriefFieldView['status'] = value.trim() && (BRIEF_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as BriefStatus) : 'blank'
    return {
      key: def.key, label: def.label, value, status, source: String(r?.source ?? ''),
      confirmed: status === 'author_locked', updatedAt: String(r?.updatedAt ?? '')
    }
  })
  const authorLocked = fields.filter((f) => f.status === 'author_locked').length
  const aiSuggested = fields.filter((f) => f.status === 'ai_suggested').length
  const blank = fields.length - authorLocked - aiSuggested
  return {
    ok: true, novelId, fields,
    readiness: { authorLocked, aiSuggested, blank, total: fields.length, pct: Math.round((authorLocked / fields.length) * 100), ready: authorLocked >= 8 }
  }
}

export function saveBrief(
  db: DatabaseSync, novelId: number,
  input: { fields?: Array<{ key: string; value?: unknown; status?: unknown }>; source?: 'author' | 'ai' }
): BriefView {
  const row = db.prepare('SELECT brief_json FROM novel WHERE id = ?').get(novelId) as { brief_json?: string } | undefined
  if (!row) throw badRequest('作品不存在')
  const store = parseBriefStore(row.brief_json)
  const source = input.source === 'ai' ? 'ai' : 'author'
  for (const f of Array.isArray(input.fields) ? input.fields : []) {
    const key = String(f?.key ?? '')
    if (!(BRIEF_KEYS as readonly string[]).includes(key)) throw badRequest(`未知 brief 字段：${key}`)
    const value = String(f.value ?? '').slice(0, 5000)
    const explicit = typeof f.status === 'string' && (BRIEF_STATUSES as readonly string[]).includes(f.status) ? f.status : ''
    const status = value.trim() ? (explicit || (source === 'ai' ? 'ai_suggested' : 'author_locked')) : ''
    store[key] = { value, status, source: value.trim() ? source : '', updatedAt: new Date().toISOString() }
  }
  db.prepare("UPDATE novel SET brief_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify({ fields: store }), novelId)
  return getBrief(db, novelId)
}

export function confirmBriefField(db: DatabaseSync, novelId: number, key: string): BriefView {
  if (!(BRIEF_KEYS as readonly string[]).includes(key)) throw badRequest(`未知 brief 字段：${key}`)
  const row = db.prepare('SELECT brief_json FROM novel WHERE id = ?').get(novelId) as { brief_json?: string } | undefined
  if (!row) throw badRequest('作品不存在')
  const store = parseBriefStore(row.brief_json)
  const cur = store[key]
  if (!cur || !String(cur.value ?? '').trim()) throw Object.assign(new Error('该 brief 字段为空，不能确认'), { status: 400, code: 'BRIEF_FIELD_EMPTY' })
  store[key] = { value: cur.value, status: 'author_locked', source: 'author', updatedAt: new Date().toISOString() }
  db.prepare("UPDATE novel SET brief_json = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify({ fields: store }), novelId)
  return getBrief(db, novelId)
}

export const PROMISE_STATUSES = ['planned', 'fulfilled', 'missed'] as const
export const PROMISE_MILESTONES = [3, 10, 30]
export interface First30Promise {
  id: number; novelId: number; chapterNo: number; content: string; status: string
  evidenceQuote: string; evidenceChapterId: number | null; milestone: number | null; updatedAt: string
}
function mapPromise(r: Record<string, unknown>): First30Promise {
  const chapterNo = Number(r.chapter_no)
  return {
    id: Number(r.id), novelId: Number(r.novel_id), chapterNo, content: String(r.content ?? ''), status: String(r.status ?? 'planned'),
    evidenceQuote: String(r.evidence_quote ?? ''), evidenceChapterId: r.evidence_chapter_id == null ? null : Number(r.evidence_chapter_id),
    milestone: PROMISE_MILESTONES.includes(chapterNo) ? chapterNo : null, updatedAt: String(r.updated_at ?? '')
  }
}
export function getFirst30Promises(db: DatabaseSync, novelId: number): { ok: true; novelId: number; promises: First30Promise[] } {
  const rows = db.prepare('SELECT * FROM first30_promise WHERE novel_id = ? ORDER BY chapter_no, id').all(novelId) as Array<Record<string, unknown>>
  return { ok: true, novelId, promises: rows.map(mapPromise) }
}
export function saveFirst30Promises(
  db: DatabaseSync, novelId: number,
  input: { promises?: Array<{ id?: number; chapterNo?: unknown; content?: unknown; status?: unknown; evidenceQuote?: unknown; evidenceChapterId?: unknown }> }
): { ok: true; novelId: number; promises: First30Promise[] } {
  const list = Array.isArray(input.promises) ? input.promises : []
  for (const p of list) {
    const chapterNo = Number(p.chapterNo)
    if (!Number.isInteger(chapterNo) || chapterNo < 1 || chapterNo > 30) throw badRequest('chapterNo 必须是 1–30 的整数')
    const status = String(p.status ?? 'planned')
    if (!(PROMISE_STATUSES as readonly string[]).includes(status)) throw badRequest(`status 必须是 ${PROMISE_STATUSES.join('/')}`)
    const content = String(p.content ?? '').trim().slice(0, 1000)
    if (!content) throw badRequest('承诺内容不能为空')
    const evidenceQuote = String(p.evidenceQuote ?? '').trim().slice(0, 1000)
    if (status === 'fulfilled' && !evidenceQuote) {
      throw Object.assign(new Error('标记已兑现必须提供逐字证据 evidenceQuote'), { status: 400, code: 'PROMISE_EVIDENCE_REQUIRED' })
    }
    const evidenceChapterId = p.evidenceChapterId == null ? null : Number(p.evidenceChapterId)
    db.prepare(
      `INSERT INTO first30_promise (novel_id, chapter_no, content, status, evidence_quote, evidence_chapter_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(novel_id, chapter_no) DO UPDATE SET content = excluded.content, status = excluded.status,
         evidence_quote = excluded.evidence_quote, evidence_chapter_id = excluded.evidence_chapter_id, updated_at = datetime('now')`
    ).run(novelId, chapterNo, content, status, evidenceQuote, Number.isInteger(evidenceChapterId) ? evidenceChapterId : null)
  }
  return getFirst30Promises(db, novelId)
}

/** 写前注入：本章及之前未兑现的承诺（含第 3/10/30 章里程碑），没有则返回空串。 */
export function promiseBlockForChapter(db: DatabaseSync, novelId: number, chapterId: number): string {
  const rows = db.prepare(
    `SELECT c.id FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
     WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 999999), c.id`
  ).all(novelId) as Array<{ id: number }>
  const idx = rows.findIndex((r) => r.id === chapterId)
  if (idx < 0) return ''
  const chapterNo = idx + 1
  const due = db.prepare(
    "SELECT * FROM first30_promise WHERE novel_id = ? AND chapter_no <= ? AND status = 'planned' ORDER BY chapter_no"
  ).all(novelId, chapterNo) as Array<Record<string, unknown>>
  const picked = [...due].reverse().slice(0, 3).reverse()
  if (!picked.length) return ''
  const lines = picked.map((r) => {
    const p = mapPromise(r)
    const tag = p.chapterNo === chapterNo ? `本章第${p.chapterNo}章` : p.chapterNo < chapterNo ? `第${p.chapterNo}章（已到兑现窗口）` : `第${p.chapterNo}章`
    return `- ${tag}${p.milestone ? '【里程碑】' : ''}：${p.content}`
  })
  return `【本章承诺（前30章兑现契约）】\n${lines.join('\n')}\n未兑现前不要改写成别的承诺；到章未兑现要在章末或后文给出交代。`
}
