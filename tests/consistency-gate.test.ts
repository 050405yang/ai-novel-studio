// P3 迁移：DSH 写前门禁（checkGates / applyAcks）——确定性、只读、零模型调用
import { describe, expect, it } from 'vitest'
import { applyAcks, checkGates, summarizeGates } from '../server/src/services/consistency/gate'

describe('P3 写前门禁（gate 移植）', () => {
  it('must 契约项：命中 PASS，缺项 BLOCK，并给出原文 offset 与摘录', () => {
    const text = '林昭推开青铜门，只见铜扣上刻着一行小字。他低声道：「来了。」'
    const r = checkGates(text, { musts: [{ label: '铜扣', value: '铜扣' }, { label: '青铜门', value: '青铜门' }, { label: '玉佩', value: '玉佩' }] })
    expect(r.status).toBe('BLOCK')
    const must = r.gates.find((g) => g.id === 'must')!
    expect(must.status).toBe('BLOCK')
    expect(must.missing.map((m: any) => m.label)).toEqual(['玉佩'])
    expect(must.hit.some((h: any) => h.label === '铜扣' && typeof h.offset === 'number')).toBe(true)
    expect(must.remedy).toContain('玉佩')
  })

  it('must 同义 aliases：契约写铜扣、正文写铜质挂件算命中', () => {
    const r = checkGates('他摸着铜质挂件。', { musts: [{ label: '铜扣', value: '铜扣', aliases: ['铜质挂件'] }] })
    expect(r.gates.find((g) => g.id === 'must')?.status).toBe('PASS')
  })

  it('must regex 项：P1-3 起不再执行用户正则，按字面关键词匹配（非法正则也不抛错）', () => {
    const r = checkGates('abc', { musts: [{ label: '坏正则', kind: 'regex', value: '[' }] })
    const must = r.gates.find((g) => g.id === 'must')!
    expect(must.status).toBe('BLOCK')
    // 不再有 regex-invalid：按字面关键词 '[' 不命中 → not-found
    expect(must.missing[0].reason).toBe('not-found')
  })

  it('字数闸门：低于下限 WARN 并指出需扩写多少字；未设目标 SKIP', () => {
    const short = checkGates('一二三。', { wordTarget: { target: 100, tolerance: 0.2 } })
    const wg = short.gates.find((g) => g.id === 'wordGate')!
    expect(wg.status).toBe('WARN')
    expect(wg.verdict).toBe('short')
    expect(wg.verdict === 'short' ? wg.message : '').toContain('需扩写')
    const skip = checkGates('一二三。', {})
    expect(skip.gates.find((g) => g.id === 'wordGate')?.status).toBe('SKIP')
  })

  it('双时间线防剧透：正文出现作者真相词即 BLOCK', () => {
    const r = checkGates('他早知道玉佩是假的，却没说。', { timeline: { authorTruth: ['玉佩是假的'] } })
    const tl = r.gates.find((g) => g.id === 'timeline')!
    expect(tl.status).toBe('BLOCK')
    expect(tl.leaks[0].word).toBe('玉佩是假的')
  })

  it('角色出场对账：该出没出 / 不该出却出 都 WARN', () => {
    const r = checkGates('林昭站在门外。', { cast: { expected: ['林昭', '沈砚'], forbidden: ['玄冥子'] } })
    const cast = r.gates.find((g) => g.id === 'cast')!
    expect(cast.status).toBe('WARN')
    expect(cast.missing).toEqual(['沈砚'])
  })

  it('退化检测：段首/句首高频雷同 WARN；正文太短 SKIP', () => {
    const t = '他慢慢走过来，看着窗外。\n他慢慢走过来，心里想着事。\n他慢慢走过来，叹了口气。\n他慢慢走过来，又停了。他喊了一声。她没回头。'
    const r = checkGates(t, {})
    expect(r.gates.find((g) => g.id === 'degenerate')?.status).toBe('WARN')
    expect(checkGates('太短。', {}).gates.find((g) => g.id === 'degenerate')?.status).toBe('SKIP')
  })

  it('applyAcks：WARN 必须给具体理由才放行；空理由抛 ACK_MALFORMED；有 BLOCK 确认也救不了', () => {
    const r = checkGates('一二三。', { wordTarget: { target: 100, tolerance: 0.2 } })
    expect(r.status).toBe('WARN')
    expect(applyAcks(r, [], null).accepted).toBe(false)
    expect(() => applyAcks(r, [{ ruleId: 'wordGate', reason: '  ' }])).toThrow(/ack 需要/)
    const ok = applyAcks(r, [{ ruleId: 'wordGate', reason: '悬疑留白，故意短' }])
    expect(ok.accepted).toBe(true)
    expect(ok.result.gates.find((g) => g.id === 'wordGate')?.status).toBe('ACKNOWLEDGED')

    const blocked = checkGates('无。', { musts: ['玉佩'] })
    expect(blocked.status).toBe('BLOCK')
    expect(applyAcks(blocked, [], '全部确认').accepted).toBe(false)
  })

  it('summarizeGates 文本含判定与处方；同输入同输出', () => {
    const text = '林昭推开门。'
    const c = { musts: ['玉佩'], wordTarget: { target: 50, tolerance: 0.2 } }
    const a = checkGates(text, c)
    const b = checkGates(text, c)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    const s = summarizeGates(a)
    expect(s).toContain('闸门')
    expect(s).toContain('契约项核对')
  })
})
