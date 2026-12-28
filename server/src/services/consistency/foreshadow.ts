/**
 * consistency/foreshadow.ts —— 伏笔经济学（该先还哪笔账）。
 *
 * 移植自 DSH 写作台 dsh-novel-suite v0.9.0（MIT）modules/arc/threads.mjs（及 series.mjs 的 round）。
 * 输入形状对齐 foreshadow 表（{id, setup, chapter, plan, payoffChapter, tier, status}）；
 * 只读、零模型调用、同输入同输出。
 *
 *   urgency = (当前章 − 埋设章) / (预计章 − 埋设章) × 分量（核心 3.0 / 支线 2.0 / 装饰 1.0）
 *   公式与分量来自 webnovel-writer status_reporter.py 与 config.py。
 */

import type { DatabaseSync } from 'node:sqlite'

export const TIER_WEIGHTS: Record<string, number> = { 核心: 3.0, 支线: 2.0, 装饰: 1.0 }
const TIER_ALIASES = new Map<string, string>([
  ['核心', '核心'], ['主线', '核心'], ['core', '核心'], ['main', '核心'], ['主角', '核心'],
  ['支线', '支线'], ['重要', '支线'], ['sub', '支线'], ['subplot', '支线'], ['secondary', '支线'],
  ['装饰', '装饰'], ['次要', '装饰'], ['decor', '装饰'], ['minor', '装饰'], ['background', '装饰'],
])
const RESOLVED_WORDS = new Set(['已回收', '已收', '收了', '已完成', '已解决', '完成', 'resolved', 'done', 'paid', 'complete', 'closed'])

const round = (v: number, d = 3): number => (Number.isFinite(v) ? Number(v.toFixed(d)) : v)

export function normalizeTier(raw: unknown): string {
  const text = String(raw ?? '').trim()
  if (!text) return '支线'
  return TIER_ALIASES.get(text) ?? TIER_ALIASES.get(text.toLowerCase()) ?? '支线'
}

function toChapterLoose(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === 'boolean') return null
  const m = String(v).match(/\d+/)
  return m ? Number(m[0]) || null : null
}

function isResolvedWord(raw: unknown): boolean {
  return RESOLVED_WORDS.has(String(raw ?? '').trim().toLowerCase())
}

