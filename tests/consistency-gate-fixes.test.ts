// P1-3 修复：gate 禁用用户自供正则（OWASP WSTG-INJT-25）；applyAcks 的 ackAll 收紧
import { describe, expect, it } from 'vitest'
import { checkGates, applyAcks } from '../server/src/services/consistency/gate'

describe('P1-3 gate 安全与 ack 收紧', () => {
  it('kind=regex 不再执行用户正则：按字面关键词匹配（不抛错、不触发回溯）', () => {
    const r = checkGates('他推开门，手里拿着玉佩。', { musts: [{ label: '坏正则', kind: 'regex', value: '(a+)+$' }] })
    const must = r.gates.find((g) => g.id === 'must')!
    // 不再当正则执行；字面 '(a+)+$' 不在正文 → 未命中（reason 不是 regex-invalid）
    expect(must.missing[0].reason).toBe('not-found')
  })

  it('kind=regex 按字面命中时算命中（例如正文真的含该字面串）', () => {
    const r = checkGates('正文里有 (a+)+$ 这几个字符。', { musts: [{ label: '字面', kind: 'regex', value: '(a+)+$' }] })
    expect(r.gates.find((g) => g.id === 'must')!.status).toBe('PASS')
  })

  it('applyAcks：ackAll 不再一键放行（仍需逐项 ack）；理由太短被拒', () => {
    const r = checkGates('一二三。', { wordTarget: { target: 100, tolerance: 0.2 } })
    expect(r.status).toBe('WARN')
    const viaAll = applyAcks(r, [], '随便写点')
    expect(viaAll.accepted).toBe(false)
    expect(viaAll.unacknowledged).toContain('wordGate')
    expect(() => applyAcks(r, [{ ruleId: 'wordGate', reason: '短' }])).toThrow(/ack 需要/)
    const ok = applyAcks(r, [{ ruleId: 'wordGate', reason: '悬疑留白，故意短' }])
    expect(ok.accepted).toBe(true)
  })
})
