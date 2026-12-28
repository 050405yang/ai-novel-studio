import type { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { callLlmJson } from '../jsonSafe.ts'
import { getPromptTemplate } from '../../prompts/promptAsset.ts'
import { REVIEW_DIMENSIONS, REVIEW_FULL_TASK, type ReviewDimensionKey } from '../../prompts/reviewDims.ts'
import { REVIEW_MODULES, REVIEW_ROUND_LIMIT, normalizeReviewModules, suggestedReturnFor, type ReviewRound } from './reviewFindings.ts'
import { publishPlatformBlockForNovel } from '../publish/publishKit.ts'
import { matchQuote, sectionRefFor } from './quoteMatch.ts'
import { makeFindingId, makeStableFactKey } from '../review/identity.ts'
import { normalizeRubricVerdict, RUBRIC_DIMS, VETO_RULES } from '../review/rubric.ts'
import { buildVerdictLayers } from '../review/verdictLayers.ts'

// 战役三（D169）：8 维语义审读（默认一次全量产出，不默认 8 次调用；单维重审按需 1 次）
export const SEMANTIC_REVIEW_RULES_VERSION = 'review-semantic-v1'

interface SemanticFinding {
  module: string
  code: string
  severity: 'block' | 'warn' | 'info'
  message: string
  quote: string
  fixHint: string
}

function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}
function chapterFingerprint(content: string): string {
  return sha(`${content}\nreview-rules-v1`).slice(0, 16)
}

export function buildSemanticReviewMessages(
  db: DatabaseSync,
  novelId: number,
  chapterId: number,
  modules?: string[]
): { messages: Array<{ role: 'user'; content: string }>; dimensions: string[]; single: boolean } {
  const ch = db.prepare('SELECT title, summary, goal_json, content FROM chapter WHERE id = ? AND novel_id = ?').get(chapterId, novelId) as
    | { title: string; summary: string; goal_json: string; content: string } | undefined
  if (!ch || !String(ch.content ?? '').trim()) throw Object.assign(new Error('章节无正文，无法审读'), { status: 400 })
  const dims = (modules && modules.length > 0 ? modules.filter((m) => REVIEW_DIMENSIONS.some((d) => d.key === m)) : []) as ReviewDimensionKey[]
  const single = dims.length === 1
  let systemPrompt: string
  if (single) {
    const def = REVIEW_DIMENSIONS.find((d) => d.key === dims[0])!
    systemPrompt = getPromptTemplate(db, def.promptTask, `请从「${def.label}」维度审读本章，输出 JSON 数组发现项。`)
  } else {
    systemPrompt = getPromptTemplate(db, REVIEW_FULL_TASK, '请从一致性/人物/情节与结构/设定与世界观/伏笔与回收/时间线与事实/文风与去 AI 味/平台与可读性 8 个维度一次全量审读本章，输出 JSON 数组发现项。')
  }
  const content = [
    systemPrompt,
    `\n【书】${(db.prepare('SELECT title FROM novel WHERE id = ?').get(novelId) as { title?: string } | undefined)?.title ?? ''}`,
    `【本章】${ch.title}｜${ch.summary ?? ''}`,
    `【任务单】${ch.goal_json ?? '{}'}`,
    ...(publishPlatformBlockForNovel(db, novelId) ? [`【平台要求】\n${publishPlatformBlockForNovel(db, novelId)}`] : []),
    `【正文】\n${String(ch.content).slice(0, 12000)}`,
    `\n只输出 JSON：{"verdict":"APPROVE|CONCERNS|REJECT","veto":[{"key":"${VETO_RULES.map((r) => r.key).join('|')}","hit":true|false,"quote":"可选逐字原文"}],"rubricScores":{${RUBRIC_DIMS.map((d) => `"${d.key}":0-100`).join(',')}},"findings":[{"module":"consistency|characters|plot_structure|worldbuilding|foreshadow|timeline_facts|style_anti_ai|platform_readability","code":"..","severity":"block|warn|info","message":"..","quote":"逐字原文片段","fixHint":".."}]}`
  ].join('\n')
  return { messages: [{ role: 'user', content }], dimensions: single ? dims : [...REVIEW_DIMENSIONS.map((d) => d.key)], single }
}