/** 两字组 Jaccard：重复埋点检测用。 */
function bigrams(text: string): Set<string> {
  const clean = String(text ?? '').replace(/[\s，。！？、；：「」『』…—"'（）()]/g, '')
  const set = new Set<string>()
  for (let i = 0; i + 2 <= clean.length; i++) set.add(clean.slice(i, i + 2))
  return set
}
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter += 1
  return inter / (a.size + b.size - inter)
}

export interface ThreadInput {
  id?: string
  setup?: string
  content?: string
  text?: string
  chapter?: unknown
  planted_chapter?: unknown
  plantChapter?: unknown
  plan?: unknown
  target?: unknown
  target_chapter?: unknown
  deadline_chapter?: unknown
  payoffChapter?: unknown
  payoff?: unknown
  resolved_chapter?: unknown
  tier?: string
  status?: string
}

export interface ThreadRow {
  id: string
  setup: string
  tier: string
  weight: number
  plantedAt: number | null
  plan: number | null
  payoff: number | null
  elapsed: number | null
  remaining: number | null
  urgency: number | null
  status: string
  overdueBy: number
  priority?: number
  /** P1-1 修复：已回收判定（status 回收词 或 有回收章）。DSH 原版只看 payoff !== null；此处放宽以兼容 Studio 表无回收章的情形。 */
  resolved?: boolean
}

export interface ThreadProblem {
  code: string
  level: 'INFO' | 'WARN' | 'BLOCK'
  id: string
  detail: string
  value?: number
}

export interface ThreadsResult {
  ok: boolean
  currentChapter: number
  open: number
  closed: number
  bad: number
  debt: number
  rows: ThreadRow[]
  top: ThreadRow[]
  problems: ThreadProblem[]
  report: string
}

export function analyzeThreads(input: { threads?: ThreadInput[]; currentChapter?: unknown; chapter?: unknown; staleAfter?: number } = {}): ThreadsResult {
  const current = toChapterLoose(input.currentChapter ?? input.chapter) ?? 0
  const staleAfter = Number(input.staleAfter) || 40
  const rows: ThreadRow[] = []
  let bad = 0

  for (const raw of Array.isArray(input.threads) ? input.threads : []) {
    const id = String(raw?.id ?? '').trim()
    const setup = String(raw?.setup ?? raw?.content ?? raw?.text ?? '').trim()
    const planted = toChapterLoose(raw?.chapter ?? raw?.planted_chapter ?? raw?.plantChapter)
    const plan = toChapterLoose(raw?.plan ?? raw?.target ?? raw?.target_chapter ?? raw?.deadline_chapter)
    const payoff = toChapterLoose(raw?.payoffChapter ?? raw?.payoff ?? raw?.resolved_chapter)
    if (!id && !setup) { bad += 1; continue }
    const tier = normalizeTier(raw?.tier)
    const weight = TIER_WEIGHTS[tier]
    const declaredResolved = isResolvedWord(raw?.status) || payoff !== null
    const plantedAt = planted ?? null
    const elapsed = plantedAt !== null && current ? Math.max(0, current - plantedAt) : null
    const remaining = plan !== null ? plan - current : null

    let urgency: number | null = null
    if (plantedAt !== null && plan !== null && elapsed !== null) {
      if (plan > plantedAt) urgency = round((elapsed / (plan - plantedAt)) * weight, 2)
      else urgency = round(weight * 2, 2)
    }

    const status = remaining !== null && remaining < 0
      ? '已超期'
      : declaredResolved ? '已回收'
        : urgency === null ? '数据不足'
          : urgency >= TIER_WEIGHTS['支线'] ? '紧急'
            : urgency >= 1 ? '警告' : '正常'

    rows.push({
      id: id || `#${rows.length + 1}`,
      setup,
      tier,
      weight,
      plantedAt,
      plan,
      payoff,
      elapsed,
      remaining,
      urgency,
      status,
      overdueBy: remaining !== null && remaining < 0 ? -remaining : 0,
      resolved: declaredResolved,
    })
  }

  const problems: ThreadProblem[] = []
  const open = rows.filter((r) => !r.resolved)
  const closed = rows.filter((r) => r.resolved)

  for (const r of rows) {
    if (r.plantedAt === null && r.plan === null) {
      problems.push({ code: 'NO_DATA', level: 'INFO', id: r.id, detail: `${r.id} 缺埋设章与计划章，无法参与优先级排序` })
    }
    if (r.payoff !== null && r.plantedAt !== null) {
      if (r.payoff === r.plantedAt) {
        problems.push({ code: 'PAYOFF_SAME', level: 'WARN', id: r.id, detail: `${r.id} 同章埋、同章收（第 ${r.plantedAt} 章）——读者来不及形成期待` })
      } else if (r.payoff - r.plantedAt < 2) {
        problems.push({ code: 'PAYOFF_THIN', level: 'INFO', id: r.id, detail: `${r.id} 埋下后 ${r.payoff - r.plantedAt} 章就收（第 ${r.plantedAt} → ${r.payoff} 章）——发酵期太短` })
      }
      if (r.plan !== null && r.payoff > r.plan) {
        problems.push({ code: 'PAYOFF_LATE', level: 'INFO', id: r.id, detail: `${r.id} 比计划晚 ${r.payoff - r.plan} 章才收（计划第 ${r.plan} 章，实际第 ${r.payoff} 章）` })
      }
    }
    if (!r.resolved && r.plan !== null && r.remaining !== null && r.remaining < 0) {
      problems.push({
        code: 'OVERDUE', level: r.tier === '核心' ? 'BLOCK' : 'WARN', id: r.id,
        detail: `${r.id}（${r.tier}）逾期 ${r.overdueBy} 章未收：第 ${r.plantedAt ?? '?'} 章埋，计划第 ${r.plan} 章`,
        value: r.overdueBy,
      })
    }
    if (!r.resolved && r.plan === null && r.plantedAt !== null && current - r.plantedAt > staleAfter) {
      problems.push({
        code: 'STALE', level: 'WARN', id: r.id,
        detail: `${r.id} 埋了 ${current - r.plantedAt} 章仍无回收计划（第 ${r.plantedAt} 章埋）——要么排期，要么明确放弃`,
        value: current - r.plantedAt,
      })
    }
  }

  const openBigrams = open.map((r) => ({ id: r.id, grams: bigrams(r.setup), setup: r.setup }))
  for (let i = 0; i < openBigrams.length; i++) {
    for (let j = i + 1; j < openBigrams.length; j++) {
      const j2 = jaccard(openBigrams[i].grams, openBigrams[j].grams)
      if (j2 >= 0.75) {
        problems.push({
          code: 'DUP_THREAD', level: 'INFO', id: openBigrams[i].id,
          detail: `${openBigrams[i].id} 与 ${openBigrams[j].id} 描述高度重合（相似度 ${round(j2, 2)}）——重复埋点会互相稀释`,
          value: round(j2, 2),
        })
      }
    }
  }

  const rank: ThreadRow[] = [...open]
    .map((r) => ({ ...r, priority: r.overdueBy > 0 ? 1000 + r.overdueBy * r.weight : (r.urgency ?? 0) }))
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)
      || (a.plan ?? 1e9) - (b.plan ?? 1e9)
      || (a.plantedAt ?? 1e9) - (b.plantedAt ?? 1e9)
      || a.id.localeCompare(b.id))
    // P1-4：内部判定字段 resolved 不外泄（保持与 DSH 原版输出字段逐字段一致）
    .map(({ resolved: _resolved, ...rest }) => rest)

  const debt = round(open.reduce((n, r) => n + (r.overdueBy > 0 ? r.overdueBy * r.weight : 0), 0), 2)

  const out: ThreadsResult = {
    ok: rows.length > 0,
    currentChapter: current,
    open: open.length,
    closed: closed.length,
    bad,
    debt,
    rows: rank,
    top: rank.filter((r) => r.status !== '数据不足').slice(0, 3),
    problems,
    report: '',
  }
  out.report = summarizeThreads(out)
  return out
}

