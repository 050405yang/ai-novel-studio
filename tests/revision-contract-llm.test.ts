// 战役九（暂存，待集成）：审读发现→修稿合同 LLM 分支核心测试
import { describe, expect, it } from 'vitest'
import {
  buildRevisionContractMessages,
  draftRevisionContractWithDeps,
  normalizeRevisionContractLlm,
  REVISION_LLM_ERRORS,
  type RevisionContractDeps,
  type RevisionContractPromptInput,
  type RevisionMessage
} from '../server/src/services/review/revisionContractLlm'
import type { RevisionContract } from '../server/src/services/review/revisionContract'

const TEMPLATE = '正文：${content}\n发现项：${findings}\n作者指导：${authorGuidance}\n段落：${segments}\n严格 JSON 合同'

const fallbackContract = (): RevisionContract => ({
  authorGuidance: '', authorGuidanceSkipped: false,
  instructions: [{ target: 1, action: 'replace', text: '', linked: [], reason: 'LLM 不可用，留待手工处理', skipped: true, evidence: '' }]
})

const params: RevisionContractPromptInput = {
  content: '他推开门。门外站着一个撑黑伞的人。\n\n雨声压在屋檐上。',
  findings: [
    { findingId: 'f1', severity: 'high', message: '首屏缺少冲突', quote: '他推开门。', fixHint: '把冲突提前' },
    { findingId: 'f2', message: '段落重复解释' }
  ],
  authorGuidance: '把冲突提前，删掉重复心理描写',
  segments: [1, 2]
}

const validRaw = {
  authorGuidance: '把冲突提前，删掉重复心理描写',
  instructions: [
    { target: 1, action: 'replace', text: '雨声刚停，门就被踹开了。', linked: ['f1'], reason: '开篇缺少直接冲突', skipped: false, evidence: '' },
    { target: '[2]', action: 'delete', text: '', linked: [], reason: '与第 1 段重复解释', skipped: false, evidence: '' },
    { target: 3, action: 'insert_after', text: '', linked: ['f2'], reason: '作者要求补动作但暂无素材', skipped: true, evidence: '原文已有同类动作' }
  ]
}

function makeDeps(raw: unknown, over: Partial<RevisionContractDeps> = {}): { deps: RevisionContractDeps; state: { msgs: RevisionMessage[][]; ctxs: Array<{ taskType: string; label: string }>; fallbackCalls: number } } {
  const state = { msgs: [] as RevisionMessage[][], ctxs: [] as Array<{ taskType: string; label: string }>, fallbackCalls: 0 }
  const deps: RevisionContractDeps = {
    getTemplate: (taskType) => { expect(taskType).toBe('review_fix'); return TEMPLATE },
    callJson: async (messages, ctx) => { state.msgs.push(messages); state.ctxs.push(ctx); return raw },
    fallback: () => { state.fallbackCalls += 1; return fallbackContract() },
    ...over
  }
  return { deps, state }
}

describe('revisionContractLlm 正例', () => {
  it('合法 JSON → 合同通过、degraded:false、同构 RevisionContract，messages 无 ${ 残留', async () => {
    const { deps, state } = makeDeps(validRaw, { findingsRef: ['f1', 'f2'] })
    const r = await draftRevisionContractWithDeps(deps, params)
    expect(r.degraded).toBe(false)
    expect(state.fallbackCalls).toBe(0)
    expect(r.contract.authorGuidance).toBe('把冲突提前，删掉重复心理描写')
    expect(r.contract.authorGuidanceSkipped).toBe(false)
    expect(r.contract.instructions).toHaveLength(3)
    expect(r.contract.instructions.map((i) => i.target)).toEqual([1, 2, 3])
    expect(r.contract.instructions.map((i) => i.action)).toEqual(['replace', 'delete', 'insert_after'])
    const third = r.contract.instructions[2]
    expect(third.skipped).toBe(true)
    expect(third.evidence).toBe('原文已有同类动作')
    expect(state.ctxs[0]).toEqual({ taskType: 'review_fix', label: 'revision-contract' })
    const msg = state.msgs[0][0].content
    expect(msg).toContain('他推开门。')
    expect(msg).toContain('[f1]')
    expect(msg).toContain('引文：「他推开门。」')
    expect(msg).toContain('把冲突提前，删掉重复心理描写')
    expect(msg).toContain('1、2')
    expect(msg).not.toContain('${')
  })

  it('容错解析：```json 围栏 / 前后缀 / {contract:{...}} 包裹 / 字符串 findings 与字符串 segments', () => {
    const fenced = normalizeRevisionContractLlm('```json\n' + JSON.stringify(validRaw) + '\n```', ['f1', 'f2'])
    expect(fenced.contract).not.toBeNull()
    expect(fenced.reason).toBeNull()
    const wrapped = normalizeRevisionContractLlm('说明：' + JSON.stringify({ contract: validRaw }) + ' 完毕')
    expect(wrapped.contract).not.toBeNull()
    const msgs = buildRevisionContractMessages(TEMPLATE, {
      content: '正文甲', findings: '- [f9] 自定义发现项文本', authorGuidance: '', segments: '第 1、3 段'
    })
    expect(msgs[0].content).toContain('- [f9] 自定义发现项文本')
    expect(msgs[0].content).toContain('第 1、3 段')
    expect(msgs[0].content).toContain('未提供作者总体指导')
    expect(msgs[0].content).not.toContain('${')
  })

  it('仅有 authorGuidance（无 instructions）也是合法合同；target 支持数字与 "[n]"', () => {
    const n = normalizeRevisionContractLlm({ authorGuidance: '只改节奏', instructions: [] })
    expect(n.reason).toBeNull()
    expect(n.contract!.authorGuidance).toBe('只改节奏')
    expect(n.contract!.instructions).toEqual([])
    const t = normalizeRevisionContractLlm({ authorGuidance: 'g', instructions: [{ target: '3', action: 'delete', reason: '删重复' }] })
    expect(t.contract!.instructions[0].target).toBe(3)
  })
})

