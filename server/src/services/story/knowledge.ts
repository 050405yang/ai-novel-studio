/**
 * 来源：dsh-novel-suite v0.9.0（MIT）移植/适配；版权与许可见仓库根 NOTICE。
 * story/knowledge.ts —— 信息可见性分层（纯函数核心）。
 *
 * 治的病：设定分板块（众所周知 / 少数人不知道 / 特定人群 / 极少数人）只有「逐人手工声明不知道」——
 * 没声明 = 模型自由发挥，后期设定会被提前泄底（小组织的小弟把上层机密当引子说出来）。
 * 数据两层：规则层（谁可以知道，带时间门 since/until 与受众谓词）+ 覆盖层 cognition（实际谁知道）。
 * 口径：未标注默认公开；规则只收紧不放宽；冲突只点名不拦写；不得知道条目按条数封顶、整条呈现。
 */
import { text, list, strings } from './shared'

export const KNOWLEDGE_SCOPES = ['公开', '众所周知', '圈内', '少数', '绝密', '无人']
export const AUDIENCE_KINDS = ['all', 'list', 'group', 'level', 'any', 'none']
export const KNOWLEDGE_PACK_CAP = 8

const SCOPE_AUDIENCE: Record<string, string[]> = {
  众所周知: ['all'],
  圈内: ['group', 'level', 'any'],
  少数: ['list'],
  绝密: ['list'],
  无人: ['none'],
}

export interface Audience {
  kind: string
  value: string | string[] | null
  except: string[]
  of: Array<{ kind: string; value: string | string[] }>
}

export interface VisibilityRule {
  info: string
  scope: string
  audience: Audience
  since: number | null
  until: number | null
  keywords: string[]
  note: string
}

export interface VisibilityLedger {
  version: number
  groups: Record<string, string[]>
  rules: VisibilityRule[]
  problems: Array<{ code: string; row: number; message: string }>
}

export interface CognitionRow {
  subject: string
  info: string
  verb: 'knows' | 'doesNotKnow'
  chapter: number
  via?: string
  [k: string]: unknown
}

export function normalizeVisibilityRules(raw: unknown): VisibilityLedger {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawGroups = source.groups && typeof source.groups === 'object' && !Array.isArray(source.groups) ? (source.groups as Record<string, unknown>) : {}
  const groups: Record<string, string[]> = {}
  for (const [name, members] of Object.entries(rawGroups)) {
    const key = text(name, 80)
    if (key) groups[key] = strings(members, 80)
  }
  const rows: unknown[] = Array.isArray(raw) ? (raw as unknown[]) : list(source.rules)
  const problems: VisibilityLedger['problems'] = []
  const rules: VisibilityRule[] = []
  const seen = new Set<string>()
  rows.forEach((row, i) => {
    const bad = (code: string, message: string): void => { problems.push({ code, row: i + 1, message }) }
    const r = row && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>) : null
    if (!r) { bad('ROW_INVALID', '规则行必须是对象'); return }
    const info = text(r.info, 500)
    if (!info) { bad('INFO_REQUIRED', '命题（info）必填'); return }
    if (seen.has(info)) { bad('INFO_DUPLICATED', `命题「${info}」重复声明——只保留第一条，删掉多余行`); return }
    const scope = text(r.scope, 20)
    if (!KNOWLEDGE_SCOPES.includes(scope)) { bad('SCOPE_UNKNOWN', `档位「${String(r.scope ?? '')}」不在词表（${KNOWLEDGE_SCOPES.join(' / ')}）`); return }
    const audience = normalizeAudience(scope, r.audience, groups, bad)
    if (audience === null) return
    const since = Number.isInteger(r.since) && Number(r.since) > 0 ? Number(r.since) : null
    const until = Number.isInteger(r.until) && Number(r.until) > 0 ? Number(r.until) : null
    if (since !== null && until !== null && since >= until) { bad('GATE_ORDER', `since（${since}）必须小于 until（${until}）`); return }
    seen.add(info)
    rules.push({ info, scope, audience, since, until, keywords: strings(r.keywords, 80), note: text(r.note, 500) })
  })
  return { version: 1, groups, rules, problems }
}