export function summarizeThreads(t: ThreadsResult): string {
  if (!t.ok) return '伏笔账：没有伏笔数据（需锻炉 foreshadows 形状的 [{id,setup,chapter,plan}]）'
  const lines: string[] = [`伏笔账（第 ${t.currentChapter} 章）：未收 ${t.open} 条／已收 ${t.closed} 条｜欠账点数 ${t.debt}`]
  const pick = t.top.length ? t.top : t.rows.slice(0, 3)
  for (const r of pick) {
    const plan = r.plan === null ? '无计划' : `计划第${r.plan}章`
    const urg = r.urgency === null ? '-' : r.urgency
    lines.push(`  ${r.id}［${r.tier}］${r.status}｜第${r.plantedAt ?? '?'}章埋 ${plan}｜紧急度 ${urg}｜${r.setup.slice(0, 28)}`)
  }
  const byCode = (code: string): ThreadProblem[] => t.problems.filter((p) => p.code === code)
  const overdue = byCode('OVERDUE')
  if (overdue.length) lines.push(`  逾期 ${overdue.length} 条，最急：${overdue.slice(0, 3).map((p) => p.id).join('、')}`)
  const stale = byCode('STALE')
  if (stale.length) lines.push(`  无排期 ${stale.length} 条：${stale.slice(0, 3).map((p) => p.id).join('、')}`)
  const dup = byCode('DUP_THREAD')
  if (dup.length) lines.push(`  疑似重复 ${dup.length} 处`)
  if (t.bad) lines.push(`  ${t.bad} 条记录缺 id 与描述，已跳过`)
  return lines.join('\n')
}

// 战役七（D176）：伏笔跨章 F-01 状态机（open|closed + 埋设/计划/回收章位校验）
// 思路参考 character-arc story-state-management（MIT）的 foreshadowing 状态与校验，字段与错误码自写。
export const F01_STATES = ['open', 'closed'] as const
export type F01State = (typeof F01_STATES)[number]
export interface F01Row {
  id: number
  code: string
  setup: string
  tier: string
  plantedChapter: number | null
  planChapter: number | null
  resolvedChapter: number | null
  state: F01State
  valid: boolean
  problems: Array<{ code: string; detail: string }>
}
export interface F01ListResult {
  ok: true
  novelId: number
  rows: F01Row[]
  summary: { total: number; open: number; closed: number; invalid: number }
}

function f01Err(code: string, message: string, status = 400): Error {
  return Object.assign(new Error(message), { status, code })
}
function chapterNoMap(db: DatabaseSync, novelId: number): { byId: Map<number, number>; byNo: Map<number, number> } {
  const rows = db.prepare(
    `SELECT c.id FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id
     WHERE c.novel_id = ? ORDER BY COALESCE(v.order_index, 999999), c.id`
  ).all(novelId) as Array<{ id: number }>
  const byId = new Map<number, number>()
  const byNo = new Map<number, number>()
  rows.forEach((r, i) => { byId.set(r.id, i + 1); byNo.set(i + 1, r.id) })
  return { byId, byNo }
}

