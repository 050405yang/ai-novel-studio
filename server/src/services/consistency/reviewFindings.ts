/**
 * consistency/reviewFindings.ts —— 审读发现项 + 作者裁决闭环（P0 熔炼，clean-room 重写）。
 *
 * 借鉴 webnovel-writer 的 Finding 字段与「跨轮处置继承 / 审读指纹失效 / 作者意见通道 / 阻断项裁决」流程：
 *   · 确定性审读：把统一问题清单（7 路一致性 + 质量/文字硬伤/注水/占位符/硬约束三分类）落成发现项；
 *   · 指纹 = 章节正文 + 规则版本哈希：正文变化后旧处置不继承（自动失效）；
 *   · 语义三元组身份（module|code|quote|message）相同且指纹未变 → 继承上一轮作者处置；
 *   · 阻断（blocking）只在严格审读（strict=true）开启时对 block 级发现项生效，避免破坏现有默认流程；
 *   · 作者保留/转提案必须填写理由（作者意见通道）；语义审读模块仍由现有审核/任务队列承担，不在此重复。
 */
import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { loadOrderedNovelChapters } from './novelChapters'
import { listConsistencyIssues } from './issues'
import { checkQuality } from './quality/engine'
import { recordOverride } from './overrideLedger'
import { matchQuote, sectionRefFor } from './quoteMatch'
import { makeFindingId, makeStableFactKey } from '../review/identity'
import { deriveVerdict, type ReviewVerdict, type VetoHit } from '../review/rubric'
import { buildVerdictLayers, type VerdictLayers } from '../review/verdictLayers'

export const REVIEW_RULES_VERSION = 'review-rules-v1'
export const REVIEW_DISPOSITIONS = ['pending', 'fixed', 'retained', 'proposal'] as const
export type ReviewDisposition = (typeof REVIEW_DISPOSITIONS)[number]

/** 八维审读模块（clean-room 重写；模块对应评审技能）。 */
export const REVIEW_MODULES = [
  { key: 'structure', label: '情节与结构（钩子/节奏/冲突）', skills: ['网文章节审校清单', '章节开头与节奏'] },
  { key: 'characters', label: '人物（言行/动机/弧线）', skills: ['人物塑造（侧面揭示）'] },
  { key: 'plot', label: '一致性', skills: ['写前一致性自查'] },
  { key: 'disclosure', label: '设定与世界观', skills: ['信息披露核查'] },
  { key: 'clues', label: '伏笔与回收', skills: ['伏笔与回收'] },
  { key: 'pacing', label: '时间线与事实', skills: ['节奏与张力核查'] },
  { key: 'promise', label: '平台与可读性', skills: ['读者承诺核查'] },
  { key: 'style', label: '文风与去 AI 味', skills: ['描写与去 AI 味', '对话与潜台词'] }
] as const
export const REVIEW_MODULE_KEYS = REVIEW_MODULES.map((m) => m.key)

export function normalizeReviewModules(modules?: unknown): string[] {
  if (!Array.isArray(modules) || modules.length === 0) return [...REVIEW_MODULE_KEYS]
  const wanted = new Set(modules.map(String))
  const picked = REVIEW_MODULE_KEYS.filter((k) => wanted.has(k))
  return picked.length ? picked : [...REVIEW_MODULE_KEYS]
}

export function reviewModuleSkills(modules?: string[]): string[] {
  const keys = new Set(normalizeReviewModules(modules))
  const out: string[] = []
  for (const m of REVIEW_MODULES) {
    if (!keys.has(m.key)) continue
    for (const s of m.skills) if (!out.includes(s)) out.push(s)
  }
  return out
}

export type ReviewSeverity = 'block' | 'warn' | 'info'