function normalizeAudience(
  scope: string,
  rawA: unknown,
  groups: Record<string, string[]>,
  bad: (code: string, message: string) => void
): Audience | null {
  const a = rawA && typeof rawA === 'object' && !Array.isArray(rawA) ? (rawA as Record<string, unknown>) : null
  if (scope === '公开') {
    if (a) { bad('AUDIENCE_UNEXPECTED', '公开档不需要受众——要限制就换档位'); return null }
    return { kind: 'all', value: null, except: [], of: [] }
  }
  const allowed = SCOPE_AUDIENCE[scope] ?? []
  if (scope === '众所周知') {
    const kind = a ? text(a.kind, 20) : 'all'
    if (kind !== 'all') { bad('AUDIENCE_MISMATCH', '众所周知档的受众只认 all（「少数人不知道」用 except 列名字）'); return null }
    return { kind: 'all', value: null, except: strings(a?.except, 80), of: [] }
  }
  if (scope === '无人') {
    const kind = a ? text(a.kind, 20) : 'none'
    if (kind !== 'none') { bad('AUDIENCE_MISMATCH', '无人档的受众只认 none'); return null }
    return { kind: 'none', value: null, except: [], of: [] }
  }
  if (!a) { bad('AUDIENCE_REQUIRED', `${scope}档必须声明受众（谁可以知道）`); return null }
  const kind = text(a.kind, 20)
  if (!AUDIENCE_KINDS.includes(kind)) { bad('AUDIENCE_KIND_UNKNOWN', `受众 kind「${String(a.kind ?? '')}」不在词表（${AUDIENCE_KINDS.join(' / ')}）`); return null }
  if (!allowed.includes(kind)) { bad('AUDIENCE_MISMATCH', `${scope}档的受众只认 ${allowed.join(' / ')}`); return null }
  if (kind === 'list') {
    const value = strings(a.value, 80)
    if (!value.length) { bad('AUDIENCE_VALUE_REQUIRED', 'list 受众的 value 必须是非空名单'); return null }
    return { kind, value, except: [], of: [] }
  }
  if (kind === 'group' || kind === 'level') {
    const value = text(a.value, 80)
    if (!value) { bad('AUDIENCE_VALUE_REQUIRED', `${kind} 受众必须给群体名`); return null }
    if (!(value in groups)) { bad('GROUP_UNKNOWN', `群体「${value}」不在 groups 里定义`); return null }
    return { kind, value, except: [], of: [] }
  }
  const ofList = list<Record<string, unknown>>(a.of).map((sub) => {
    const k = text(sub?.kind, 20)
    const v = k === 'list' ? strings(sub?.value, 80) : text(sub?.value, 80)
    return { kind: k, value: v }
  }).filter((s) => ['list', 'group', 'level'].includes(s.kind) && (Array.isArray(s.value) ? s.value.length > 0 : s.value !== ''))
  if (!ofList.length) { bad('AUDIENCE_VALUE_REQUIRED', 'any 受众的 of 必须给至少一条 list / group / level'); return null }
  for (const s of ofList) {
    if ((s.kind === 'group' || s.kind === 'level') && typeof s.value === 'string' && !(s.value in groups)) { bad('GROUP_UNKNOWN', `any 里的群体「${s.value}」不在 groups 里定义`); return null }
  }
  return { kind: 'any', value: null, except: [], of: ofList }
}

function audienceMatches(audience: Audience | null | undefined, groups: Record<string, string[]>, name: string): boolean {
  if (!audience) return false
  if (audience.kind === 'all') return !audience.except.includes(name)
  if (audience.kind === 'list') return Array.isArray(audience.value) && audience.value.includes(name)
  if (audience.kind === 'group' || audience.kind === 'level') {
    const g = typeof audience.value === 'string' ? groups[audience.value] ?? [] : []
    return g.includes(name)
  }
  if (audience.kind === 'any') {
    return audience.of.some((s) => audienceMatches({ kind: s.kind, value: s.value, except: [], of: [] }, groups, name))
  }
  return false
}