export function listForeshadowCross(db: DatabaseSync, novelId: number): F01ListResult {
  const { byId } = chapterNoMap(db, novelId)
  const rows = db.prepare('SELECT * FROM foreshadow WHERE novel_id = ? ORDER BY id').all(novelId) as Array<Record<string, unknown>>
  const out: F01Row[] = rows.map((r) => {
    const id = Number(r.id)
    const planted = r.planted_chapter != null ? Number(r.planted_chapter) : (r.chapter_id != null ? (byId.get(Number(r.chapter_id)) ?? null) : null)
    const plan = r.plan_chapter != null ? Number(r.plan_chapter) : null
    const resolvedRaw = r.resolved_chapter ?? r.payoff_chapter
    const resolved = resolvedRaw != null ? Number(resolvedRaw) : null
    const declared = String(r.f01_state ?? '') === 'closed' || resolved !== null || isResolvedWord(r.status)
    const state: F01State = declared ? 'closed' : 'open'
    const problems: Array<{ code: string; detail: string }> = []
    if (state === 'closed' && resolved === null) problems.push({ code: 'F01_CLOSED_NEEDS_CHAPTER', detail: '状态为 closed 但没有实际回收章' })
    if (planted !== null && resolved !== null && resolved < planted) problems.push({ code: 'F01_RESOLVE_BEFORE_PLANT', detail: `回收章 ${resolved} 早于埋设章 ${planted}` })
    if (planted !== null && plan !== null && plan < planted) problems.push({ code: 'F01_PLAN_BEFORE_PLANT', detail: `计划回收章 ${plan} 早于埋设章 ${planted}` })
    if (plan !== null && resolved !== null && resolved > plan) problems.push({ code: 'F01_PAYOFF_LATE', detail: `实际回收第 ${resolved} 章晚于计划第 ${plan} 章` })
    return {
      id, code: String(r.code ?? '') || `F-${String(id).padStart(2, '0')}`, setup: String(r.content ?? ''),
      tier: normalizeTier(r.tier), plantedChapter: planted, planChapter: plan, resolvedChapter: resolved,
      state, valid: problems.length === 0, problems
    }
  })
  return {
    ok: true, novelId, rows: out,
    summary: { total: out.length, open: out.filter((r) => r.state === 'open').length, closed: out.filter((r) => r.state === 'closed').length, invalid: out.filter((r) => !r.valid).length }
  }
}

export function createForeshadowF01(
  db: DatabaseSync, novelId: number,
  input: { setup?: unknown; plantedChapter?: unknown; planChapter?: unknown; tier?: unknown; code?: unknown }
): { ok: true; row: F01Row } {
  const setup = String(input.setup ?? '').trim()
  if (!setup) throw f01Err('F01_SETUP_REQUIRED', '伏笔内容不能为空')
  const planted = Number(input.plantedChapter)
  if (!Number.isInteger(planted) || planted <= 0) throw f01Err('F01_PLANT_CHAPTER_REQUIRED', 'plantedChapter 必须为正整数')
  const plan = input.planChapter === undefined || input.planChapter === null || input.planChapter === '' ? null : Number(input.planChapter)
  if (plan !== null && (!Number.isInteger(plan) || plan <= 0)) throw f01Err('F01_PLAN_INVALID', 'planChapter 必须为正整数')
  if (plan !== null && plan < planted) throw f01Err('F01_PLAN_BEFORE_PLANT', `计划回收章 ${plan} 早于埋设章 ${planted}`)
  const { byNo } = chapterNoMap(db, novelId)
  const maxRow = db.prepare('SELECT COUNT(*) AS n FROM foreshadow WHERE novel_id = ?').get(novelId) as { n: number }
  const code = String(input.code ?? '').trim().slice(0, 30) || `F-${String(Number(maxRow.n) + 1).padStart(2, '0')}`
  const rid = db.prepare(
    `INSERT INTO foreshadow (novel_id, chapter_id, content, status, code, planted_chapter, plan_chapter, f01_state, tier)
     VALUES (?, ?, ?, 'laid', ?, ?, ?, 'open', ?)`
  ).run(novelId, byNo.get(planted) ?? null, setup.slice(0, 5000), code, planted, plan, normalizeTier(input.tier))
  const row = listForeshadowCross(db, novelId).rows.find((r) => r.id === Number(rid.lastInsertRowid))!
  return { ok: true, row }
}

