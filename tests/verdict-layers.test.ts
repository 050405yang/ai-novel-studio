// 战役九（暂存，待集成）：结论三标签 verdictLayers 测试
import { describe, expect, it } from 'vitest'
import { buildVerdictLayers, HEURISTIC_NOTE } from '../server/src/services/review/verdictLayers'

describe('verdictLayers 结论三标签', () => {
  it('正例：三层各自带 scope；无阻断时 blocking=false 且 heuristic 分数原样保留', () => {
    const r = buildVerdictLayers({
      score: 90,
      gate: { pass: true, blocking: false, issues: [] },
      findings: [{ severity: 'warn' }, { severity: 'info' }],
      semanticVerdict: 'APPROVE'
    })
    expect(r.heuristic.score).toBe(90)
    expect(r.heuristic.scope).toBe('heuristic_observation')
    expect(r.heuristic.note).toBe(HEURISTIC_NOTE)
    expect(r.gate.pass).toBe(true)
    expect(r.gate.blocking).toBe(false)
    expect(r.gate.scope).toBe('deterministic_gate')
    expect(r.semantic.verdict).toBe('APPROVE')
    expect(r.semantic.scope).toBe('semantic_review')
    expect(r.blocking).toBe(false)
    expect(r.blockingReason).toBe('none')
  })

  it('反例：高 heuristic 分但 gate 失败 → blocking=true，启发式分不决定通过', () => {
    const r = buildVerdictLayers({
      score: 96,
      gate: { pass: false, issues: [{ code: 'GATE_FAIL' }] },
      findings: [],
      semanticVerdict: 'APPROVE'
    })
    expect(r.blocking).toBe(true)
    expect(r.gate.pass).toBe(false)
    expect(r.gate.blocking).toBe(true)
    expect(r.gate.issues.length).toBe(1)
    expect(r.heuristic.score).toBe(96)
    expect(r.heuristic.scope).toBe('heuristic_observation')
    expect(r.blockingReason).toContain('gate_failed')
  })

  it('反例：语义 APPROVE 但 findings 含 block → blocking 仍 true 且语义结论原样保留', () => {
    const r = buildVerdictLayers({
      score: 88,
      gate: { pass: true, blocking: false, issues: [] },
      findings: [{ severity: 'block' }],
      semanticVerdict: 'APPROVE'
    })
    expect(r.blocking).toBe(true)
    expect(r.blockingReason).toBe('block_finding')
    expect(r.gate.pass).toBe(true)
    expect(r.semantic.verdict).toBe('APPROVE')
    expect(r.semantic.scope).toBe('semantic_review')
  })

  it('边界：score 缺失/NaN→null；无 gate 输入不阻断；warn/info findings 不阻断', () => {
    const empty = buildVerdictLayers({})
    expect(empty.heuristic.score).toBeNull()
    expect(empty.gate.pass).toBe(true)
    expect(empty.gate.blocking).toBe(false)
    expect(empty.gate.issues).toEqual([])
    expect(empty.semantic.verdict).toBeNull()
    expect(empty.blocking).toBe(false)

    const nan = buildVerdictLayers({ score: Number.NaN, findings: [{ severity: 'warn' }, { severity: 'info' }] })
    expect(nan.heuristic.score).toBeNull()
    expect(nan.blocking).toBe(false)
  })

  it('边界：gate 仅 blocking=true（pass 未给）→ blocking=true 且原因是 gate_blocking', () => {
    const r = buildVerdictLayers({ score: 100, gate: { blocking: true }, semanticVerdict: 'REJECT' })
    expect(r.gate.pass).toBe(true)
    expect(r.gate.blocking).toBe(true)
    expect(r.blocking).toBe(true)
    expect(r.blockingReason).toBe('gate_blocking')
    expect(r.semantic.verdict).toBe('REJECT')
  })

  it('边界：gate 失败与 block finding 同时出现 → blockingReason 同时列出两项，issues 不被外部引用共享', () => {
    const issues = [{ code: 'X' }]
    const r = buildVerdictLayers({ score: 50, gate: { pass: false, issues }, findings: [{ severity: 'block' }] })
    expect(r.blocking).toBe(true)
    expect(r.blockingReason).toBe('gate_failed+block_finding')
    issues.push({ code: 'Y' })
    expect(r.gate.issues.length).toBe(1)
  })
})