function cognitionState(rows: unknown, atChapter: number | null): Map<string, { verb: string; chapter: number }> {
  const ordered: Array<{ key: string; verb: string; chapter: number; idx: number }> = []
  list<Record<string, unknown>>(rows).forEach((r, idx) => {
    if (!r || typeof r !== 'object') return
    const subject = text(r.subject, 80)
    const info = text(r.info, 500)
    if (!subject || !info) return
    if (r.verb !== 'knows' && r.verb !== 'doesNotKnow') return
    const chapter = Number.isInteger(r.chapter) ? Number(r.chapter) : 0
    if (atChapter !== null && chapter > atChapter) return
    ordered.push({ key: `${subject}\u0000${info}`, verb: String(r.verb), chapter, idx })
  })
  ordered.sort((a, b) => a.chapter - b.chapter || a.idx - b.idx)
  const map = new Map<string, { verb: string; chapter: number }>()
  for (const e of ordered) map.set(e.key, { verb: e.verb, chapter: e.chapter })
  return map
}

export interface KnowledgeDerivedRow {
  character: string
  info: string
  scope: string
  since: number | null
  verdict: 'allowed' | 'forbidden'
  reason: 'scope' | 'gate' | 'released' | 'none' | 'audience'
  state: 'may-know' | 'must-not-know' | 'conflict' | 'knows' | 'declared-unknown'
  chapter: number | null
}

export interface KnowledgeConflict {
  code: string
  character: string
  info: string
  chapter: number | null
  message: string
}

export function deriveKnowledge(
  ledger: VisibilityLedger | null | undefined,
  { cognition = [], cast = [], chapter = null }: { cognition?: unknown; cast?: unknown; chapter?: number | null } = {}
): { chapter: number | null; rows: KnowledgeDerivedRow[]; conflicts: KnowledgeConflict[] } {
  const { groups = {}, rules = [] } = ledger ?? {}
  const names = strings(cast, 80)
  const at = Number.isInteger(chapter) && Number(chapter) > 0 ? Number(chapter) : null
  const known = cognitionState(cognition, at)
  const rows: KnowledgeDerivedRow[] = []
  const conflicts: KnowledgeConflict[] = []
  for (const rule of rules) {
    if (rule.scope === '公开') continue
    for (const name of names) {
      let verdict: 'allowed' | 'forbidden' = 'forbidden'
      let reason: KnowledgeDerivedRow['reason'] = 'scope'
      if (rule.since !== null && at !== null && at < rule.since) { verdict = 'forbidden'; reason = 'gate' }
      else if (rule.until !== null && at !== null && at >= rule.until) { verdict = 'allowed'; reason = 'released' }
      else if (rule.audience?.kind === 'none') { verdict = 'forbidden'; reason = 'none' }
      else if (audienceMatches(rule.audience, groups, name)) { verdict = 'allowed'; reason = 'audience' }
      const dec = known.get(`${name}\u0000${rule.info}`)
      let state: KnowledgeDerivedRow['state'] = verdict === 'allowed' ? 'may-know' : 'must-not-know'
      if (dec?.verb === 'knows') {
        if (verdict === 'forbidden') {
          state = 'conflict'
          const code = reason === 'gate' ? 'KNOW_BEFORE_GATE' : 'KNOW_OUTSIDE_SCOPE'
          const why = reason === 'gate'
            ? `第 ${dec.chapter} 章已「知道」，但规则声明第 ${rule.since} 章才揭底`
            : `已「知道」，但不在「${rule.scope}」受众内`
          conflicts.push({ code, character: name, info: rule.info, chapter: dec.chapter, message: `${name} ${why}——若是有意提前泄密（泄密桥段），请改规则的 since 或档位并在 note 里写明来源；否则修正认知行` })
        } else state = 'knows'
      } else if (dec?.verb === 'doesNotKnow') state = 'declared-unknown'
      rows.push({ character: name, info: rule.info, scope: rule.scope, since: rule.since, verdict, reason, state, chapter: dec?.chapter ?? null })
    }
  }
  return { chapter: at, rows, conflicts }
}

export interface KnowledgeIssue {
  code: string
  severity: 'warn' | 'info'
  info?: string
  via?: string
  character?: string
  chapter?: number | null
  message: string
}