export function transitionForeshadowF01(
  db: DatabaseSync, novelId: number, foreshadowId: number,
  input: { action?: unknown; chapterNo?: unknown; note?: unknown }
): { ok: true; row: F01Row } {
  const action = String(input.action ?? '')
  const raw = db.prepare('SELECT * FROM foreshadow WHERE id = ? AND novel_id = ?').get(foreshadowId, novelId) as Record<string, unknown> | undefined
  if (!raw) throw f01Err('F01_NOT_FOUND', '伏笔不存在', 404)
  const cur = listForeshadowCross(db, novelId).rows.find((r) => r.id === foreshadowId)!
  const planted = cur.plantedChapter
  const { byNo } = chapterNoMap(db, novelId)
  const code = String(raw.code ?? '') || cur.code
  if (action === 'plan') {
    const chapterNo = Number(input.chapterNo)
    if (!Number.isInteger(chapterNo) || chapterNo <= 0) throw f01Err('F01_CHAPTER_REQUIRED', 'chapterNo 必须为正整数')
    if (planted !== null && chapterNo < planted) throw f01Err('F01_PLAN_BEFORE_PLANT', `计划回收章 ${chapterNo} 早于埋设章 ${planted}`)
    db.prepare("UPDATE foreshadow SET plan_chapter = ?, code = ?, tier = ? WHERE id = ? AND novel_id = ?").run(chapterNo, code, cur.tier, foreshadowId, novelId)
  } else if (action === 'resolve') {
    if (cur.state === 'closed') throw f01Err('F01_ALREADY_CLOSED', '伏笔已回收，不能重复回收')
    const chapterNo = Number(input.chapterNo)
    if (!Number.isInteger(chapterNo) || chapterNo <= 0) throw f01Err('F01_CHAPTER_REQUIRED', '回收必须给出正整数 chapterNo')
    if (planted === null) throw f01Err('F01_PLANT_REQUIRED', '缺少埋设章，无法校验回收章位')
    if (chapterNo < planted) throw f01Err('F01_RESOLVE_BEFORE_PLANT', `回收章 ${chapterNo} 早于埋设章 ${planted}`)
    db.prepare(
      "UPDATE foreshadow SET resolved_chapter = ?, f01_state = 'closed', status = '已回收', code = ?, chapter_id = COALESCE(chapter_id, ?) WHERE id = ? AND novel_id = ?"
    ).run(chapterNo, code, byNo.get(planted) ?? null, foreshadowId, novelId)
  } else if (action === 'reopen') {
    if (cur.state !== 'closed') throw f01Err('F01_NOT_CLOSED', '只有已回收伏笔可以重开')
    db.prepare("UPDATE foreshadow SET resolved_chapter = NULL, f01_state = 'open', status = 'laid', code = ? WHERE id = ? AND novel_id = ?").run(code, foreshadowId, novelId)
  } else {
    throw f01Err('F01_INVALID_ACTION', 'action 必须是 plan/resolve/reopen')
  }
  return { ok: true, row: listForeshadowCross(db, novelId).rows.find((r) => r.id === foreshadowId)! }
}

/** settle 采纳后自动流转：补埋设章、把已有回收章的记录置 closed。返回变更计数。 */
export function autoAdvanceForeshadow(db: DatabaseSync, novelId: number): { planted: number; closed: number } {
  const { byId } = chapterNoMap(db, novelId)
  const rows = db.prepare('SELECT * FROM foreshadow WHERE novel_id = ?').all(novelId) as Array<Record<string, unknown>>
  let planted = 0
  let closed = 0
  for (const r of rows) {
    const id = Number(r.id)
    const p = r.planted_chapter != null ? Number(r.planted_chapter) : (r.chapter_id != null ? (byId.get(Number(r.chapter_id)) ?? null) : null)
    if (r.planted_chapter == null && p !== null) { db.prepare('UPDATE foreshadow SET planted_chapter = ? WHERE id = ?').run(p, id); planted += 1 }
    const resolvedRaw = r.resolved_chapter ?? r.payoff_chapter
    if (String(r.f01_state ?? '') !== 'closed' && resolvedRaw != null && p !== null && Number(resolvedRaw) >= p) {
      db.prepare("UPDATE foreshadow SET f01_state = 'closed', status = '已回收' WHERE id = ?").run(id)
      closed += 1
    }
  }
  return { planted, closed }
}
