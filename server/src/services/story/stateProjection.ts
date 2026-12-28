// 战役八（D177）：截至某章（含）的状态投影（as-of），6 类实体统一口径。
// 来源思路：character-arc story-state-management.ts:4-120（MIT，6 类实体与 asOfRows 按章回看、伏笔回收不得早于埋设）；
// 字段/文案/实现全部本项目自写。
import type { DatabaseSync } from 'node:sqlite'

export type ProjectionKind =
  | 'character_state' | 'world_rule' | 'foreshadowing' | 'relationship' | 'timeline' | 'countdown_clock'
export const PROJECTION_KINDS: ProjectionKind[] = [
  'character_state', 'world_rule', 'foreshadowing', 'relationship', 'timeline', 'countdown_clock'
]

export interface ProjectedEntity {
  kind: ProjectionKind
  id: string
  name: string
  summary: string
  fields: Record<string, unknown>
  sourceChapter: number | null
  evidence: string
  status?: string
  warnings?: string[]
}

export interface StateProjectionResult {
  ok: true
  novelId: number
  chapterId: number
  chapterNo: number
  counts: Record<ProjectionKind, number>
  entities: ProjectedEntity[]
  byKind: Record<ProjectionKind, ProjectedEntity[]>
  warnings: string[]
  unknown: ProjectionKind[]
}

function parseJson<T = Record<string, unknown>>(raw: unknown, fallback: T): T {
  if (raw && typeof raw === 'object') return raw as T
  try {
    const v = JSON.parse(String(raw ?? ''))
    return (v && typeof v === 'object' ? v : fallback) as T
  } catch { return fallback }
}

function clip(s: unknown, n = 200): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
}

export function chapterNumberMap(db: DatabaseSync, novelId: number): { ids: number[]; byId: Map<number, number> } {
  const rows = db.prepare('SELECT id FROM chapter WHERE novel_id = ? ORDER BY id').all(novelId) as Array<{ id: number }>
  const byId = new Map<number, number>()
  rows.forEach((r, i) => byId.set(r.id, i + 1))
  return { ids: rows.map((r) => r.id), byId }
}

function emptyByKind(): Record<ProjectionKind, ProjectedEntity[]> {
  return {
    character_state: [], world_rule: [], foreshadowing: [], relationship: [], timeline: [], countdown_clock: []
  }
}