export function auditKnowledge(
  ledger: VisibilityLedger | null | undefined,
  { cognition = [], facts = [], cast = [], chapter = null, events = null }: { cognition?: unknown; facts?: unknown; cast?: unknown; chapter?: number | null; events?: unknown } = {}
): { issues: KnowledgeIssue[]; ok: boolean; conflicts: KnowledgeConflict[] } {
  const { rules = [] } = ledger ?? {}
  const at = Number.isInteger(chapter) && Number(chapter) > 0 ? Number(chapter) : null
  const derived = deriveKnowledge(ledger, { cognition, cast, chapter: at })
  const issues: KnowledgeIssue[] = derived.conflicts.map((c) => ({ ...c, severity: 'warn' as const }))
  const anyInfo = new Set<string>()
  const knowsInfo = new Set<string>()
  for (const r of list<Record<string, unknown>>(cognition)) {
    const info = text(r?.info, 500)
    if (!info) continue
    anyInfo.add(info)
    if (r.verb === 'knows') knowsInfo.add(info)
  }
  const factsText = JSON.stringify(list(facts))
  for (const rule of rules) {
    if (at !== null && rule.since !== null && at >= rule.since && !knowsInfo.has(rule.info)) {
      issues.push({ code: 'REVEAL_OVERDUE', severity: 'info', info: rule.info, message: `「${rule.info}」规则声明第 ${rule.since} 章起可揭，但至今没有任何认知行记下谁「知道」它——揭底桥段可能还没写，或认知行漏记` })
    }
    if (!anyInfo.has(rule.info) && !factsText.includes(rule.info)) {
      issues.push({ code: 'ORPHAN_RULE', severity: 'info', info: rule.info, message: `「${rule.info}」没有任何认知行引用，也未在事实账本出现——检查措辞是否与账本一致（对不上就静默失效）` })
    }
  }
  const eventIds = Array.isArray(events)
    ? new Set(events.map((e) => (typeof e === 'string' ? e : (e as { id?: unknown })?.id)).filter((x): x is string => typeof x === 'string' && x.length > 0))
    : null
  const knowsRows = list<Record<string, unknown>>(cognition).filter((r) => r && r.verb === 'knows' && text(r.subject, 80) && text(r.info, 500))
  for (const r of knowsRows) {
    const via = text(r.via, 80)
    if (!via) continue
    const subject = text(r.subject, 80)
    const info = text(r.info, 500)
    if (via.startsWith('事件:')) {
      const ref = via.slice(3).trim()
      if (eventIds !== null && !eventIds.has(ref)) {
        issues.push({ code: 'VIA_EVENT_UNKNOWN', severity: 'info', info, via, message: `${subject}「${info}」的来源指向事件「${ref}」，但传入的事件里没有这条——核对 id 或先补事件草稿` })
      }
      continue
    }
    if (via === subject) {
      issues.push({ code: 'VIA_SELF', severity: 'warn', info, via, message: `${subject}「${info}」的来源指向自己——传播链不能从自己起步，把 via 改成实际来源（人物名或 事件:id）` })
      continue
    }
    const mastered = knowsRows.some((t) => text(t.subject, 80) === via && text(t.info, 500) === info
      && (Number.isInteger(t.chapter) ? Number(t.chapter) : 0) <= (Number.isInteger(r.chapter) ? Number(r.chapter) : 0))
    if (!mastered) {
      issues.push({ code: 'VIA_SOURCE_UNKNOWN', severity: 'warn', info, via, message: `${subject}「${info}」声称来自 ${via}，但 ${via} 没有更早（同章或更早）的同一命题「知道」认知行——传播者必须先掌握：给 ${via} 补认知行，或改 via 指向真实来源` })
    }
  }
  return { issues, ok: issues.length === 0, conflicts: derived.conflicts }
}

