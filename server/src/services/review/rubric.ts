// 战役六（D175）：审读结论口径（verdict / veto / rubricScores，全部自写；未复制任何参考仓文案）
// 机制参考：oh-story story-review/references/quality-rubric.md:8-44（MIT，一票否决/结论分层思路）
import { matchQuote } from '../consistency/quoteMatch.ts'

export type ReviewVerdict = 'APPROVE' | 'CONCERNS' | 'REJECT'
export const REVIEW_VERDICTS: ReviewVerdict[] = ['APPROVE', 'CONCERNS', 'REJECT']

export const RUBRIC_DIMS = [
  { key: 'selling_point', label: '卖点兑现' },
  { key: 'conflict_drive', label: '冲突推进' },
  { key: 'emotion_ledger', label: '情绪账本' },
  { key: 'hook_expectation', label: '钩子期待' },
  { key: 'character_motivation', label: '人物动机' },
  { key: 'setting_consistency', label: '设定一致' },
  { key: 'style_readability', label: '文风可读' }
] as const
export const RUBRIC_KEYS = RUBRIC_DIMS.map((d) => d.key)

export const VETO_RULES = [
  { key: 'commercial_poison', label: '商业毒点' },
  { key: 'first_screen_drop', label: '首屏滑走' },
  { key: 'hard_plot_hole', label: '硬伤断裂' },
  { key: 'character_collapse', label: '人物崩坏' },
  { key: 'setting_break', label: '设定破功' }
] as const
export const VETO_KEYS = VETO_RULES.map((r) => r.key)

export interface VetoHit { key: string; label: string; hit: boolean; quote?: string; note?: string }
export interface RubricVerdictResult {
  verdict: ReviewVerdict
  veto: VetoHit[]
  rubricScores: Record<string, number | null>
  verdictSource: 'ai' | 'rule'
}

const SEV_RANK: Record<string, number> = { info: 0, warn: 1, block: 2 }
const VERDICT_RANK: Record<ReviewVerdict, number> = { APPROVE: 0, CONCERNS: 1, REJECT: 2 }

export function deriveVerdict(findings: Array<{ severity?: string }>, veto: VetoHit[] = []): ReviewVerdict {
  if (veto.some((v) => v.hit)) return 'REJECT'
  let top = 0
  for (const f of findings) {
    const r = SEV_RANK[String(f.severity ?? '')] ?? 0
    if (r > top) top = r
  }
  if (top >= 2) return 'REJECT'
  if (top === 1) return 'CONCERNS'
  return 'APPROVE'
}

function clampScore(v: unknown): number | null {
  const n = Number(v)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(100, Math.round(n)))
}

function normVeto(raw: unknown, content: string): VetoHit[] {
  const incoming = new Map<string, { hit: boolean; quote?: string; note?: string }>()
  const add = (key: string, hitRaw: unknown, quoteRaw: unknown, noteRaw: unknown): void => {
    if (!(VETO_KEYS as readonly string[]).includes(key)) return
    const hit = hitRaw === true || hitRaw === 1 || hitRaw === 'true' || hitRaw === '1'
    const quote = typeof quoteRaw === 'string' ? quoteRaw.trim() : ''
    const note = typeof noteRaw === 'string' ? noteRaw.slice(0, 200) : ''
    if (hit && quote) {
      const m = matchQuote(content, quote)
      if (!m.ok) return // 证据不成立的一票否决不采信（不造证据）
    }
    incoming.set(key, { hit, ...(quote ? { quote } : {}), ...(note ? { note } : {}) })
  }
  if (Array.isArray(raw)) {
    for (const it of raw) {
      if (typeof it === 'string') { add(it, true, '', ''); continue }
      if (!it || typeof it !== 'object') continue
      const o = it as Record<string, unknown>
      add(String(o.key ?? o.id ?? ''), o.hit ?? true, o.quote, o.note)
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>
        add(k, o.hit ?? true, o.quote, o.note)
      } else add(k, v, '', '')
    }
  } else if (typeof raw === 'string') {
    add(raw, true, '', '')
  }
  return VETO_RULES.map((r) => {
    const hit = incoming.get(r.key)
    return { key: r.key, label: r.label, hit: hit?.hit === true, ...(hit?.quote ? { quote: hit.quote } : {}), ...(hit?.note ? { note: hit.note } : {}) }
  })
}

function normScores(raw: unknown): Record<string, number | null> {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const out: Record<string, number | null> = {}
  for (const k of RUBRIC_KEYS) out[k] = clampScore(src[k])
  return out
}

export function normalizeRubricVerdict(
  raw: unknown,
  content: string,
  findings: Array<{ severity?: string; quote?: string }> = []
): RubricVerdictResult {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const veto = normVeto(src.veto, String(content ?? ''))
  const rubricScores = normScores(src.rubricScores)
  const derived = deriveVerdict(findings, veto)
  const rawVerdict = String(src.verdict ?? '').toUpperCase()
  const validRaw = (REVIEW_VERDICTS as string[]).includes(rawVerdict) ? (rawVerdict as ReviewVerdict) : null
  const verdict = validRaw && VERDICT_RANK[validRaw] >= VERDICT_RANK[derived] ? validRaw : derived
  return { verdict, veto, rubricScores, verdictSource: validRaw && verdict === validRaw ? 'ai' : 'rule' }
}
