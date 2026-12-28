// 战役二（D168）：settle 证据校验——evidence_quote 必须逐字出现在该章正文中（≤300 字），否则拒收
// 战役六（D175）：统一走 consistency/quoteMatch（容忍空白/外层引号/省略号/全半角标点，不改词）
import { matchQuote } from '../consistency/quoteMatch.ts'
export const MAX_EVIDENCE_CHARS = 300

export interface EvidenceCheck {
  ok: boolean
  offset: number
  reason?: string
}

export function validateEvidenceQuote(content: string, quote: string): EvidenceCheck {
  const q = String(quote ?? '')
  if (!q.trim()) return { ok: false, offset: -1, reason: '证据引文为空' }
  if (q.length > MAX_EVIDENCE_CHARS) return { ok: false, offset: -1, reason: `证据引文超过 ${MAX_EVIDENCE_CHARS} 字` }
  const text = String(content ?? '')
  const m = matchQuote(text, q)
  if (!m.ok || m.index === undefined) return { ok: false, offset: -1, reason: '证据引文未逐字出现在本章正文中' }
  return { ok: true, offset: m.index }
}