describe('revisionContractLlm 非法与回退', () => {
  it('非法 JSON / 非对象 / 空对象 / 无有效合同 → 回退 fallback + degraded:true + reason', async () => {
    const cases: Array<[unknown, string]> = [
      ['不是 JSON', REVISION_LLM_ERRORS.parse],
      [[], REVISION_LLM_ERRORS.notObject],
      [null, REVISION_LLM_ERRORS.parse],
      [{}, REVISION_LLM_ERRORS.missingField],
      [{ instructions: [] }, REVISION_LLM_ERRORS.emptyContract]
    ]
    for (const [raw, reason] of cases) {
      const { deps, state } = makeDeps(raw)
      const r = await draftRevisionContractWithDeps(deps, params)
      expect(r.degraded).toBe(true)
      expect(r.reason).toBe(reason)
      expect(r.contract).toEqual(fallbackContract())
      expect(state.fallbackCalls).toBe(1)
      const n = normalizeRevisionContractLlm(raw)
      expect(n.contract).toBeNull()
      expect(n.reason).toBe(reason)
    }
  })

  it('authorGuidance 被标 skipped（对象 skipped 或指令 kind=author_guidance）→ 非法 author_guidance_skipped', async () => {
    const raw1 = { authorGuidance: { text: '把冲突提前', skipped: true }, instructions: [{ target: 1, action: 'replace', text: '新段' }] }
    expect(normalizeRevisionContractLlm(raw1).reason).toBe('author_guidance_skipped')
    const raw2 = { authorGuidance: '把冲突提前', instructions: [{ target: 1, action: 'replace', text: '新段', skipped: true, reason: '跳过', kind: 'author_guidance' }] }
    expect(normalizeRevisionContractLlm(raw2).reason).toBe('author_guidance_skipped')
    const { deps } = makeDeps(raw1)
    const r = await draftRevisionContractWithDeps(deps, params)
    expect(r.degraded).toBe(true)
    expect(r.reason).toBe('author_guidance_skipped')
  })

  it('逐条无效指令丢弃（invalid_target / invalid_action / missing_text / skip_reason_required），有效指令保留', () => {
    const raw = {
      authorGuidance: 'g',
      instructions: [
        { target: 0, action: 'replace', text: 'x' },
        { target: 1, action: 'rewrite', text: 'x' },
        { target: 1, action: 'replace', text: '   ' },
        { target: 1, action: 'delete', skipped: true, reason: 'x' },
        { target: 1, action: 'replace', text: '有效替换', linked: ['f1'], reason: '有效' }
      ]
    }
    const n = normalizeRevisionContractLlm(raw)
    expect(n.contract).not.toBeNull()
    expect(n.contract!.instructions).toHaveLength(1)
    expect(n.contract!.instructions[0].text).toBe('有效替换')
    expect(n.dropped.map((d) => d.reason)).toEqual(['invalid_target', 'invalid_action', 'missing_text', 'skip_reason_required'])
    expect(n.dropped.map((d) => d.index)).toEqual([0, 1, 2, 3])
  })

  it('无 authorGuidance 且全部指令无效 → empty_contract 降级', async () => {
    const raw = { instructions: [{ target: 0, action: 'replace', text: 'x' }] }
    const n = normalizeRevisionContractLlm(raw)
    expect(n.contract).toBeNull()
    expect(n.reason).toBe('empty_contract')
    expect(n.dropped).toHaveLength(1)
    const { deps } = makeDeps(raw)
    const r = await draftRevisionContractWithDeps(deps, params)
    expect(r.degraded).toBe(true)
    expect(r.reason).toBe('empty_contract')
  })

  it('preview 校验不过 → 回退 fallback + degraded:true，保留 preview 的 reason', async () => {
    let seen: RevisionContract | null = null
    const { deps, state } = makeDeps(validRaw, {
      findingsRef: ['f1', 'f2'],
      preview: (c) => { seen = c; return { ok: false, reason: 'length_out_of_range' } }
    })
    const r = await draftRevisionContractWithDeps(deps, params)
    expect(r.degraded).toBe(true)
    expect(r.reason).toBe('length_out_of_range')
    expect(r.contract).toEqual(fallbackContract())
    expect(state.fallbackCalls).toBe(1)
    expect(seen).not.toBeNull()
    expect((seen as RevisionContract | null)!.instructions).toHaveLength(3)
  })

  it('preview 不合法且无 reason → preview_failed；非法输出时不调用 preview', async () => {
    const { deps } = makeDeps(validRaw, { findingsRef: ['f1', 'f2'], preview: () => ({ ok: false }) })
    const r1 = await draftRevisionContractWithDeps(deps, params)
    expect(r1.reason).toBe('preview_failed')

    let previewCalled = false
    const r2 = await draftRevisionContractWithDeps(makeDeps('not json', { preview: () => { previewCalled = true; return { ok: true } } }).deps, params)
    expect(r2.degraded).toBe(true)
    expect(previewCalled).toBe(false)
  })

  it('callJson 抛错 / getTemplate 抛错 → 回退 fallback（同一引用）+ degraded:true + llm_error，不抛', async () => {
    const fb = fallbackContract()
    const r1 = await draftRevisionContractWithDeps({
      getTemplate: () => TEMPLATE,
      callJson: async () => { throw new Error('timeout') },
      fallback: () => fb
    }, params)
    expect(r1.degraded).toBe(true)
    expect(r1.reason).toBe('llm_error')
    expect(r1.contract).toBe(fb)

    const r2 = await draftRevisionContractWithDeps({
      getTemplate: () => { throw new Error('db') },
      callJson: async () => validRaw,
      fallback: () => fb
    }, params)
    expect(r2.degraded).toBe(true)
    expect(r2.reason).toBe('llm_error')
    expect(r2.contract).toBe(fb)
  })
})