export function asOfChapter(db: DatabaseSync, novelId: number, chapterId: number): StateProjectionResult {
  const map = chapterNumberMap(db, novelId)
  const chapterNo = map.byId.get(chapterId)
  if (chapterNo === undefined) throw Object.assign(new Error('章节不存在'), { status: 404, expose: true })
  const byKind = emptyByKind()
  const warnings: string[] = []
  const unknown: ProjectionKind[] = []
  const push = (e: ProjectedEntity): void => { byKind[e.kind].push(e) }

  // ---------- 1) character_state：名册（first_chapter<=asOf）+ ledger 最新状态 + state_delta 角色差量 ----------
  const roster = db.prepare(
    'SELECT id, name, role_type, arc_stage, goal, weakness, status, first_chapter FROM character WHERE novel_id = ? ORDER BY id'
  ).all(novelId) as Array<{ id: number; name: string; role_type: string; arc_stage: string; goal: string; weakness: string; status: string; first_chapter: number | null }>
  const charState = new Map<string, ProjectedEntity>()
  for (const c of roster) {
    if (c.first_chapter != null && c.first_chapter > chapterNo) continue
    charState.set(c.name || `#${c.id}`, {
      kind: 'character_state', id: `char:${c.id}`, name: c.name || `#${c.id}`,
      summary: [c.role_type && `分级:${c.role_type}`, c.arc_stage && `弧光:${c.arc_stage}`].filter(Boolean).join('；') || '名册角色',
      fields: { roleType: c.role_type, arcStage: c.arc_stage, goal: c.goal, weakness: c.weakness, status: c.status },
      sourceChapter: c.first_chapter ?? null, evidence: 'character'
    })
  }
  const ledger = db.prepare(
    "SELECT id, kind, subject, value, chapter, note FROM ledger_entry WHERE novel_id = ? AND kind IN ('state','character_state') AND (chapter IS NULL OR chapter <= ?) ORDER BY chapter, id"
  ).all(novelId, chapterNo) as Array<{ id: number; kind: string; subject: string; value: string; chapter: number | null; note: string }>
  for (const r of ledger) {
    const name = r.subject || `ledger#${r.id}`
    const prev = charState.get(name)
    const parsed = parseJson<Record<string, unknown>>(r.value, {})
    const stateVal = Object.keys(parsed).length > 0 ? parsed : { state: r.value }
    charState.set(name, {
      kind: 'character_state', id: prev?.id ?? `ledger:${r.id}`, name,
      summary: clip(r.value || r.note || '状态更新'),
      fields: { ...(prev?.fields ?? {}), ...stateVal, rawState: r.value, note: r.note },
      sourceChapter: r.chapter ?? prev?.sourceChapter ?? null,
      evidence: r.note || `ledger:${r.kind}:${name}`
    })
  }
  const deltaRows = db.prepare(
    'SELECT d.id, d.chapter_id, d.payload_json, d.evidence_quote, c.id AS cid FROM state_delta d LEFT JOIN chapter c ON c.id = d.chapter_id WHERE d.novel_id = ? ORDER BY d.id'
  ).all(novelId) as Array<{ id: number; chapter_id: number | null; payload_json: string; evidence_quote: string; cid: number | null }>
  const stateDeltaRows = deltaRows.filter((d) => {
    const no = d.chapter_id != null ? map.byId.get(d.chapter_id) : null
    return no == null ? true : no <= chapterNo
  })
  for (const d of stateDeltaRows) {
    const delta = parseJson<Record<string, unknown>>(d.payload_json, {}).delta as Record<string, unknown> | undefined
    const chars = Array.isArray(delta?.characters) ? delta!.characters as Array<Record<string, unknown>> : []
    for (const ch of chars) {
      const name = String(ch.name ?? '').trim()
      if (!name) continue
      const prev = charState.get(name)
      const fields = { ...(prev?.fields ?? {}) }
      for (const k of ['location', 'physicalState', 'mentalState', 'arcProgression', 'inventory']) {
        if (ch[k] !== undefined) fields[k] = ch[k]
      }
      charState.set(name, {
        kind: 'character_state', id: prev?.id ?? `delta:${d.id}:${name}`, name,
        summary: clip(ch.summary ?? fields.mentalState ?? fields.location ?? '状态差量'),
        fields, sourceChapter: d.chapter_id != null ? map.byId.get(d.chapter_id) ?? null : null,
        evidence: clip(d.evidence_quote)
      })
    }
  }
  for (const e of charState.values()) push(e)
  if (byKind.character_state.length === 0) unknown.push('character_state')

  // APPEND_PROJECTION
  // ---------- 2) world_rule：世界书规则类条目（first_chapter<=asOf）+ state_delta 世界规则 ----------
  const ruleTypes = new Set(['规则', '世界规则', 'rule', '禁忌', '力量体系', '体系', '法则'])
  const entries = db.prepare(
    'SELECT id, name, type, description, first_chapter, status FROM world_entry WHERE novel_id = ? ORDER BY id'
  ).all(novelId) as Array<{ id: number; name: string; type: string; description: string; first_chapter: number | null; status: string }>
  for (const e of entries) {
    if (e.first_chapter != null && e.first_chapter > chapterNo) continue
    if (!ruleTypes.has(e.type) && !/规则|禁忌|法则/.test(e.name)) continue
    push({
      kind: 'world_rule', id: `world:${e.id}`, name: e.name || `#${e.id}`,
      summary: clip(e.description, 240), fields: { type: e.type, description: e.description, status: e.status },
      sourceChapter: e.first_chapter ?? null, evidence: 'world_entry', status: e.status || 'active'
    })
  }
  for (const d of stateDeltaRows) {
    const delta = parseJson<Record<string, unknown>>(d.payload_json, {}).delta as Record<string, unknown> | undefined
    const rules = Array.isArray(delta?.worldRules) ? delta!.worldRules as Array<Record<string, unknown>> : []
    for (const r of rules) {
      const name = String(r.name ?? r.rule ?? '').trim()
      if (!name) continue
      push({
        kind: 'world_rule', id: `delta:${d.id}:rule:${name}`, name,
        summary: clip(r.description ?? r.rule ?? name, 240), fields: { ...r },
        sourceChapter: d.chapter_id != null ? map.byId.get(d.chapter_id) ?? null : null,
        evidence: clip(d.evidence_quote), status: 'active'
      })
    }
  }
  if (byKind.world_rule.length === 0) unknown.push('world_rule')

  // ---------- 3) foreshadowing：埋设章<=asOf；回收不得早于埋设；状态机 open/closed/abandoned ----------
  const fsRows = db.prepare(
    'SELECT id, chapter_id, content, status, code, planted_chapter, plan_chapter, resolved_chapter, payoff_chapter, f01_state, tier FROM foreshadow WHERE novel_id = ? ORDER BY id'
  ).all(novelId) as Array<{
    id: number; chapter_id: number | null; content: string; status: string; code: string
    planted_chapter: number | null; plan_chapter: number | null; resolved_chapter: number | null
    payoff_chapter: number | null; f01_state: string; tier: string
  }>
  for (const f of fsRows) {
    const planted = f.planted_chapter ?? (f.chapter_id != null ? map.byId.get(f.chapter_id) ?? null : null)
    if (planted != null && planted > chapterNo) continue
    const resolved = f.resolved_chapter ?? f.payoff_chapter
    const eWarn: string[] = []
    if (resolved != null && planted != null && resolved < planted) {
      eWarn.push('RESOLVED_BEFORE_PLANTED')
      warnings.push(`伏笔 #${f.id} 回收章（${resolved}）早于埋设章（${planted}），已标记非法`)
    }
    let state: 'open' | 'closed' | 'abandoned' = 'open'
    if (f.status === 'abandoned' || f.status === 'dropped' || f.f01_state === 'abandoned') state = 'abandoned'
    else if (resolved != null && planted != null && resolved >= planted && resolved <= chapterNo) state = 'closed'
    else if (resolved != null && planted == null && resolved <= chapterNo) state = 'closed'
    push({
      kind: 'foreshadowing', id: `foreshadow:${f.id}`, name: f.code || `F-${String(f.id).padStart(2, '0')}`,
      summary: clip(f.content, 220),
      fields: { plantedChapter: planted, planChapter: f.plan_chapter, resolvedChapter: resolved, tier: f.tier, rawStatus: f.status, valid: eWarn.length === 0 },
      sourceChapter: planted, evidence: clip(f.content), status: state,
      ...(eWarn.length > 0 ? { warnings: eWarn } : {})
    })
  }
  for (const d of stateDeltaRows) {
    const delta = parseJson<Record<string, unknown>>(d.payload_json, {}).delta as Record<string, unknown> | undefined
    const items = Array.isArray(delta?.foreshadowing) ? delta!.foreshadowing as Array<Record<string, unknown>> : []
    for (const f of items) {
      const content = String(f.content ?? f.name ?? '').trim()
      if (!content) continue
      push({
        kind: 'foreshadowing', id: `delta:${d.id}:fs:${clip(content, 24)}`, name: String(f.code ?? ''),
        summary: clip(content, 220),
        fields: { op: String(f.op ?? f.action ?? 'planted'), ...f },
        sourceChapter: d.chapter_id != null ? map.byId.get(d.chapter_id) ?? null : null,
        evidence: clip(d.evidence_quote),
        status: String(f.op ?? f.action ?? '') === 'resolved' ? 'closed' : 'open'
      })
    }
  }
  if (byKind.foreshadowing.length === 0) unknown.push('foreshadowing')

  // ---------- 4) relationship：since_chapter<=asOf ----------
  const relRows = db.prepare(
    `SELECT r.id, r.relation, r.note, r.since_chapter, r.surface, r.truth, r.trigger, r.gain_loss,
            r.after_change, r.evidence_level, r.knowledge_state, a.name AS from_name, b.name AS to_name
     FROM character_relation r
     LEFT JOIN character a ON a.id = r.from_id LEFT JOIN character b ON b.id = r.to_id
     WHERE r.novel_id = ? AND (r.since_chapter IS NULL OR r.since_chapter <= ?) ORDER BY r.id`
  ).all(novelId, chapterNo) as Array<Record<string, unknown>>
  for (const r of relRows) {
    const from = String(r.from_name ?? ''); const to = String(r.to_name ?? '')
    push({
      kind: 'relationship', id: `relation:${r.id}`, name: `${from}→${to}`,
      summary: clip(`${r.relation ?? ''}${r.truth ? `（真实：${r.truth}）` : ''}`),
      fields: {
        relation: r.relation, note: r.note, surface: r.surface, truth: r.truth, trigger: r.trigger,
        gainLoss: r.gain_loss, afterChange: r.after_change, evidenceLevel: r.evidence_level, knowledgeState: r.knowledge_state
      },
      sourceChapter: (r.since_chapter as number | null) ?? null, evidence: clip(r.note ?? r.relation ?? '')
    })
  }
  if (byKind.relationship.length === 0) unknown.push('relationship')

  // ---------- 5) timeline：章节号<=asOf ----------
  const tlRows = db.prepare(
    'SELECT id, chapter_id, title, content, time_ref FROM timeline_event WHERE novel_id = ? ORDER BY id'
  ).all(novelId) as Array<{ id: number; chapter_id: number | null; title: string; content: string; time_ref: string }>
  for (const t of tlRows) {
    const no = t.chapter_id != null ? map.byId.get(t.chapter_id) ?? null : null
    if (no != null && no > chapterNo) continue
    push({
      kind: 'timeline', id: `timeline:${t.id}`, name: t.title || `事件#${t.id}`,
      summary: clip(t.content, 220), fields: { timeRef: t.time_ref, content: t.content },
      sourceChapter: no, evidence: clip(t.content)
    })
  }
  for (const d of stateDeltaRows) {
    const delta = parseJson<Record<string, unknown>>(d.payload_json, {}).delta as Record<string, unknown> | undefined
    const items = Array.isArray(delta?.timeline) ? delta!.timeline as Array<Record<string, unknown>> : []
    for (const t of items) {
      const title = String(t.title ?? t.event ?? '').trim()
      if (!title) continue
      push({
        kind: 'timeline', id: `delta:${d.id}:tl:${clip(title, 24)}`, name: title,
        summary: clip(t.content ?? title, 220), fields: { ...t },
        sourceChapter: d.chapter_id != null ? map.byId.get(d.chapter_id) ?? null : null,
        evidence: clip(d.evidence_quote)
      })
    }
  }
  if (byKind.timeline.length === 0) unknown.push('timeline')

  // ---------- 6) countdown_clock：按章推算剩余量 ----------
  const cdRows = db.prepare(
    'SELECT id, name, total_units, elapsed_units, start_chapter, due_chapter, status, note FROM story_countdown WHERE novel_id = ? ORDER BY id'
  ).all(novelId) as Array<{ id: number; name: string; total_units: number; elapsed_units: number; start_chapter: number; due_chapter: number | null; status: string; note: string }>
  for (const c of cdRows) {
    if (c.start_chapter > chapterNo) continue
    const consumed = Math.max(0, Number(c.total_units || 0) - Number(c.elapsed_units || 0) - Math.max(0, chapterNo - c.start_chapter))
    const remaining = Math.max(0, consumed)
    push({
      kind: 'countdown_clock', id: `countdown:${c.id}`, name: c.name || `倒计时#${c.id}`,
      summary: `截至第 ${chapterNo} 章剩余 ${remaining} 章` + (c.due_chapter ? `（到期第 ${c.due_chapter} 章）` : ''),
      fields: { totalUnits: c.total_units, elapsedUnits: c.elapsed_units, remaining, startChapter: c.start_chapter, dueChapter: c.due_chapter, note: c.note },
      sourceChapter: c.start_chapter, evidence: clip(c.note || c.name),
      status: remaining <= 0 ? 'overdue' : (c.status === 'done' ? 'done' : 'active')
    })
  }
  for (const d of stateDeltaRows) {
    const delta = parseJson<Record<string, unknown>>(d.payload_json, {}).delta as Record<string, unknown> | undefined
    const items = Array.isArray(delta?.countdowns) ? delta!.countdowns as Array<Record<string, unknown>> : []
    for (const c of items) {
      const name = String(c.name ?? '').trim()
      if (!name) continue
      push({
        kind: 'countdown_clock', id: `delta:${d.id}:cd:${clip(name, 24)}`, name,
        summary: clip(c.note ?? name, 200), fields: { ...c },
        sourceChapter: d.chapter_id != null ? map.byId.get(d.chapter_id) ?? null : null,
        evidence: clip(d.evidence_quote), status: 'active'
      })
    }
  }
  if (byKind.countdown_clock.length === 0) unknown.push('countdown_clock')

  const entities = PROJECTION_KINDS.flatMap((k) => byKind[k])
  const counts = Object.fromEntries(PROJECTION_KINDS.map((k) => [k, byKind[k].length])) as Record<ProjectionKind, number>
  return { ok: true, novelId, chapterId, chapterNo, counts, entities, byKind, warnings, unknown }
}

export function projectionPromptBlock(db: DatabaseSync, novelId: number, chapterId: number, maxChars = 1600): string {
  try {
    const p = asOfChapter(db, novelId, chapterId)
    const lines: string[] = [`【状态投影（截至第 ${p.chapterNo} 章）】`]
    for (const k of PROJECTION_KINDS) {
      const items = p.byKind[k]
      if (items.length === 0) continue
      lines.push(`- ${k}（${items.length}）：` + items.slice(0, 6).map((e) => `${e.name}${e.summary ? `=${e.summary.slice(0, 48)}` : ''}${e.status ? `[${e.status}]` : ''}`).join('；'))
    }
    if (lines.length === 1) return ''
    return lines.join('\n').slice(0, maxChars)
  } catch { return '' }
}