export interface ReviewFinding {
  id: number
  roundId: number
  novelId: number
  chapterId: number | null
  chapterNo: number | null
  module: string
  code: string
  severity: ReviewSeverity
  blocking: boolean
  message: string
  quote: string
  fixHint: string
  disposition: ReviewDisposition
  reason: string
  /** 战役三（D169）：处置说明别名（与 reason 同源；兼容 decision_note 契约） */
  decisionNote: string
  inherited: boolean
  /** 战役三（D169）：正文已变化导致旧 Finding 指纹失效（stale） */
  stale?: boolean
  /** D172：来源（deterministic|semantic）/ 不确定性 / 建议返回节点 / 材料版本 / 材料完整性 */
  source: string
  uncertainty: string
  suggestedReturn: string
  materialVersion: string
  completeness: string
  /** 战役六（D175）：稳定标识 / 稳定事实键 / 段落定位 / 作者确认状态 / 来源 / 重开标记 / 后续 */
  findingId: string
  stableFactKey: string
  sectionRef: string
  status: string
  origin: string
  authorReopened: boolean
  followUp: string
  verdict: ReviewVerdict
  createdAt: string
  updatedAt: string
}

export interface ReviewRound {
  id: number
  novelId: number
  chapterId: number | null
  chapterNo: number | null
  fingerprint: string
  strict: boolean
  status: string
  counts: Record<string, number>
  modules: string[]
  createdAt: string
  updatedAt: string
  findings: ReviewFinding[]
  /** 战役三（D169）：改稿轮次上限与当前轮次计数 / 正文变化后旧审读过期标记 */
  roundLimit?: number
  roundCount?: number
  stale?: boolean
  verdict?: ReviewVerdict
  veto?: VetoHit[]
  rubricScores?: Record<string, number | null>
  /** 战役九（D178）：结论三层口径（启发式观察 / 确定性门禁 / 语义结论） */
  layers?: VerdictLayers
}

interface FindingRow {
  id: number
  round_id: number
  novel_id: number
  chapter_id: number | null
  chapter_no: number | null
  module: string
  code: string
  severity: string
  blocking: number
  message: string
  quote: string
  fix_hint: string
  identity: string
  fingerprint: string
  disposition: string
  reason: string
  inherited: number
  source?: string
  uncertainty?: string
  suggested_return?: string
  material_version?: string
  completeness?: string
  finding_id?: string
  stable_fact_key?: string
  section_ref?: string
  status?: string
  origin?: string
  author_reopened?: number
  follow_up?: string
  created_at: string
  updated_at: string
}