export async function runSemanticReview(
  db: DatabaseSync,
  novelId: number,
  options: { chapterId: number; strict?: boolean; modules?: string[] }
): Promise<{ ok: boolean; round: ReviewRound; counts: Record<string, number>; invalidDropped: number; roundLimitReached?: boolean }> {
  const ch = db.prepare('SELECT content FROM chapter WHERE id = ? AND novel_id = ?').get(options.chapterId, novelId) as { content: string } | undefined
  if (!ch) throw Object.assign(new Error('chapter not found or empty'), { status: 404 })
  const content = String(ch.content ?? '')
  const rows = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ id: number }>
  const chapterNo = rows.findIndex((r) => r.id === options.chapterId) + 1
  const { messages, dimensions } = buildSemanticReviewMessages(db, novelId, options.chapterId, options.modules)
  const parsed = await callLlmJson<{ findings: SemanticFinding[]; rubric: unknown }>(
    db, 'extraction', { novelId, messages, maxTokens: 4096 },
    (obj) => {
      const arr = Array.isArray(obj) ? obj : (obj as { findings?: unknown }).findings
      if (!Array.isArray(arr)) return null
      const out: SemanticFinding[] = []
      for (const x of arr) {
        const o = x as Record<string, unknown>
        const moduleKey = String(o.module ?? '')
        const mod = REVIEW_DIMENSIONS.some((d) => d.key === moduleKey) ? moduleKey : 'consistency'
        const sev = ['block', 'warn', 'info'].includes(String(o.severity)) ? (o.severity as SemanticFinding['severity']) : 'warn'
        const message = String(o.message ?? '').trim()
        const quote = String(o.quote ?? '').trim()
        if (!message) continue
        out.push({ module: mod, code: String(o.code ?? `SEM_${mod.toUpperCase()}`).slice(0, 40), severity: sev, message: message.slice(0, 500), quote, fixHint: String(o.fixHint ?? '').slice(0, 500) })
      }
      const rubricRaw = Array.isArray(obj) ? {} : {
        verdict: (obj as Record<string, unknown>).verdict,
        veto: (obj as Record<string, unknown>).veto,
        rubricScores: (obj as Record<string, unknown>).rubricScores
      }
      return { findings: out, rubric: rubricRaw }
    },
    'review-semantic'
  )
  // 证据校验：quote 必须逐字出现在正文（否则丢弃并计数）；去重
  let invalidDropped = 0
  const valid: SemanticFinding[] = []
  const seen = new Set<string>()
  for (const f of parsed.findings) {
    if (f.quote) {
      const m = matchQuote(content, f.quote)
      if (!m.ok || m.index === undefined || m.length === undefined) { invalidDropped += 1; continue }
      f.quote = content.slice(m.index, m.index + m.length)
    }
    const key = `${f.module}|${f.code}|${f.quote || f.message}`
    if (seen.has(key)) continue
    seen.add(key)
    valid.push(f)
  }
  const fp = chapterFingerprint(content)
  const strict = options.strict === true
  const roundFp = sha(`semantic:${novelId}:${fp}`).slice(0, 16)
  const insRound = db.prepare(
    `INSERT INTO review_round (novel_id, chapter_id, chapter_no, fingerprint, strict, status, counts_json) VALUES (?, ?, ?, ?, ?, 'open', '{}')`
  ).run(novelId, options.chapterId, chapterNo, roundFp, strict ? 1 : 0)
  const roundId = Number(insRound.lastInsertRowid)
  const insFinding = db.prepare(
    `INSERT INTO review_finding (round_id, novel_id, chapter_id, chapter_no, module, code, severity, blocking, message, quote, fix_hint, identity, fingerprint, disposition, reason, inherited, source, uncertainty, suggested_return, material_version, completeness, finding_id, stable_fact_key, section_ref, status, origin, author_reopened, follow_up)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const lookupPrev = db.prepare(
    `SELECT disposition, reason FROM review_finding WHERE novel_id = ? AND fingerprint = ? AND identity = ? AND round_id != ? AND COALESCE(chapter_no, -1) = COALESCE(?, -1) ORDER BY id DESC LIMIT 1`
  )
  db.exec('BEGIN')
  try {
    for (const f of valid) {
      const identity = sha([f.module, f.code, f.quote || f.message].join('\u001f')).slice(0, 24)
      const stableFactKey = makeStableFactKey(f.module, f.code, f.quote || f.message)
      const findingId = makeFindingId(options.chapterId, stableFactKey)
      const sectionRef = f.quote ? sectionRefFor(content, f.quote) : 'para-1@0'
      let disposition = 'pending'
      let reason = ''
      let inherited = 0
      const prev = lookupPrev.get(novelId, fp, identity, roundId, chapterNo) as { disposition: string; reason: string } | undefined
      if (prev && prev.disposition !== 'pending') { disposition = prev.disposition; reason = prev.reason; inherited = 1 }
      insFinding.run(
        roundId, novelId, options.chapterId, chapterNo, f.module, f.code, f.severity, strict && f.severity === 'block' ? 1 : 0,
        f.message, f.quote, f.fixHint, identity, fp, disposition, reason, inherited,
        'semantic', '', suggestedReturnFor(f.module, f.code), fp.slice(0, 12), 'full',
        findingId, stableFactKey, sectionRef, 'open', 'ai', 0, ''
      )
    }
    const counts: Record<string, number> = { total: valid.length, block: 0, warn: 0, info: 0, blocking: 0, inherited: 0, invalidDropped, modules: 0 }
    for (const f of valid) {
      counts[f.severity] = (counts[f.severity] ?? 0) + 1
      if (strict && f.severity === 'block') counts.blocking += 1
    }
    counts.inherited = Number((db.prepare('SELECT COUNT(*) AS c FROM review_finding WHERE round_id = ? AND inherited = 1').get(roundId) as { c: number }).c)
    const rubric = normalizeRubricVerdict(parsed.rubric ?? {}, content, valid)
    const rubricNums = Object.values(rubric.rubricScores).filter((n): n is number => typeof n === 'number')
    const layers = buildVerdictLayers({
      score: rubricNums.length ? Math.round(rubricNums.reduce((a, b) => a + b, 0) / rubricNums.length) : null,
      gate: { pass: rubric.verdict !== 'REJECT', blocking: false, issues: rubric.veto.filter((v) => v.hit) },
      findings: valid,
      semanticVerdict: rubric.verdict
    })
    db.prepare("UPDATE review_round SET counts_json = ?, updated_at = datetime('now') WHERE id = ?").run(
      JSON.stringify({ ...counts, modules: normalizeReviewModules(dimensions), verdict: rubric.verdict, veto: rubric.veto, rubricScores: rubric.rubricScores, layers }), roundId
    )
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  const roundRow = db.prepare('SELECT * FROM review_round WHERE id = ?').get(roundId) as Record<string, unknown>
  const findings = (db.prepare('SELECT * FROM review_finding WHERE round_id = ? ORDER BY id').all(roundId) as Array<Record<string, unknown>>).map((r) => ({
    id: Number(r.id), roundId: Number(r.round_id), novelId: Number(r.novel_id), chapterId: r.chapter_id == null ? null : Number(r.chapter_id),
    chapterNo: r.chapter_no == null ? null : Number(r.chapter_no), module: String(r.module), code: String(r.code),
    severity: String(r.severity) as 'block' | 'warn' | 'info', blocking: Number(r.blocking) === 1, message: String(r.message),
    quote: String(r.quote), fixHint: String(r.fix_hint), disposition: String(r.disposition) as 'pending' | 'fixed' | 'retained' | 'proposal',
    reason: String(r.reason), decisionNote: String(r.reason), inherited: Number(r.inherited) === 1,
    source: String(r.source ?? 'semantic'), uncertainty: String(r.uncertainty ?? ''),
    suggestedReturn: String(r.suggested_return ?? suggestedReturnFor(String(r.module), String(r.code))),
    materialVersion: String(r.material_version ?? ''), completeness: String(r.completeness ?? 'full'),
    findingId: String(r.finding_id ?? ''), stableFactKey: String(r.stable_fact_key ?? ''), sectionRef: String(r.section_ref ?? ''),
    status: String(r.status ?? 'open'), origin: String(r.origin ?? 'ai'), authorReopened: Number(r.author_reopened ?? 0) === 1,
    followUp: String(r.follow_up ?? ''),
    verdict: r.severity === 'block' ? 'REJECT' : r.severity === 'warn' ? 'CONCERNS' : 'APPROVE',
    createdAt: String(r.created_at), updatedAt: String(r.updated_at)
  }))
  const roundVerdict = normalizeRubricVerdict(parsed.rubric ?? {}, content, valid)
  const roundCount = Number((db.prepare('SELECT COUNT(*) AS c FROM review_round WHERE novel_id = ? AND chapter_id = ?').get(novelId, options.chapterId) as { c: number }).c)
  const round = {
    id: roundId, novelId, chapterId: options.chapterId, chapterNo, fingerprint: roundFp, strict, status: 'open',
    counts: { total: valid.length }, modules: dimensions, createdAt: String(roundRow.created_at), updatedAt: String(roundRow.updated_at),
    findings, roundLimit: REVIEW_ROUND_LIMIT, roundCount, stale: false,
    verdict: roundVerdict.verdict, veto: roundVerdict.veto, rubricScores: roundVerdict.rubricScores,
    layers: buildVerdictLayers({
      score: (() => { const xs = Object.values(roundVerdict.rubricScores).filter((n): n is number => typeof n === 'number'); return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null })(),
      gate: { pass: roundVerdict.verdict !== 'REJECT', blocking: false, issues: roundVerdict.veto.filter((v) => v.hit) },
      findings: valid,
      semanticVerdict: roundVerdict.verdict
    })
  } as unknown as ReviewRound
  const counts: Record<string, number> = { total: valid.length, invalidDropped }
  return { ok: true, round, counts, invalidDropped, ...(roundCount >= REVIEW_ROUND_LIMIT ? { roundLimitReached: true } : {}) }
}

void REVIEW_MODULES