describe('revisionContractLlm findingId 引用校验', () => {
  const raw = {
    authorGuidance: 'g',
    instructions: [
      { target: 1, action: 'replace', text: '新段', linked: ['f1', 'ZZZ'], reason: 'r' },
      { target: 2, action: 'delete', linked: ['NOPE'], reason: '删' }
    ]
  }

  it('提供 findingsRef 时：不存在的 findingId 从 linked 移除并记 droppedRefs，条目保留', () => {
    const n = normalizeRevisionContractLlm(raw, ['f1', 'f2'])
    expect(n.contract).not.toBeNull()
    expect(n.contract!.instructions[0].linked).toEqual(['f1'])
    expect(n.contract!.instructions[1].linked).toEqual([])
    expect(n.droppedRefs).toEqual(['ZZZ', 'NOPE'])
    expect(n.dropped).toEqual([])
  })

  it('未提供 findingsRef 时 linked 原样保留', () => {
    const n = normalizeRevisionContractLlm(raw)
    expect(n.contract!.instructions[0].linked).toEqual(['f1', 'ZZZ'])
    expect(n.droppedRefs).toEqual([])
  })
})

describe('revisionContractLlm 不可变', () => {
  it('调用前后 params / raw 对象深比较一致', async () => {
    const raw = JSON.parse(JSON.stringify(validRaw))
    const paramsBefore = JSON.stringify(params)
    const rawBefore = JSON.stringify(raw)
    const { deps } = makeDeps(raw, { findingsRef: ['f1', 'f2'] })
    await draftRevisionContractWithDeps(deps, params)
    normalizeRevisionContractLlm(raw, ['f1'])
    buildRevisionContractMessages(TEMPLATE, params)
    expect(JSON.stringify(params)).toBe(paramsBefore)
    expect(JSON.stringify(raw)).toBe(rawBefore)
  })
})