interface RoundRow {
  id: number
  novel_id: number
  chapter_id: number | null
  chapter_no: number | null
  fingerprint: string
  strict: number
  status: string
  counts_json: string
  created_at: string
  updated_at: string
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function badRequest(message: string): Error {
  return Object.assign(new Error(message), { status: 400 })
}

function toFinding(row: FindingRow, currentFp?: string | null): ReviewFinding {
  const disposition = (REVIEW_DISPOSITIONS as readonly string[]).includes(row.disposition)
    ? (row.disposition as ReviewDisposition)
    : 'pending'
  return {
    id: row.id,
    roundId: row.round_id,
    novelId: row.novel_id,
    chapterId: row.chapter_id,
    chapterNo: row.chapter_no,
    module: row.module,
    code: row.code,
    severity: (['block', 'warn', 'info'].includes(row.severity) ? row.severity : 'warn') as ReviewSeverity,
    blocking: Number(row.blocking) === 1,
    message: row.message,
    quote: row.quote,
    fixHint: row.fix_hint,
    disposition,
    reason: row.reason,
    decisionNote: row.reason,
    inherited: Number(row.inherited) === 1,
    source: row.source ?? 'deterministic',
    uncertainty: row.uncertainty ?? '',
    suggestedReturn: row.suggested_return ?? '',
    materialVersion: row.material_version ?? '',
    completeness: row.completeness ?? 'full',
    findingId: row.finding_id || makeFindingId(row.chapter_id, row.stable_fact_key || makeStableFactKey(row.module, row.code, row.quote || row.message)),
    stableFactKey: row.stable_fact_key || makeStableFactKey(row.module, row.code, row.quote || row.message),
    sectionRef: row.section_ref ?? '',
    status: row.status ?? 'open',
    origin: row.origin ?? 'ai',
    authorReopened: Number(row.author_reopened ?? 0) === 1,
    followUp: row.follow_up ?? '',
    verdict: row.severity === 'block' ? 'REJECT' : row.severity === 'warn' ? 'CONCERNS' : 'APPROVE',
    ...(row.fingerprint && currentFp ? { stale: row.fingerprint !== currentFp } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

/** 战役六（D175）：按数据库原始行映射 Finding（供确认/重开服务复用） */
export function toFindingByRow(row: Record<string, unknown>): ReviewFinding {
  return toFinding(row as unknown as FindingRow)
}

function toRound(db: DatabaseSync, row: RoundRow): ReviewRound {
  let raw: Record<string, unknown> = {}
  try { raw = JSON.parse(row.counts_json || '{}') as Record<string, unknown> } catch { raw = {} }
  const counts: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'number') counts[k] = v
  const modules = normalizeReviewModules(raw.modules)
  const verdict = raw.verdict === 'APPROVE' || raw.verdict === 'CONCERNS' || raw.verdict === 'REJECT' ? (raw.verdict as ReviewVerdict) : undefined
  const veto = Array.isArray(raw.veto) ? (raw.veto as VetoHit[]) : undefined
  const rubricScores = raw.rubricScores && typeof raw.rubricScores === 'object' ? (raw.rubricScores as Record<string, number | null>) : undefined
  const storedLayers = raw.layers && typeof raw.layers === 'object' && !Array.isArray(raw.layers) ? (raw.layers as VerdictLayers) : undefined
  let currentFp: string | null = null
  if (row.chapter_id) {
    try {
      const ch = db.prepare('SELECT content FROM chapter WHERE id = ?').get(row.chapter_id) as { content: string } | undefined
      if (ch) currentFp = chapterFingerprint(String(ch.content ?? ''))
    } catch { currentFp = null }
  }
  const findings = (db
    .prepare('SELECT * FROM review_finding WHERE round_id = ? ORDER BY id')
    .all(row.id) as unknown as FindingRow[]).map((f) => toFinding(f, currentFp))
  const scoreNums = Object.values(rubricScores ?? {}).filter((n): n is number => typeof n === 'number')
  const layers = storedLayers ?? (verdict || rubricScores
    ? buildVerdictLayers({
      score: scoreNums.length ? Math.round(scoreNums.reduce((a, b) => a + b, 0) / scoreNums.length) : null,
      gate: { pass: verdict !== 'REJECT', blocking: false, issues: (veto ?? []).filter((v) => v.hit) },
      findings,
      semanticVerdict: verdict ?? null
    })
    : undefined)
  let roundCount = 1
  try {
    roundCount = Number((db.prepare(
      row.chapter_id
        ? 'SELECT COUNT(*) AS c FROM review_round WHERE novel_id = ? AND chapter_id = ?'
        : 'SELECT COUNT(*) AS c FROM review_round WHERE novel_id = ?'
    ).get(...(row.chapter_id ? [row.novel_id, row.chapter_id] : [row.novel_id])) as { c: number }).c)
  } catch { roundCount = 1 }
  return {
    id: row.id,
    novelId: row.novel_id,
    chapterId: row.chapter_id,
    chapterNo: row.chapter_no,
    fingerprint: row.fingerprint,
    strict: Number(row.strict) === 1,
    status: row.status,
    counts,
    modules,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    findings,
    roundLimit: REVIEW_ROUND_LIMIT,
    roundCount,
    stale: findings.some((f) => f.stale === true),
    ...(verdict ? { verdict } : {}),
    ...(veto ? { veto } : {}),
    ...(rubricScores ? { rubricScores } : {}),
    ...(layers ? { layers } : {})
  }
}

export const REVIEW_ROUND_LIMIT = 3

/** 未裁决的阻断项数量（strict 审读产生的 blocking 且 disposition=pending；用于拦截完本/导出与 settle 提示） */
export function countUnresolvedBlocking(db: DatabaseSync, novelId: number, chapterId?: number): { count: number; findings: ReviewFinding[] } {
  const rows = (chapterId !== undefined
    ? db.prepare("SELECT * FROM review_finding WHERE novel_id = ? AND chapter_id = ? AND blocking = 1 AND disposition = 'pending' ORDER BY id").all(novelId, chapterId)
    : db.prepare("SELECT * FROM review_finding WHERE novel_id = ? AND blocking = 1 AND disposition = 'pending' ORDER BY id").all(novelId)) as unknown as FindingRow[]
  const findings = rows.map((r) => toFinding(r))
  return { count: findings.length, findings }
}

function chapterFingerprint(content: string): string {
  return sha(`${content}\n${REVIEW_RULES_VERSION}`).slice(0, 16)
}

const QUALITY_ONLY_CODES = new Set([
  'chars-low', 'chars-high', 'dialogue-low', 'dialogue-high', 'para-long', 'sentence-long', 'repeat', 'hook-weak'
])

interface DraftFinding {
  chapterId: number
  chapterNo: number
  module: string
  code: string
  severity: ReviewSeverity
  message: string
  quote: string
  fixHint: string
  identity: string
  fingerprint: string
  source: string
  uncertainty: string
  suggestedReturn: string
  materialVersion: string
  completeness: string
  findingId: string
  stableFactKey: string
  sectionRef: string
}

const MAX_FINDINGS = 400

/** 证据引文规范化：必须是正文逐字子串（剥离展示用首尾省略号/压缩空白后再试） */
function verbatimQuote(content: string, raw: string): string {
  const q = String(raw ?? '').trim()
  if (!q) return ''
  const m = matchQuote(content, q)
  if (m.ok && m.index !== undefined && m.length !== undefined) return content.slice(m.index, m.index + m.length)
  return q
}

/** D172：按发现项来源/模块给出建议返回节点（drafting/outline/polish/revision/settle） */
export function suggestedReturnFor(module: string, code: string): string {
  if (/^(LENGTH_|chars-)/.test(code)) return 'drafting'
  if (/^(ANTI_AI|PLACEHOLDER|FILLER|WOUND|LOW_INFO|PRAG_|PAD_|DESLOP)/.test(code)) return 'polish'
  if (module === 'style' || module === 'quality' || module === 'style_anti_ai') return 'polish'
  if (module === 'clues' || module === 'foreshadow' || module === 'outline') return 'outline'
  if (module === 'timeline' || module === 'timeline_facts' || module === 'pacing') return 'settle'
  return 'revision'
}

export function runReview(
  db: DatabaseSync,
  novelId: number,
  options: { chapterId?: number; strict?: boolean; modules?: string[] } = {}
): { ok: boolean; round: ReviewRound; counts: Record<string, number>; roundLimitReached?: boolean } {
  const modules = normalizeReviewModules(options.modules)
  const rows = loadOrderedNovelChapters(db, novelId)
  const strict = options.strict === true
  let targets = rows.map((row, i) => ({ row, no: i + 1 }))
  let includeNullIssues = false
  if (options.chapterId !== undefined) {
    const id = Number(options.chapterId)
    if (!Number.isSafeInteger(id) || id <= 0) throw badRequest('chapterId 必须为正整数')
    const idx = rows.findIndex((r) => Number(r.id) === id)
    if (idx < 0) throw Object.assign(new Error('chapter not found or empty'), { status: 404 })
    targets = [{ row: rows[idx], no: idx + 1 }]
    includeNullIssues = true
  }

  const issuesRes = listConsistencyIssues(db, novelId)
  const byChapter = new Map<number, typeof issuesRes.issues>()
  const nullIssues: typeof issuesRes.issues = []
  for (const issue of issuesRes.issues) {
    if (issue.chapter === null) nullIssues.push(issue)
    else {
      const list = byChapter.get(issue.chapter) ?? []
      list.push(issue)
      byChapter.set(issue.chapter, list)
    }
  }

  const polRow = db.prepare('SELECT length_policy_json FROM novel WHERE id = ?').get(novelId) as { length_policy_json?: string } | undefined
  const outlineRows = db.prepare(
    `SELECT o.chapter_id, o.locator_json, o.units_json FROM chapter_outline o
     JOIN chapter c ON c.id = o.chapter_id WHERE c.novel_id = ?`
  ).all(novelId) as Array<{ chapter_id: number; locator_json: string; units_json: string }>
  const outlineMap = new Map(outlineRows.map((r) => [Number(r.chapter_id), r]))
  const policyStr = String(polRow?.length_policy_json ?? '{}')
  const drafts: DraftFinding[] = []
  for (const target of targets) {
    if (drafts.length >= MAX_FINDINGS) break
    const content = String(target.row.content ?? '')
    const fp = chapterFingerprint(content)
    const chapterId = Number(target.row.id)
    const seen = new Set<string>()
    const pushDraft = (
      module: string, code: string, severity: ReviewSeverity, message: string, quote: string, fixHint: string
    ): void => {
      if (drafts.length >= MAX_FINDINGS) return
      const vq = verbatimQuote(content, quote)
      const identity = sha([module, code, vq || message].join('\u001f')).slice(0, 24)
      if (seen.has(identity)) return
      seen.add(identity)
      const om = outlineMap.get(chapterId)
      const mv = sha(`${om?.locator_json ?? ''}|${om?.units_json ?? ''}|${policyStr}`).slice(0, 12)
      const stableFactKey = makeStableFactKey(module, code, vq || message)
      drafts.push({
        chapterId, chapterNo: target.no, module, code, severity, message, quote: vq, fixHint, identity, fingerprint: fp,
        source: 'deterministic', uncertainty: '', suggestedReturn: suggestedReturnFor(module, code),
        materialVersion: mv, completeness: 'full',
        findingId: makeFindingId(chapterId, stableFactKey), stableFactKey,
        sectionRef: vq ? sectionRefFor(content, vq) : `para-1@0`
      })
    }
    const targetIssues = [...(byChapter.get(target.no) ?? []), ...(includeNullIssues ? nullIssues : [])]
    for (const it of targetIssues) {
      pushDraft(it.source, it.code, it.level, it.message, it.quote ?? '', it.fixHint)
    }
    const quality = checkQuality(content)
    for (const q of quality.issues) {
      if (!QUALITY_ONLY_CODES.has(q.code)) continue
      pushDraft('quality', q.code, q.level === 'P1' ? 'block' : 'warn', q.message, q.samples?.[0] ?? '', `按章节体检项调整：${q.message}`)
    }
  }

  const roundFp = sha(`novel:${novelId}:${targets.map((t) => chapterFingerprint(String(t.row.content ?? ''))).join('|')}`).slice(0, 16)
  const single = options.chapterId !== undefined && targets.length === 1 ? targets[0] : null
  const insRound = db
    .prepare(
      `INSERT INTO review_round (novel_id, chapter_id, chapter_no, fingerprint, strict, status, counts_json)
       VALUES (?, ?, ?, ?, ?, 'open', '{}')`
    )
    .run(novelId, single ? Number(single.row.id) : null, single ? single.no : null, roundFp, strict ? 1 : 0)
  const roundId = Number(insRound.lastInsertRowid)

  const insFinding = db.prepare(
    `INSERT INTO review_finding
      (round_id, novel_id, chapter_id, chapter_no, module, code, severity, blocking, message, quote, fix_hint,
       identity, fingerprint, disposition, reason, inherited, source, uncertainty, suggested_return, material_version, completeness,
       finding_id, stable_fact_key, section_ref, status, origin, author_reopened, follow_up)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const lookupPrev = db.prepare(
    `SELECT disposition, reason FROM review_finding
     WHERE novel_id = ? AND fingerprint = ? AND identity = ? AND round_id != ?
       AND COALESCE(chapter_no, -1) = COALESCE(?, -1)
     ORDER BY id DESC LIMIT 1`
  )
  db.exec('BEGIN')
  try {
    for (const d of drafts) {
      const blocking = strict && d.severity === 'block' ? 1 : 0
      let disposition = 'pending'
      let reason = ''
      let inherited = 0
      const prev = lookupPrev.get(novelId, d.fingerprint, d.identity, roundId, d.chapterNo) as
        | { disposition: string; reason: string }
        | undefined
      if (prev && prev.disposition !== 'pending') {
        disposition = prev.disposition
        reason = prev.reason
        inherited = 1
      }
      insFinding.run(
        roundId, novelId, d.chapterId, d.chapterNo, d.module, d.code, d.severity, blocking,
        d.message, d.quote, d.fixHint, d.identity, d.fingerprint, disposition, reason, inherited,
        d.source, d.uncertainty, d.suggestedReturn, d.materialVersion, d.completeness,
        d.findingId, d.stableFactKey, d.sectionRef, 'open', 'ai', 0, ''
      )
    }
    const counts: Record<string, number> = { total: drafts.length, block: 0, warn: 0, info: 0, blocking: 0, inherited: 0 }
    for (const d of drafts) {
      counts[d.severity] = (counts[d.severity] ?? 0) + 1
      if (strict && d.severity === 'block') counts.blocking = (counts.blocking ?? 0) + 1
    }
    counts.inherited = (db
      .prepare('SELECT COUNT(*) AS c FROM review_finding WHERE round_id = ? AND inherited = 1')
      .get(roundId) as { c: number }).c
    const verdict = deriveVerdict(drafts.map((d) => ({ severity: d.severity })))
    db.prepare("UPDATE review_round SET counts_json = ?, updated_at = datetime('now') WHERE id = ?")
      .run(JSON.stringify({ ...counts, modules, verdict }), roundId)
    db.exec('COMMIT')
    const roundRow = db.prepare('SELECT * FROM review_round WHERE id = ?').get(roundId) as unknown as RoundRow
    const round = toRound(db, roundRow)
    return {
      ok: true, round, counts,
      ...(round.roundCount !== undefined && round.roundCount >= REVIEW_ROUND_LIMIT ? { roundLimitReached: true } : {})
    }
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

export function listReviewRounds(
  db: DatabaseSync,
  novelId: number,
  options: { chapterId?: number; limit?: number } = {}
): { ok: boolean; novelId: number; rounds: ReviewRound[] } {
  const limit = Math.max(1, Math.min(50, Number(options.limit) || 5))
  const rows = options.chapterId !== undefined
    ? db.prepare('SELECT * FROM review_round WHERE novel_id = ? AND chapter_id = ? ORDER BY id DESC LIMIT ?')
      .all(novelId, Number(options.chapterId), limit)
    : db.prepare('SELECT * FROM review_round WHERE novel_id = ? ORDER BY id DESC LIMIT ?')
      .all(novelId, limit)
  return { ok: true, novelId, rounds: (rows as unknown as RoundRow[]).map((r) => toRound(db, r)) }
}

export function updateFindingDisposition(
  db: DatabaseSync,
  novelId: number,
  findingId: number,
  input: { disposition: string; reason?: string; decisionNote?: string }
): { ok: boolean; finding: ReviewFinding } {
  const disposition = String(input.disposition ?? '')
  if (!(REVIEW_DISPOSITIONS as readonly string[]).includes(disposition)) {
    throw badRequest(`disposition 必须是 ${REVIEW_DISPOSITIONS.join('/')}`)
  }
  const reason = String(input.reason ?? input.decisionNote ?? '').trim()
  if (reason.length > 500) throw badRequest('reason 不能超过 500 字')
  if ((disposition === 'retained' || disposition === 'proposal') && reason.length < 2) {
    throw badRequest('作者保留/转提案必须填写理由（至少 2 字）')
  }
  const row = db
    .prepare('SELECT * FROM review_finding WHERE id = ? AND novel_id = ?')
    .get(findingId, novelId) as unknown as FindingRow | undefined
  if (!row) throw Object.assign(new Error('finding not found'), { status: 404 })
  db.prepare("UPDATE review_finding SET disposition = ?, reason = ?, updated_at = datetime('now') WHERE id = ?")
    .run(disposition, reason, findingId)
  // D172：作者保留（覆盖确定性判定）记入覆盖账本（基准值=问题说明，覆盖值=保留理由，来源级别=author）
  if (disposition === 'retained') {
    recordOverride(db, {
      novelId, chapterId: row.chapter_id, findingId,
      field: `审读:${row.module}:${row.code}`, baseValue: row.message,
      overrideValue: reason || '作者保留', sourceLevel: 'author', reason: reason || '作者保留', createdBy: 'author'
    })
  }
  const updated = db.prepare('SELECT * FROM review_finding WHERE id = ?').get(findingId) as unknown as FindingRow
  return { ok: true, finding: toFinding(updated) }
}
