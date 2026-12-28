// 战役九（暂存，待集成）：审读结论三层口径（启发式观察 / 确定性门禁 / 语义结论）
// clean-room 自写；分层口径思路参考 general-novel-skill 的 heuristic_threshold_only 报告口径（MIT，仅思路，未复制代码/文案）。

export const VERDICT_LAYER_SCOPES = ['heuristic_observation', 'deterministic_gate', 'semantic_review'] as const
export type VerdictLayerScope = (typeof VERDICT_LAYER_SCOPES)[number]

export const HEURISTIC_NOTE = '启发式统计仅作观察参考，不单独决定阻断'

export interface HeuristicLayer {
  score: number | null
  scope: 'heuristic_observation'
  note: string
}

export interface GateLayer {
  pass: boolean
  blocking: boolean
  issues: unknown[]
  scope: 'deterministic_gate'
}

export interface SemanticLayer {
  verdict: string | null
  scope: 'semantic_review'
}

export interface VerdictLayers {
  heuristic: HeuristicLayer
  gate: GateLayer
  semantic: SemanticLayer
  blocking: boolean
  blockingReason: string
}

export interface VerdictGateInput {
  pass?: boolean
  blocking?: boolean
  issues?: unknown[]
}

export interface VerdictLayersInput {
  score?: number | null
  gate?: VerdictGateInput | null
  findings?: Array<{ severity?: string | null }> | null
  semanticVerdict?: string | null
}

function finiteScore(score: number | null | undefined): number | null {
  return typeof score === 'number' && Number.isFinite(score) ? score : null
}

export function buildVerdictLayers(input: VerdictLayersInput): VerdictLayers {
  const raw = input ?? {}
  const findings = Array.isArray(raw.findings) ? raw.findings : []
  const issues = Array.isArray(raw.gate?.issues) ? raw.gate!.issues.slice() : []
  const gateProvided = raw.gate !== null && raw.gate !== undefined
  const gatePass = !gateProvided || raw.gate!.pass !== false
  const gateBlocking = gateProvided && (raw.gate!.blocking === true || gatePass === false)
  const findingBlocks = findings.some((f) => String(f?.severity ?? '') === 'block')
  const blocking = gateBlocking || findingBlocks
  const reasons: string[] = []
  if (!gatePass) reasons.push('gate_failed')
  if (gateProvided && raw.gate!.blocking === true && gatePass) reasons.push('gate_blocking')
  if (findingBlocks) reasons.push('block_finding')
  const semantic = typeof raw.semanticVerdict === 'string' && raw.semanticVerdict.trim() ? raw.semanticVerdict.trim() : null
  return {
    heuristic: { score: finiteScore(raw.score), scope: 'heuristic_observation', note: HEURISTIC_NOTE },
    gate: { pass: gatePass, blocking: gateBlocking, issues, scope: 'deterministic_gate' },
    semantic: { verdict: semantic, scope: 'semantic_review' },
    blocking,
    blockingReason: blocking ? reasons.join('+') : 'none'
  }
}