export function buildKnowledgePack(
  ledger: VisibilityLedger | null | undefined,
  { cognition = [], cast = [], chapter = null, cap = KNOWLEDGE_PACK_CAP }: { cognition?: unknown; cast?: unknown; chapter?: number | null; cap?: number } = {}
): { lines: string[]; text: string; risks: Array<{ character: string; info: string; scope: string; reason: string; since: number | null }>; conflicts: KnowledgeConflict[]; restricted: number } {
  const { rules = [] } = ledger ?? {}
  const names = strings(cast, 80)
  const nameSet = new Set(names)
  const at = Number.isInteger(chapter) && Number(chapter) > 0 ? Number(chapter) : null
  const derived = deriveKnowledge(ledger, { cognition, cast: names, chapter: at })
  const mustByChar = new Map<string, string[]>()
  const risks: Array<{ character: string; info: string; scope: string; reason: string; since: number | null }> = []
  for (const row of derived.rows) {
    if (row.state !== 'must-not-know') continue
    const tag = row.reason === 'gate' ? `${row.scope}·第 ${row.since} 章前不可知`
      : row.reason === 'none' ? `${row.scope}·无人可知道`
        : `${row.scope}·受众外`
    if (!mustByChar.has(row.character)) mustByChar.set(row.character, [])
    mustByChar.get(row.character)!.push(`${row.info}（${tag}）`)
    risks.push({ character: row.character, info: row.info, scope: row.scope, reason: row.reason, since: row.since })
  }
  const known = cognitionState(cognition, at)
  const knowsByChar = new Map<string, string[]>()
  for (const [key, dec] of known) {
    if (dec.verb !== 'knows') continue
    const cut = key.indexOf('\u0000')
    const name = key.slice(0, cut)
    if (!nameSet.has(name)) continue
    if (!knowsByChar.has(name)) knowsByChar.set(name, [])
    knowsByChar.get(name)!.push(key.slice(cut + 1))
  }
  const lines: string[] = []
  for (const name of names) {
    const must = mustByChar.get(name) ?? []
    if (must.length) lines.push(`${name} 不得知道：${must.slice(0, cap).join('；')}`)
  }
  for (const name of names) {
    const ks = knowsByChar.get(name) ?? []
    if (ks.length) lines.push(`${name} 知道：${ks.slice(0, cap).join('；')}`)
  }
  if (lines.length) {
    lines.push('信息边界纪律：角色只能用自己知道的信息说话行事；「不得知道」的命题绝不能被该角色说出、暗示或提前利用——要提前泄露必须先把规则改档（那是作者的决定，不是笔误的遮羞布）。')
  }
  return { lines, text: lines.join('\n'), risks, conflicts: derived.conflicts, restricted: rules.filter((r) => r.scope !== '公开').length }
}

export interface KnowledgeHit {
  info: string
  scope: string
  term: string
  count: number
  snippet: string
  mustNotKnow: string[]
}

export function scanKnowledgeText(
  ledger: VisibilityLedger | null | undefined,
  { text: body = '', chapter = null, cast = [], cognition = [] }: { text?: unknown; chapter?: number | null; cast?: unknown; cognition?: unknown } = {}
): { hits: KnowledgeHit[]; ok: boolean } {
  const { rules = [] } = ledger ?? {}
  const at = Number.isInteger(chapter) && Number(chapter) > 0 ? Number(chapter) : null
  const source = typeof body === 'string' ? body : ''
  const derived = deriveKnowledge(ledger, { cognition, cast, chapter: at })
  const riskByInfo = new Map<string, string[]>()
  for (const row of derived.rows) {
    if (row.verdict !== 'forbidden') continue
    if (!riskByInfo.has(row.info)) riskByInfo.set(row.info, [])
    riskByInfo.get(row.info)!.push(row.character)
  }
  const hits: KnowledgeHit[] = []
  for (const rule of rules) {
    if (rule.scope === '公开') continue
    const terms = rule.keywords.length ? rule.keywords : [rule.info]
    for (const term of terms) {
      const idx = source.indexOf(term)
      if (idx === -1) continue
      const snippet = source.slice(Math.max(0, idx - 24), idx + term.length + 24).replace(/\n/g, ' ')
      hits.push({ info: rule.info, scope: rule.scope, term, count: source.split(term).length - 1, snippet, mustNotKnow: riskByInfo.get(rule.info) ?? [] })
    }
  }
  return { hits, ok: hits.length === 0 }
}
